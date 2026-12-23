// Position of each value when sorted, from 1; equal values share their average position.
const ranks = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const first = new Map();
  const last = new Map();
  sorted.forEach((value, i) => {
    if (!first.has(value)) first.set(value, i + 1);
    last.set(value, i + 1);
  });
  return values.map((value) => (first.get(value) + last.get(value)) / 2);
};

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

const correlation = (a, b) => {
  const [meanA, meanB] = [mean(a), mean(b)];
  const covariance = mean(a.map((value, i) => (value - meanA) * (b[i] - meanB)));
  const spread = (values, center) => Math.sqrt(mean(values.map((value) => (value - center) ** 2)));
  return covariance / (spread(a, meanA) * spread(b, meanB));
};

// Spearman's: 1 when both put everything in the same order, 0 when unrelated.
export const rankCorrelation = (a, b) => correlation(ranks(a), ranks(b));

// The chance that a lower score picks the broken one out of a broken and a working pair (AUC).
export const chanceLowerIsBroken = (scores, broken) => {
  const position = ranks(scores.map((score) => -score));
  const count = broken.filter(Boolean).length;
  const sum = position.reduce((total, rank, i) => total + (broken[i] ? rank : 0), 0);
  return (sum - (count * (count + 1)) / 2) / (count * (broken.length - count));
};
