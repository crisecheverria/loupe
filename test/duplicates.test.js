import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findAddedDuplicates, findDuplicates } from '../src/duplicates.js';

const block = (name, factor = 'fee') =>
  `export function ${name}(list) {\n  return list\n    .filter((item) => item.active && item.price > 10)\n    .map((item) => ({ id: item.id, label: item.name.toUpperCase(), total: item.price * item.count + item.${factor} }))\n    .sort((a, b) => a.total - b.total);\n}\n`;
const unrelated = (n) => `export const only${n} = (a) => a + ${n}\n`;

let repo;
const git = (...args) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { stdio: 'pipe' });
const write = (name, text) => {
  mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
  writeFileSync(path.join(repo, name), text);
};
const commit = () => {
  git('add', '-A');
  git('commit', '-qm', 'change');
};
const summary = ({ duplicates }) => duplicates.map((d) => [d.name, d.line, d.endLine, ...d.copies.map((c) => `${c.name}:${c.line}-${c.endLine}`)]);

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'codehealth-duplicates-'));
  git('init', '-q', '-b', 'main');
  write('src/prices.js', unrelated(1) + block('prices'));
  write('src/other.js', unrelated(2));
  commit();
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

test('reports a block once, with every other file that has it', async () => {
  write('src/a.js', block('prices'));
  write('src/b.js', unrelated(3) + unrelated(4) + block('prices'));
  assert.deepEqual(summary(await findDuplicates(repo)), [['src/a.js', 1, 6, 'src/b.js:3-8', 'src/prices.js:2-7']]);
});

test('finds added code that already exists, in new and edited files', async () => {
  assert.deepEqual(summary(await findAddedDuplicates(repo)), []);
  write('src/new é.js', block('prices'));
  assert.deepEqual(summary(await findAddedDuplicates(repo)), [['src/new é.js', 1, 6, 'src/prices.js:2-7']]);
  rmSync(path.join(repo, 'src/new é.js'));
  write('src/other.js', unrelated(2) + block('prices'));
  assert.deepEqual(summary(await findAddedDuplicates(repo)), [['src/other.js', 2, 7, 'src/prices.js:2-7']]);
});

test('duplicates that were already there are not blamed on a change', async () => {
  write('src/other.js', unrelated(2) + block('prices'));
  commit();
  write('src/other.js', unrelated(5) + block('prices'));
  assert.deepEqual(summary(await findAddedDuplicates(repo)), []);
  assert.equal((await findDuplicates(repo)).metadata.total, 1);
});

test('moving a file is not a duplicate', async () => {
  git('mv', 'src/prices.js', 'src/moved.js');
  assert.deepEqual(summary(await findAddedDuplicates(repo)), []);
});

test('checks a whole branch against its base', async () => {
  git('switch', '-qc', 'feature');
  write('src/copy.js', block('prices'));
  commit();
  assert.deepEqual(summary(await findAddedDuplicates(repo)), []);
  assert.deepEqual(summary(await findAddedDuplicates(repo, { base: 'main' })), [['src/copy.js', 1, 6, 'src/prices.js:2-7']]);
});

test('leaves out tests, ignored files and imports', async () => {
  const imports = Array.from({ length: 20 }, (_, i) => `import { a${i}, b${i} } from './m${i}.js';`).join('\n');
  write('src/__tests__/prices.test.js', block('prices'));
  write('legacy/prices.js', block('prices'));
  write('src/x.js', `${imports}\n${unrelated(6)}`);
  write('src/y.js', `${imports}\n${unrelated(7)}`);
  write('.codehealth.json', '{ "ignore": ["legacy/"] }');
  assert.deepEqual(summary(await findDuplicates(repo)), []);
});

test('a folder is checked against the whole repo, and a broken file is reported', async () => {
  write('lib/a.js', block('prices'));
  write('lib/broken.js', 'const = ;');
  const report = await findDuplicates(path.join(repo, 'lib'));
  assert.deepEqual(summary(report), [['lib/a.js', 1, 6, 'src/prices.js:2-7']]);
  assert.deepEqual(report.errors.map((e) => e.name), ['lib/broken.js']);
});

test('added code that looks like a diff header does not confuse the line numbers', async () => {
  write('src/other.js', `${unrelated(2)}let x = 1;\n++ x;\n${block('prices')}`);
  assert.deepEqual(summary(await findAddedDuplicates(repo)), [['src/other.js', 4, 9, 'src/prices.js:2-7']]);
});
