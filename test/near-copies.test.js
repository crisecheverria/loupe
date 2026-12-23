import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewSource } from '../src/review.js';

const SEARCH = {
  js: (name, sign, target) => `export function ${name}(items, ${target}) {\n  let low = 0;\n  let high = items.length - 1;\n  let found = -1;\n  while (low <= high) {\n    const middle = Math.floor((low + high) / 2);\n    if (items[middle] ${sign} ${target}) {\n      found = middle;\n      high = middle - 1;\n    } else {\n      low = middle + 1;\n    }\n  }\n  return found;\n}\n`,
  py: (name, sign, target) => `def ${name}(items, ${target}):\n    low = 0\n    high = len(items) - 1\n    found = -1\n    while low <= high:\n        middle = (low + high) // 2\n        if items[middle] ${sign} ${target}:\n            found = middle\n            high = middle - 1\n        else:\n            low = middle + 1\n    return found\n`,
  rs: (name, sign, target) => `fn ${name}(items: &[i32], ${target}: i32) -> i32 {\n    let mut low = 0;\n    let mut high = items.len() - 1;\n    let mut found = -1;\n    while low <= high {\n        let middle = (low + high) / 2;\n        if items[middle] ${sign} ${target} {\n            found = middle;\n            high = middle - 1;\n        } else {\n            low = middle + 1;\n        }\n    }\n    found\n}\n`,
};

const nearCopies = async (source, file) => (await reviewSource(source, `/nowhere/${file}`)).review.filter((f) => f.category === 'Near-Copy');

Object.entries(SEARCH).forEach(([ext, make]) =>
  test(`${ext}: finds a function that is another one with small changes`, async () => {
    const found = await nearCopies(make('lower', '>=', 'target') + make('upper', '>', 'wanted'), `a.${ext}`);
    assert.equal(found.length, 1);
    assert.equal(found[0].function, 'upper');
    assert.match(found[0].details, /^\d+% the same as lower \(line 1\)/);
  }),
);

test('short functions, different ones and exact copies are not near-copies', async () => {
  const short = (name, field) => `export const ${name} = (a) => {\n  const b = a.${field};\n  if (!b) return null;\n  return b.id;\n};\n`;
  assert.deepEqual(await nearCopies(short('one', 'x') + short('two', 'y'), 'a.js'), []);
  const other = 'export async function load(url) {\n  try {\n    const response = await fetch(url);\n    if (!response.ok) throw new Error(url);\n    return await response.json();\n  } catch (error) {\n    console.error(error);\n    return null;\n  } finally {\n    done();\n  }\n}\n';
  assert.deepEqual(await nearCopies(SEARCH.js('lower', '>=', 'target') + other, 'a.js'), []);
  const same = SEARCH.js('lower', '>=', 'target');
  const { review } = await reviewSource(same + same.replace('lower', 'again'), '/nowhere/a.js');
  assert.deepEqual(review.map((f) => f.category), ['Code Duplication']);
});

test('tests may look alike, in test files and in Rust test modules', async () => {
  const pair = (ext) => SEARCH[ext]('lower', '>=', 'target') + SEARCH[ext]('upper', '>', 'wanted');
  assert.deepEqual(await nearCopies(pair('js'), 'a.test.js'), []);
  assert.deepEqual(await nearCopies(pair('py'), 'test_a.py'), []);
  assert.deepEqual(await nearCopies(`#[cfg(test)]\nmod tests {\n${pair('rs')}}\n`, 'a.rs'), []);
});

test('the same code costs less outside a function than in one', async () => {
  const body = Array.from({ length: 12 }, (_, i) => `if (a === ${i}) g();`).join('\n');
  const loose = await reviewSource(body, '/nowhere/a.js');
  const wrapped = await reviewSource(`function f() {\n${body}\n}`, '/nowhere/a.js');
  assert.ok(loose.score < 10 && loose.score > wrapped.score);
});
