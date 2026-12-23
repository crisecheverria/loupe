// Functions of one file that are almost the same: equal once names and values are ignored,
// or close to it. Exact copies are found by duplication.js.
const MIN_LINES = 10;
const MIN_SIMILARITY = 0.7;
const RUN = 3;

const runsOf = (shapes) => {
  const runs = new Map();
  shapes.slice(RUN - 1).forEach((_, i) => {
    const run = shapes.slice(i, i + RUN).join(' ');
    runs.set(run, (runs.get(run) ?? 0) + 1);
  });
  return { runs, count: Math.max(0, shapes.length - RUN + 1) };
};

// The share of short token runs two functions have in common, from 0 to 1.
const similarity = (a, b) => {
  const possible = (2 * Math.min(a.count, b.count)) / (a.count + b.count);
  if (possible < MIN_SIMILARITY) return 0;
  const shared = [...a.runs].reduce((sum, [run, times]) => sum + Math.min(times, b.runs.get(run) ?? 0), 0);
  return (2 * shared) / (a.count + b.count);
};

const within = (span, fn) => span.line <= fn.endLine && span.endLine >= fn.line;

const isExactCopy = (clones, a, b) => clones.some(({ first, second }) => within(first, a) && within(second, b));

const closestEarlier = (candidate, earlier) =>
  earlier.map((other) => ({ other, similarity: similarity(candidate.shape, other.shape) })).reduce((best, next) => (next.similarity > best.similarity ? next : best), { similarity: 0 });

// Each function that nearly copies an earlier one, with the one it is closest to.
export const findNearCopies = (functions, tokens, clones) => {
  const shapeOf = (fn) => runsOf(tokens.filter((t) => t.at >= fn.start && t.at < fn.end).map((t) => t.shape));
  const long = functions.filter((fn) => fn.loc >= MIN_LINES).map((fn) => ({ fn, shape: shapeOf(fn) }));
  return long
    .map((candidate, i) => ({ fn: candidate.fn, ...closestEarlier(candidate, long.slice(0, i)) }))
    .filter((found) => found.similarity >= MIN_SIMILARITY && !isExactCopy(clones, found.other.fn, found.fn))
    .map((found) => ({ function: found.fn, original: found.other.fn, similarity: found.similarity }));
};
