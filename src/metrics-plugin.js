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

const newFrame = (node) => ({ node, complexity: 1, depth: 0, maxDepth: 0, bumps: 0, chunkMax: 0, conditionals: [] });

const enterNesting = (frame) => {
  const depth = frame.depth + 1;
  const chunkMax = Math.max(frame.chunkMax, depth);
  return { ...frame, depth, maxDepth: Math.max(frame.maxDepth, depth), chunkMax };
};

const exitNesting = (frame) => {
  const depth = frame.depth - 1;
  if (depth > 0) return { ...frame, depth };
  return { ...frame, depth, bumps: frame.bumps + (frame.chunkMax >= 2 ? 1 : 0), chunkMax: 0 };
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
  const counted = isComplexityPoint(node) ? { ...frame, complexity: frame.complexity + 1 } : frame;
  const withConditional = addConditional(counted, node);
  return changesNesting(node) ? enterNesting(withConditional) : withConditional;
};

const leaveNode = (frame, node) => (changesNesting(node) ? exitNesting(frame) : frame);

const enterFunction = (state, node) =>
  state.root ? { ...state, nestedFunctions: state.nestedFunctions + 1 } : { ...state, root: newFrame(node) };

const leaveFunction = (state) =>
  state.nestedFunctions > 0 ? { ...state, nestedFunctions: state.nestedFunctions - 1 } : { root: null, nestedFunctions: 0 };

const fileReport = (sourceCode) => {
  const tokens = sourceCode.ast.tokens;
  return { kind: 'file', loc: codeLines(tokens), tokens: tokens.map((t) => ({ value: t.value, start: t.loc.start.line, end: t.loc.end.line })) };
};

const TRACKED_TYPES = [...new Set([...BRANCH_TYPES, ...NESTING_TYPES, ...OPTIONAL_TYPES, 'SwitchCase', 'LogicalExpression', 'AssignmentExpression'])];

const createVisitors = (context) => {
  const state = { current: { root: null, nestedFunctions: 0 } };
  const update = (next) => Object.assign(state, { current: next });
  const report = (node, payload) => context.report({ node, messageId: 'metric', data: { json: JSON.stringify(payload) } });
  const isOutermost = () => state.current.nestedFunctions === 0;
  const withRoot = (fn) => (node) => state.current.root && update({ ...state.current, root: fn(state.current.root, node) });

  const onFunctionExit = (node) => {
    if (isOutermost()) report(node, functionReport(state.current.root, context.sourceCode));
    update(leaveFunction(state.current));
  };

  return Object.fromEntries([
    ...FUNCTION_TYPES.flatMap((type) => [[type, (node) => update(enterFunction(state.current, node))], [`${type}:exit`, onFunctionExit]]),
    ...TRACKED_TYPES.flatMap((type) => [[type, withRoot(visitNode)], [`${type}:exit`, withRoot(leaveNode)]]),
    ['Program:exit', (node) => report(node, fileReport(context.sourceCode))],
  ]);
};

const metricsRule = {
  meta: { type: 'suggestion', schema: [], messages: { metric: '{{json}}' } },
  create: createVisitors,
};

export const metricsPlugin = { rules: { metrics: metricsRule } };
