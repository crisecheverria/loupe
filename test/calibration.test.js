import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { reviewSource } from '../src/review.js';
import { scoreOf } from '../src/smells.js';

// Known scores with the default limits. If one changes, a rule or weight changed:
// update it only when that was the intention.
const EXPECTED = {
  'healthy.ts': [10, []],
  'complex.js': [9.27, ['Complex Method', 'High Cognitive Complexity']],
  'nested.js': [9.2, ['Bumpy Road Ahead', 'Complex Conditional', 'Deep, Nested Complexity', 'Excess Number of Function Arguments']],
  'brain.tsx': [9.4, ['Brain Method', 'Complex Method', 'Large Method']],
  'duplicated.js': [9.7, ['Code Duplication']],
};

Object.entries(EXPECTED).forEach(([name, [score, categories]]) =>
  test(`${name} keeps its score of ${score}`, async () => {
    const text = await readFile(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
    // A path outside any repo, so this repo's own settings can't change the result.
    const result = await reviewSource(text, `/nowhere/${name}`);
    assert.equal(result.score, score);
    assert.deepEqual(result.review.map((f) => f.category).sort(), categories);
  }),
);

test('a very large file loses points for its size', async () => {
  const result = await reviewSource('export const a = 1;\n'.replace('a', 'a0') + Array.from({ length: 1100 }, (_, i) => `export { a0 as b${i} };`).join('\n'), '/nowhere/large.js');
  assert.ok(result.review.some((f) => f.category === 'Large File'));
});

test('below 4 the score keeps falling without reaching the floor, and 4 and up are plain', () => {
  const at = (penalty) => scoreOf([{ penalty }]);
  assert.deepEqual([at(0), at(1.22), at(6)], [10, 8.78, 4]);
  assert.deepEqual([at(7), at(9), at(13), at(14)], [3.15, 2.1, 1.29, 1.21]);
  assert.ok(at(100) >= 1);
});
