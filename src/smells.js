import { isTestFile } from './git.js';
import { TOP_LEVEL } from './top-level.js';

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
export const NEAR_COPY = 'Near-Copy';
const NEAR_COPY_PENALTY = 0.5;
const MAX_NEAR_COPY_PENALTY = 1;
// Loose code matters less than the same code in a function, but still counts.
const TOP_LEVEL_WEIGHT = 1 / 3;

const cap = (max, value) => Math.min(max, value);
const isComponent = (fn, filePath) => /\.(jsx|tsx)$/.test(filePath) && /^[A-Z]/.test(fn.name);
const TEST_BLOCK = /^(describe|it|test|each|beforeEach|afterEach|beforeAll|afterAll) callback$/;
const isTestBlock = (fn) => TEST_BLOCK.test(fn.name);
const locLimit = (fn, filePath, limits) => {
  if (isTestBlock(fn)) return Infinity;
  return isComponent(fn, filePath) ? limits.componentLoc : limits.functionLoc;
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
  (fn, filePath, limits) => fn.complexity >= limits.complexity &&
    finding('Complex Method', fn, `cyclomatic complexity ${fn.complexity} (limit ${limits.complexity - 1})`, cap(1.2, 0.2 + 0.03 * (fn.complexity - limits.complexity))),
  (fn, filePath, limits) => fn.loc > locLimit(fn, filePath, limits) &&
    finding('Large Method', fn, `${fn.loc} lines of code (limit ${locLimit(fn, filePath, limits)})`, cap(1, 0.15 + 0.003 * (fn.loc - locLimit(fn, filePath, limits)))),
  (fn, filePath, limits) => fn.complexity >= limits.complexity && fn.loc > locLimit(fn, filePath, limits) &&
    finding('Brain Method', fn, 'both complex and long: split it into smaller functions', 0.1),
  (fn, filePath, limits) => fn.cognitive >= limits.cognitive &&
    finding('High Cognitive Complexity', fn, `cognitive complexity ${fn.cognitive} (limit ${limits.cognitive - 1})`, cap(0.6, 0.1 + 0.02 * (fn.cognitive - limits.cognitive))),
  (fn, filePath, limits) => fn.maxDepth >= limits.depth &&
    finding('Deep, Nested Complexity', fn, `nesting depth ${fn.maxDepth} (limit ${limits.depth - 1})`, 0.3),
  (fn, filePath, limits) => fn.bumps >= limits.bumps &&
    finding('Bumpy Road Ahead', fn, `${fn.bumps} separate blocks of nested logic`, cap(0.6, 0.15 * fn.bumps)),
  (fn, filePath, limits) => fn.params >= limits.params &&
    finding('Excess Number of Function Arguments', fn, `${fn.params} parameters (limit ${limits.params - 1})`, cap(0.4, 0.1 + 0.05 * (fn.params - limits.params))),
];

const conditionalFindings = (functions, limits) =>
  functions.flatMap((fn) =>
    fn.conditionals.filter((c) => c.operators >= limits.conditionalOperators).map((c) => ({ ...finding('Complex Conditional', fn, `${c.operators} logical operators in one condition`, 0.1), line: c.line, endLine: c.line })),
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

// Tests are often alike on purpose, so they are left out.
const nearCopyFindings = (nearCopies, filePath) =>
  nearCopies
    .filter((copy) => !copy.function.isTest && !isTestFile(filePath))
    .map((copy) => finding(NEAR_COPY, copy.function, `${Math.floor(copy.similarity * 100)}% the same as ${copy.original.name} (line ${copy.original.line}), names and values aside`, NEAR_COPY_PENALTY));

const weighTopLevel = (found) => (found.function === TOP_LEVEL ? { ...found, penalty: Math.round(found.penalty * TOP_LEVEL_WEIGHT * 1000) / 1000 } : found);

const fileFindings = (analysis, limits) =>
  analysis.loc > limits.fileLoc
    ? [finding('Large File', null, `${analysis.loc} lines of code (limit ${limits.fileLoc})`, cap(1.5, 0.5 + 0.001 * (analysis.loc - limits.fileLoc)))]
    : [];

export const detectSmells = (analysis, filePath, limits = THRESHOLDS) => {
  const units = [...analysis.functions, ...(analysis.topLevel ? [analysis.topLevel] : [])];
  return [
    ...units.flatMap((fn) => functionChecks.map((check) => check(fn, filePath, limits)).filter(Boolean)),
    ...capTotal(conditionalFindings(units, limits), MAX_CONDITIONAL_PENALTY),
    ...capTotal(duplicationFindings(analysis.clones), MAX_DUPLICATION_PENALTY),
    ...capTotal(nearCopyFindings(analysis.nearCopies, filePath), MAX_NEAR_COPY_PENALTY),
    ...fileFindings(analysis, limits),
  ].map(weighTopLevel).sort((a, b) => a.line - b.line);
};

export const penaltyOf = (findings) => Math.round(findings.reduce((sum, f) => sum + f.penalty, 0) * 1000) / 1000;

const RED = 4;
const LOWEST = 1;

// 10 minus the penalty down to 4. Below that the score nears 1 ever more slowly, so
// improving a very unhealthy file still shows.
export const scoreOf = (findings) => {
  const plain = 10 - penaltyOf(findings);
  const range = RED - LOWEST;
  const score = plain >= RED ? plain : LOWEST + range * Math.exp((plain - RED) / range);
  return Math.round(score * 100) / 100;
};
