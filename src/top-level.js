export const TOP_LEVEL = 'top-level code';

// Code outside functions, reported like a function so the same rules apply. It has no
// size or parameters: a long list of constants or types is not a long function.
export const topLevelCode = ({ complexity, cognitive, maxDepth, bumps, conditionals }, firstLine) => {
  const line = Number.isFinite(firstLine) ? firstLine : 1;
  return { name: TOP_LEVEL, line, endLine: line, loc: 0, params: 0, complexity, cognitive, maxDepth, bumps, conditionals };
};
