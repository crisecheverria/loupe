import { findClones } from './duplication.js';
import { findNearCopies } from './near-copies.js';
import { topLevelCode } from './top-level.js';
import { isInTestModule, leaves, parseTree, syntaxError } from './syntax-tree.js';

const has = (list, value) => Boolean(list?.includes(value));

const isLeafOf = (list, node) => node.children.length === 0 && has(list, node.type);

const codeLines = (tokens) => new Set(tokens.flatMap((t) => [t.line, t.endLine])).size;

// `else if`, whether it hangs directly on the first `if` or sits in an else clause.
const isElseIf = (node) => {
  const holder = node.parent?.type === 'else_clause' ? node.parent : node;
  return holder.field === 'alternative' && holder.parent?.type === node.type;
};

const operatorCount = (node, operators, language) => {
  if (isFunction(node, language)) return 0;
  const own = isLeafOf(operators, node) ? 1 : 0;
  return own + node.children.reduce((sum, child) => sum + operatorCount(child, operators, language), 0);
};

const isFunction = (node, language) => has(language.functions, node.type) || has(language.closures, node.type);

const conditionOf = (node) => node.children.find((child) => child.field === 'condition');

const isFallback = (node, text, language) => Boolean(language.fallback?.test(text.slice(node.start, node.end)));

const pathsAdded = (node, text, language) => {
  if (has(language.arms, node.type)) return isFallback(node, text, language) ? 0 : 1;
  const adds = has(language.branches, node.type) || has(language.chained, node.type) || isLeafOf(language.logical, node);
  return adds ? 1 : 0;
};

const conditionals = (node, language) => {
  const condition = conditionOf(node);
  const operators = condition ? operatorCount(condition, [...language.logical, ...(language.conditionOnly ?? [])], language) : 0;
  return operators > 0 ? [{ line: node.line, operators }] : [];
};

// A run of the same operator reads as one step: `a && b && c` counts once, `a && b || c` twice.
const startsOperatorRun = (node, language) =>
  isLeafOf(language.logical, node) && !node.parent.children[0].children.some((child) => isLeafOf([node.type], child));

// The last `else` of a chain; an `else if` is counted by its own `if`.
const isPlainElse = (node) => {
  if (!isLeafOf(['else'], node) || node.parent.type === 'conditional_expression') return false;
  const siblings = node.parent.children;
  const next = siblings[siblings.indexOf(node) + 1];
  return !next || !isElseIf(next);
};

const cognitiveCost = (node, level, language) => {
  if (isElseIf(node) || has(language.chained, node.type)) return 1;
  if (has(language.nesting, node.type) || has(language.branches, node.type)) return 1 + level;
  return isPlainElse(node) || startsOperatorRun(node, language) ? 1 : 0;
};

const add = (total, part) => ({
  complexity: total.complexity + part.complexity,
  cognitive: total.cognitive + part.cognitive,
  maxDepth: Math.max(total.maxDepth, part.maxDepth),
  bumps: Math.max(total.bumps, part.bumps),
  nested: total.nested + part.nested,
  firstLine: Math.min(total.firstLine, part.firstLine),
  conditionals: [...total.conditionals, ...part.conditionals],
});

// nested: blocks side by side that hold another block. bumps: the most of them at any one level.
const NOTHING = { complexity: 0, cognitive: 0, maxDepth: 0, bumps: 0, nested: 0, firstLine: Infinity, conditionals: [] };


const measureAll = (nodes, context) => {
  const total = nodes.map((node) => measure(node, context)).reduce(add, NOTHING);
  return { ...total, bumps: Math.max(total.bumps, total.nested) };
};

const opensBlock = (node, language) => has(language.nesting, node.type) && !isElseIf(node);

// What the node adds by itself, given the totals of the code inside it.
const ownMetrics = (node, { text, language, depth, level }, inside) => {
  const complexity = pathsAdded(node, text, language);
  const nests = opensBlock(node, language);
  return {
    complexity,
    cognitive: cognitiveCost(node, level, language),
    maxDepth: nests ? depth + 1 : depth,
    bumps: 0,
    nested: nests && inside.maxDepth > depth + 1 ? 1 : 0,
    firstLine: complexity > 0 ? node.line : Infinity,
    conditionals: conditionals(node, language),
  };
};

// depth counts nested blocks; level also counts closures, as cognitive complexity does.
const measure = (node, context) => {
  const { language, depth, level, outsideFunctions } = context;
  if (outsideFunctions && has(language.functions, node.type)) return NOTHING;
  const nests = opensBlock(node, language);
  const inside = measureAll(node.children, { ...context, depth: depth + (nests ? 1 : 0), level: level + (nests || isFunction(node, language) ? 1 : 0) });
  return add(nests ? { ...inside, nested: 0 } : inside, ownMetrics(node, context, inside));
};

const nameOf = (node, text) => {
  const own = node.children.find((child) => child.field === 'name');
  const assigned = node.parent?.parent?.type === 'assignment_statement' ? node.parent.parent.children[0] : null;
  const name = own ?? assigned;
  return name ? text.slice(name.start, name.end) : '<anonymous>';
};

// Go groups names, as in `a, b int`; everywhere else a parameter has one.
const parameterCount = (node, text, language) => {
  const list = node.children.find((child) => child.field === 'parameters');
  const parameters = (list?.children ?? []).filter((child) => has(language.parameters, child.type) && !language.receiver?.test(text.slice(child.start, child.end)));
  return parameters.reduce((sum, p) => sum + Math.max(1, p.children.filter((c) => c.field === 'name' && c.type === 'identifier').length), 0);
};

const functionReport = (node, text, language) => {
  const { nested, firstLine, ...metrics } = measureAll(node.children, { text, language, depth: 0, level: 0 });
  return {
    name: nameOf(node, text),
    line: node.line,
    endLine: node.endLine,
    start: node.start,
    end: node.end,
    loc: codeLines(leaves(node)),
    params: parameterCount(node, text, language),
    isTest: isInTestModule(node, text),
    ...metrics,
    complexity: metrics.complexity + 1,
  };
};

const topLevelReport = (root, text, language) => {
  const { nested, firstLine, ...metrics } = measureAll(root.children, { text, language, depth: 0, level: 0, outsideFunctions: true });
  return topLevelCode({ ...metrics, complexity: metrics.complexity + 1 }, firstLine);
};

const outermostFunctions = (node, language) =>
  has(language.functions, node.type) ? [node] : node.children.flatMap((child) => outermostFunctions(child, language));

// Keeps the length, so positions still fit the original text. `&raw` stays a value.
const withoutGaps = (text, language) =>
  (language.gaps ?? []).reduce((code, gap) => code.replace(gap, (found) => (found.startsWith('&') ? found.replace(/\w/g, 'x') : ' '.repeat(found.length))), text);

// What a token looks like with names and values ignored.
const shapeOf = (leaf, value) => {
  if (/identifier$/.test(leaf.type)) return 'name';
  return /string|char|number|integer|float|int_literal/.test(leaf.type) ? 'value' : value;
};

const toToken = (leaf, text) => {
  const value = text.slice(leaf.start, leaf.end);
  return { value, shape: shapeOf(leaf, value), at: leaf.start, start: leaf.line, end: leaf.endLine };
};

export const analyzeTree = async (text, language) => {
  const root = await parseTree(withoutGaps(text, language), language.wasm);
  const broken = syntaxError(root);
  if (broken) return { error: `Parse error at line ${broken.line}` };
  const tokens = leaves(root).map((leaf) => toToken(leaf, text));
  const functions = outermostFunctions(root, language).map((node) => functionReport(node, text, language));
  const clones = findClones(tokens);
  return { loc: codeLines(leaves(root)), functions, topLevel: topLevelReport(root, text, language), clones, nearCopies: findNearCopies(functions, tokens, clones) };
};
