import { findClones } from './duplication.js';
import { leaves, parseTree, syntaxError } from './syntax-tree.js';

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
  bumps: total.bumps + part.bumps,
  conditionals: [...total.conditionals, ...part.conditionals],
});

const NOTHING = { complexity: 0, cognitive: 0, maxDepth: 0, bumps: 0, conditionals: [] };

// depth counts nested blocks; level also counts closures, as cognitive complexity does.
const measure = (node, { text, language, depth, level }) => {
  const nests = has(language.nesting, node.type) && !isElseIf(node);
  const inner = { text, language, depth: depth + (nests ? 1 : 0), level: level + (nests || isFunction(node, language) ? 1 : 0) };
  const inside = node.children.map((child) => measure(child, inner)).reduce(add, NOTHING);
  const maxDepth = Math.max(inside.maxDepth, inner.depth);
  const isBump = nests && depth === 0 && maxDepth >= 2;
  return add(inside, {
    complexity: pathsAdded(node, text, language),
    cognitive: cognitiveCost(node, level, language),
    maxDepth,
    bumps: isBump ? 1 : 0,
    conditionals: conditionals(node, language),
  });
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
  const metrics = node.children.map((child) => measure(child, { text, language, depth: 0, level: 0 })).reduce(add, NOTHING);
  return {
    name: nameOf(node, text),
    line: node.line,
    endLine: node.endLine,
    start: node.start,
    end: node.end,
    loc: codeLines(leaves(node)),
    params: parameterCount(node, text, language),
    ...metrics,
    complexity: metrics.complexity + 1,
  };
};

const outermostFunctions = (node, language) =>
  has(language.functions, node.type) ? [node] : node.children.flatMap((child) => outermostFunctions(child, language));

// Keeps the length, so positions still fit the original text. `&raw` stays a value.
const withoutGaps = (text, language) =>
  (language.gaps ?? []).reduce((code, gap) => code.replace(gap, (found) => (found.startsWith('&') ? found.replace(/\w/g, 'x') : ' '.repeat(found.length))), text);

export const analyzeTree = async (text, language) => {
  const root = await parseTree(withoutGaps(text, language), language.wasm);
  const broken = syntaxError(root);
  if (broken) return { error: `Parse error at line ${broken.line}` };
  const tokens = leaves(root).map((leaf) => ({ value: text.slice(leaf.start, leaf.end), line: leaf.line, endLine: leaf.endLine }));
  return {
    loc: codeLines(tokens),
    functions: outermostFunctions(root, language).map((node) => functionReport(node, text, language)),
    clones: findClones(tokens.map((t) => ({ value: t.value, start: t.line, end: t.endLine }))),
  };
};
