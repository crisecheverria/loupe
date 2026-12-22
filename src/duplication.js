export const MIN_CLONE_TOKENS = 60;

const BASE = 131;
const MODULI = [50331653, 25165843];

const tokenIds = (tokens) => {
  const ids = new Map([...new Set(tokens.map((t) => t.value))].map((value, i) => [value, i + 1]));
  return tokens.map((t) => ids.get(t.value));
};

const prefixHashes = (ids, modulus) =>
  ids.reduce((acc, id, i) => {
    acc[i + 1] = (acc[i] * BASE + id) % modulus;
    return acc;
  }, new Array(ids.length + 1).fill(0));

const power = (modulus) => Array.from({ length: MIN_CLONE_TOKENS }).reduce((p) => (p * BASE) % modulus, 1);

export const windowHashes = (ids) => {
  const [first, second] = MODULI.map((modulus) => {
    const prefix = prefixHashes(ids, modulus);
    const shift = power(modulus);
    return (i) => (((prefix[i + MIN_CLONE_TOKENS] - prefix[i] * shift) % modulus) + modulus) % modulus;
  });
  const count = Math.max(0, ids.length - MIN_CLONE_TOKENS + 1);
  return Array.from({ length: count }, (_, i) => first(i) * MODULI[1] + second(i));
};

const matchingPairs = (hashes) => {
  const firstIndex = new Map(hashes.map((hash, i) => [hash, i]).reverse());
  return hashes.flatMap((hash, i) => {
    const first = firstIndex.get(hash);
    return i - first >= MIN_CLONE_TOKENS ? [[first, i]] : [];
  });
};

const continues = (previous, pair) => previous && previous[0] === pair[0] - 1 && previous[1] === pair[1] - 1;

const mergeRuns = (pairs) => {
  const starts = pairs.filter((pair, k) => !continues(pairs[k - 1], pair));
  const ends = pairs.filter((pair, k) => !continues(pair, pairs[k + 1] ?? [-1, -1]));
  return starts.map(([a, b], k) => ({ a, b, length: ends[k][1] - b + 1 }));
};

const span = (tokens, start, length) => ({
  line: tokens[start].start,
  endLine: tokens[start + length + MIN_CLONE_TOKENS - 2].end,
});

export const findClones = (tokens) =>
  mergeRuns(matchingPairs(windowHashes(tokenIds(tokens)))).map(({ a, b, length }) => ({
    tokens: length + MIN_CLONE_TOKENS - 1,
    first: span(tokens, a, length),
    second: span(tokens, b, length),
  }));
