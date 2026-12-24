import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSource } from '../src/analyze.js';
import { byCost, rankProblems } from '../src/problems.js';
import { detectSmells } from '../src/smells.js';

const found = (category, line, penalty) => ({ category, line, penalty });
const REVIEW = [found('Long function', 1, 0.2), found('Near-copy', 5, 0.1), found('Complex function', 7, 0.25), found('Near-copy', 9, 0.1), found('Long function', 20, 0.3), found('Near-copy', 30, 0.1)];

test('ranks kinds of problem by what they cost in total', () => {
  assert.deepEqual(rankProblems(REVIEW).map((p) => [p.category, p.count, p.penalty]), [['Long function', 2, 0.5], ['Near-copy', 3, 0.3], ['Complex function', 1, 0.25]]);
});

test('lists findings in that order, the costliest of each kind first, then by line', () => {
  assert.deepEqual(byCost(REVIEW, rankProblems(REVIEW)).map((f) => f.line), [20, 1, 5, 9, 30, 7]);
});

test('every kind of problem has a suggested fix', async () => {
  const branches = Array.from({ length: 9 }, (_, i) => `  if (a > ${i} && b > ${i} && c) { if (d) { if (e) { if (f) { a += ${i}; } } } }`).join('\n');
  const large = (name, extra) => `function ${name}(a, b, c, d, e, f) {\n${branches}\n${'  a += 1;\n'.repeat(500)}${extra}  return a;\n}\n`;
  const similar = (name) => `function ${name}(${name}A) {\n${Array.from({ length: 10 }, (_, i) => `  ${name}Run(${name}A, '${name}${i}');`).join('\n')}\n}\n`;
  const analysis = await analyzeSource(large('one', '') + large('two', '  b();\n') + similar('left') + similar('right'), 'a.js');
  const categories = rankProblems(detectSmells(analysis, 'a.js'));
  assert.equal(categories.length, 11, categories.map((p) => p.category).join(', '));
  categories.forEach(({ category, fix }) => assert.ok(fix, category));
});
