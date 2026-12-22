export const THRESHOLDS = {
  complexity: 10,
  functionLoc: 70,
  componentLoc: 120,
  cognitive: 15,
  depth: 4,
  bumps: 2,
  conditionalOperators: 2,
  params: 5,
  fileLoc: 1000,
};

const MAX_CONDITIONAL_PENALTY = 0.5;
const MAX_DUPLICATION_PENALTY = 1.5;

const cap = (max, value) => Math.min(max, value);
const isComponent = (fn, filePath) => /\.(jsx|tsx)$/.test(filePath) && /^[A-Z]/.test(fn.name);
const TEST_BLOCK = /^(describe|it|test|each|beforeEach|afterEach|beforeAll|afterAll) callback$/;
const isTestBlock = (fn) => TEST_BLOCK.test(fn.name);
const locLimit = (fn, filePath) => {
  if (isTestBlock(fn)) return Infinity;
  return isComponent(fn, filePath) ? THRESHOLDS.componentLoc : THRESHOLDS.functionLoc;
};

const finding = (category, fn, details, penalty) => ({
  category,
  function: fn?.name ?? null,
  line: fn?.line ?? 1,
  endLine: fn?.endLine ?? 1,
  details,
  penalty: Math.round(penalty * 1000) / 1000,
});

const functionChecks = [
  (fn) => fn.complexity >= THRESHOLDS.complexity &&
    finding('Complex Method', fn, `cyclomatic complexity ${fn.complexity} (limit ${THRESHOLDS.complexity - 1})`, cap(1.2, 0.2 + 0.03 * (fn.complexity - THRESHOLDS.complexity))),
  (fn, filePath) => fn.loc > locLimit(fn, filePath) &&
    finding('Large Method', fn, `${fn.loc} lines of code (limit ${locLimit(fn, filePath)})`, cap(1, 0.15 + 0.003 * (fn.loc - locLimit(fn, filePath)))),
  (fn, filePath) => fn.complexity >= THRESHOLDS.complexity && fn.loc > locLimit(fn, filePath) &&
    finding('Brain Method', fn, 'both complex and long: split it into smaller functions', 0.1),
  (fn) => fn.cognitive >= THRESHOLDS.cognitive &&
    finding('High Cognitive Complexity', fn, `cognitive complexity ${fn.cognitive} (limit ${THRESHOLDS.cognitive - 1})`, cap(0.6, 0.1 + 0.02 * (fn.cognitive - THRESHOLDS.cognitive))),
  (fn) => fn.maxDepth >= THRESHOLDS.depth &&
    finding('Deep, Nested Complexity', fn, `nesting depth ${fn.maxDepth} (limit ${THRESHOLDS.depth - 1})`, 0.3),
  (fn) => fn.bumps >= THRESHOLDS.bumps &&
    finding('Bumpy Road Ahead', fn, `${fn.bumps} separate blocks of nested logic`, cap(0.6, 0.15 * fn.bumps)),
  (fn) => fn.params >= THRESHOLDS.params &&
    finding('Excess Number of Function Arguments', fn, `${fn.params} parameters (limit ${THRESHOLDS.params - 1})`, cap(0.4, 0.1 + 0.05 * (fn.params - THRESHOLDS.params))),
];

const conditionalFindings = (functions) =>
  functions.flatMap((fn) =>
    fn.conditionals.map((c) => ({ ...finding('Complex Conditional', fn, `${c.operators} logical operators in one condition`, 0.1), line: c.line, endLine: c.line })),
  );

const capTotal = (findings, max) => {
  const total = findings.reduce((sum, f) => sum + f.penalty, 0);
  const factor = total > max ? max / total : 1;
  return findings.map((f) => ({ ...f, penalty: Math.round(f.penalty * factor * 1000) / 1000 }));
};

const duplicationFindings = (clones) =>
  clones.map((c) => ({
    ...finding('Code Duplication', null, `${c.tokens} duplicated tokens: lines ${c.first.line}-${c.first.endLine} and ${c.second.line}-${c.second.endLine}`, 0.3),
    line: c.second.line,
    endLine: c.second.endLine,
  }));

const fileFindings = (analysis) =>
  analysis.loc > THRESHOLDS.fileLoc
    ? [finding('Large File', null, `${analysis.loc} lines of code (limit ${THRESHOLDS.fileLoc})`, cap(1.5, 0.5 + 0.001 * (analysis.loc - THRESHOLDS.fileLoc)))]
    : [];

export const detectSmells = (analysis, filePath) => [
  ...analysis.functions.flatMap((fn) => functionChecks.map((check) => check(fn, filePath)).filter(Boolean)),
  ...capTotal(conditionalFindings(analysis.functions), MAX_CONDITIONAL_PENALTY),
  ...capTotal(duplicationFindings(analysis.clones), MAX_DUPLICATION_PENALTY),
  ...fileFindings(analysis),
].sort((a, b) => a.line - b.line);

export const scoreOf = (findings) => {
  const penalty = findings.reduce((sum, f) => sum + f.penalty, 0);
  return Math.round(Math.max(1, 10 - penalty) * 100) / 100;
};
