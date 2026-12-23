import { topLevelCode } from './top-level.js';

const FUNCTION_TYPES = ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'];
const NESTING_TYPES = ['IfStatement', 'ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement', 'SwitchStatement', 'CatchClause'];
const BRANCH_TYPES = ['IfStatement', 'ConditionalExpression', 'ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement', 'CatchClause'];
const CONDITION_TYPES = ['IfStatement', 'ConditionalExpression', 'WhileStatement', 'DoWhileStatement', 'ForStatement'];
const BRANCHING_LOGICAL = ['&&', '||'];
const LOGICAL_ASSIGNMENTS = ['&&=', '||='];
const OPTIONAL_TYPES = ['MemberExpression', 'CallExpression'];

const keyName = (key) => key?.name ?? key?.value ?? null;

const parentName = (parent) => {
  switch (parent?.type) {
    case 'VariableDeclarator':
      return keyName(parent.id);
    case 'Property':
    case 'MethodDefinition':
    case 'PropertyDefinition':
      return keyName(parent.key);
    case 'AssignmentExpression':
      return keyName(parent.left.property ?? parent.left);
    case 'CallExpression':
      return `${keyName(parent.callee.property ?? parent.callee) ?? 'anonymous'} callback`;
    default:
      return null;
  }
};

const functionName = (node) => keyName(node.id) ?? parentName(node.parent) ?? '<anonymous>';

const isElseIf = (node) => node.type === 'IfStatement' && node.parent?.type === 'IfStatement' && node.parent.alternate === node;

const countLogicalOperators = (node) => {
  if (node?.type !== 'LogicalExpression' || !BRANCHING_LOGICAL.includes(node.operator)) return 0;
  return 1 + countLogicalOperators(node.left) + countLogicalOperators(node.right);
};

const codeLines = (tokens) => new Set(tokens.flatMap((t) => [t.loc.start.line, t.loc.end.line])).size;

const isComplexityPoint = (node) =>
  BRANCH_TYPES.includes(node.type) ||
  (node.type === 'SwitchCase' && node.test !== null) ||
  (node.type === 'LogicalExpression' && BRANCHING_LOGICAL.includes(node.operator)) ||
  (node.type === 'AssignmentExpression' && LOGICAL_ASSIGNMENTS.includes(node.operator)) ||
  (OPTIONAL_TYPES.includes(node.type) && node.optional === true);

// blocks holds, for the frame itself and each open block, how many blocks directly inside it
// were seen (inner) and how many of those hold another one (nested). bumps is the most
// nested ones side by side at any level.
const newFrame = (node) => ({ node, complexity: 1, maxDepth: 0, bumps: 0, blocks: [{ inner: 0, nested: 0 }], firstLine: Infinity, conditionals: [] });

const enterNesting = (frame) => ({ ...frame, maxDepth: Math.max(frame.maxDepth, frame.blocks.length), blocks: [...frame.blocks, { inner: 0, nested: 0 }] });

const exitNesting = (frame) => {
  const closed = frame.blocks.at(-1);
  const around = frame.blocks.at(-2);
  const nested = around.nested + (closed.inner > 0 ? 1 : 0);
  return { ...frame, bumps: Math.max(frame.bumps, nested), blocks: [...frame.blocks.slice(0, -2), { inner: around.inner + 1, nested }] };
};

const functionReport = (frame, sourceCode) => {
  const { node } = frame;
  return {
    kind: 'function',
    name: functionName(node),
    line: node.loc.start.line,
    endLine: node.loc.end.line,
    start: node.range[0],
    end: node.range[1],
    loc: codeLines(sourceCode.getTokens(node)),
    params: node.params.length,
    complexity: frame.complexity,
    maxDepth: frame.maxDepth,
    bumps: frame.bumps,
    conditionals: frame.conditionals,
  };
};

const changesNesting = (node) => NESTING_TYPES.includes(node.type) && !isElseIf(node);

const addConditional = (frame, node) => {
  const operators = CONDITION_TYPES.includes(node.type) ? countLogicalOperators(node.test) : 0;
  if (operators === 0) return frame;
  return { ...frame, conditionals: [...frame.conditionals, { line: node.loc.start.line, operators }] };
};

const visitNode = (frame, node) => {
  const counted = isComplexityPoint(node) ? { ...frame, complexity: frame.complexity + 1, firstLine: Math.min(frame.firstLine, node.loc.start.line) } : frame;
  const withConditional = addConditional(counted, node);
  return changesNesting(node) ? enterNesting(withConditional) : withConditional;
};

const leaveNode = (frame, node) => (changesNesting(node) ? exitNesting(frame) : frame);

const enterFunction = (state, node) =>
  state.root ? { ...state, nestedFunctions: state.nestedFunctions + 1 } : { ...state, root: newFrame(node) };

const leaveFunction = (state) =>
  state.nestedFunctions > 0 ? { ...state, nestedFunctions: state.nestedFunctions - 1 } : { ...state, root: null };

// What a token looks like with names and values ignored. JSX names stay: they are the structure.
const SHAPES = { Identifier: 'name', PrivateIdentifier: 'name', String: 'value', Numeric: 'value', Template: 'value', RegularExpression: 'value', JSXText: 'value' };

const fileReport = (sourceCode, topLevel) => {
  const tokens = sourceCode.ast.tokens;
  return { kind: 'file', loc: codeLines(tokens), topLevel: topLevelCode({ ...topLevel, cognitive: 0 }, topLevel.firstLine), tokens: tokens.map((t) => ({ value: t.value, shape: SHAPES[t.type] ?? t.value, at: t.range[0], start: t.loc.start.line, end: t.loc.end.line })) };
};

const TRACKED_TYPES = [...new Set([...BRANCH_TYPES, ...NESTING_TYPES, ...OPTIONAL_TYPES, 'SwitchCase', 'LogicalExpression', 'AssignmentExpression'])];

const createVisitors = (context) => {
  // root: the function being read, if any. topLevel: the code outside functions.
  const state = { current: { root: null, nestedFunctions: 0, topLevel: newFrame(null) } };
  const update = (next) => Object.assign(state, { current: next });
  const report = (node, payload) => context.report({ node, messageId: 'metric', data: { json: JSON.stringify(payload) } });
  const isOutermost = () => state.current.nestedFunctions === 0;
  const inFrame = (fn) => (node) => {
    const place = state.current.root ? 'root' : 'topLevel';
    update({ ...state.current, [place]: fn(state.current[place], node) });
  };

  const onFunctionExit = (node) => {
    if (isOutermost()) report(node, functionReport(state.current.root, context.sourceCode));
    update(leaveFunction(state.current));
  };

  return Object.fromEntries([
    ...FUNCTION_TYPES.flatMap((type) => [[type, (node) => update(enterFunction(state.current, node))], [`${type}:exit`, onFunctionExit]]),
    ...TRACKED_TYPES.flatMap((type) => [[type, inFrame(visitNode)], [`${type}:exit`, inFrame(leaveNode)]]),
    ['Program:exit', (node) => report(node, fileReport(context.sourceCode, state.current.topLevel))],
  ]);
};

const metricsRule = {
  meta: { type: 'suggestion', schema: [], messages: { metric: '{{json}}' } },
  create: createVisitors,
};

export const metricsPlugin = { rules: { metrics: metricsRule } };
