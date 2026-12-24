import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewSource } from '../src/review.js';

const branches = (n) => Array.from({ length: n }, (_, i) => `  if (x === ${i}) y += a?.b ?? 1;`).join('\n');

test('a simple file scores 10', async () => {
  const result = await reviewSource('export const add = (a, b) => a + b;\n', '/tmp/simple.ts');
  assert.equal(result.score, 10);
  assert.deepEqual(result.review, []);
  assert.equal(result.loc, 1);
});

test('counts ifs and optional chaining, not ??, and folds callbacks into their parent', async () => {
  const source = `export function big(x, a) {\n  let y = 0;\n${branches(5)}\n  [1].forEach(() => { if (a) y++; });\n  return y;\n}\n`;
  const result = await reviewSource(source, '/tmp/big.ts');
  const complex = result.review.find((f) => f.category === 'Complex function');
  assert.equal(complex.details, 'cyclomatic complexity 12 (limit 9)');
  assert.equal(result.review.filter((f) => f.function !== 'big').length, 0);
});

test('detects duplicated blocks', async () => {
  const block = (name) => `export function ${name}(list) {\n  return list.filter((item) => item.active && item.price > 10).map((item) => ({ id: item.id, label: item.name.toUpperCase(), total: item.price * item.count + item.fee }));\n}\n`;
  const result = await reviewSource(block('first') + block('second'), '/tmp/dup.ts');
  assert.ok(result.review.some((f) => f.category === 'Duplicate code'));
});
