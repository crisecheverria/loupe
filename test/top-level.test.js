import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSource } from '../src/analyze.js';
import { reviewSource } from '../src/review.js';

// Two nested blocks side by side inside one loop, then a lone nested block after it.
const NESTED = {
  js: 'function work(rows) { for (const r of rows) { if (r.a) { while (g()) h(); } else if (r.b) { i(); } if (r.c) { while (g()) h(); } } if (rows) { while (g()) h(); } }',
  py: 'def work(rows):\n    for r in rows:\n        if r.a:\n            while g(): h()\n        elif r.b: i()\n        if r.c:\n            while g(): h()\n    if rows:\n        while g(): h()\n',
  rs: 'fn work() { for r in rows { if r.a { while g() { h(); } } else if r.b { i(); } if r.c { while g() { h(); } } } if rows { while g() { h(); } } }',
};

const bumpsOf = async (source, ext) => (await analyzeSource(source, `/nowhere/a.${ext}`)).functions[0].bumps;

Object.entries(NESTED).forEach(([ext, source]) =>
  test(`${ext}: nested blocks side by side count at any level, not only the first`, async () => {
    assert.equal(await bumpsOf(source, ext), 2);
  }),
);

test('nested blocks in different places are not added up', async () => {
  assert.equal(await bumpsOf('function f() { for (;;) { if (a) { while (b) c(); } } }', 'js'), 1);
  assert.equal(await bumpsOf('function f() { for (;;) { if (a) b(); if (c) d(); } }', 'js'), 1);
  assert.equal(await bumpsOf('function f() { if (a) { while (b) c(); } if (a) { while (b) c(); } if (a) { while (b) c(); } }', 'js'), 3);
});

const branches = (line) => Array.from({ length: 10 }, (_, i) => line(i)).join('\n');
const SCRIPTS = {
  js: `const a = 1;\nconst f = () => (a ? 1 : 2);\n${branches((i) => `if (a === ${i}) g();`)}`,
  py: `a = 1\ndef f(): return 1 if a else 2\n${branches((i) => `if a == ${i}: g()`)}\n`,
  lua: `local a = 1\nlocal function f() if a then g() end end\n${branches((i) => `if a == ${i} then g() end`)}`,
};

Object.entries(SCRIPTS).forEach(([ext, source]) =>
  test(`${ext}: code outside functions is scored, without counting the functions again`, async () => {
    const { topLevel, functions } = await analyzeSource(source, `/nowhere/a.${ext}`);
    assert.deepEqual([topLevel.complexity, topLevel.line, functions.length], [11, 3, 1]);
    const { review } = await reviewSource(source, `/nowhere/a.${ext}`);
    assert.deepEqual(review.map((f) => [f.category, f.function, f.line]), [['Complex function', 'top-level code', 3]]);
  }),
);

test('a long file of constants has no top-level findings', async () => {
  const { score } = await reviewSource(Array.from({ length: 300 }, (_, i) => `export const a${i} = ${i};`).join('\n'), '/nowhere/a.js');
  assert.equal(score, 10);
});
