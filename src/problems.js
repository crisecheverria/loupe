import { NEAR_COPY, penaltyOf } from './smells.js';

const FIXES = {
  'Complex function': 'Move groups of related branches into their own named functions, or replace a chain of cases with a lookup table.',
  'Long function': 'Move each step into its own named function; in a component, move out sub-components and hooks.',
  'Complex and long': 'Split it by responsibility first: that also lowers its length and complexity.',
  'Hard to follow': 'Return early for special cases, and move nested logic into named functions.',
  'Deep nesting': 'Return early instead of nesting, or move the inner block into its own function.',
  'Nested blocks': 'Each block of nested logic is a task of its own: give each one its own function.',
  'Too many parameters': 'Pass parameters that belong together as one object, or split the function if it does several things.',
  'Complex condition': 'Give the condition a name: move it into a well-named variable or function.',
  'Duplicate code': 'Move the repeated code into one function and call it from each place.',
  [NEAR_COPY]: 'Share one function and pass in what differs, unless keeping them apart is clearer.',
  'Long file': 'Move functions that belong together into their own files.',
};

// The kinds of problem in a file, costliest first. Ranked by what a kind costs in total:
// the cost of repeated code has a limit per file, so each of many copies looks cheap alone.
export const rankProblems = (review) =>
  [...Map.groupBy(review, (f) => f.category)]
    .map(([category, findings]) => ({ category, count: findings.length, penalty: penaltyOf(findings), fix: FIXES[category] }))
    .sort((a, b) => b.penalty - a.penalty);

export const byCost = (review, problems) => {
  const rank = new Map(problems.map(({ category }, i) => [category, i]));
  return review.toSorted((a, b) => rank.get(a.category) - rank.get(b.category) || b.penalty - a.penalty || a.line - b.line);
};
