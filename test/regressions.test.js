import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkArchitecture } from '../src/architecture.js';
import { checkUncommitted } from '../src/changes.js';
import { matchesPattern } from '../src/config.js';
import { findDuplicates } from '../src/duplicates.js';
import { reviewSource } from '../src/review.js';
import { findUnused } from '../src/unused.js';

let repo;
const git = (...args) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { stdio: 'pipe' });
const write = (files) =>
  Object.entries(files).forEach(([name, text]) => {
    mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    writeFileSync(path.join(repo, name), text);
  });
const commit = () => {
  git('add', '-A');
  git('commit', '-qm', 'change');
};
const found = ({ findings }) => findings.map((f) => `${f.rule}: ${f.name}:${f.line} ${f.details.split(' ')[0]}`).sort();
const pkg = (fields) => JSON.stringify({ name: 'app', ...fields }, null, 2);

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'codehealth-regressions-'));
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'first');
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

// First in this file, so that every parser is still to be loaded.
test('languages loaded at the same time keep giving the right scores', async () => {
  const times = 40;
  write({
    'a.py': `def f(a):\n${'  if a:\n    a = 1\n'.repeat(times)}`,
    'b.go': `package b\nfunc f(a int) {\n${'if a > 1 { a = 1 }\n'.repeat(times)}}\n`,
    'c.rs': `fn f(mut a: i32) {\n${'if a > 1 { a = 1; }\n'.repeat(times)}}\n`,
    'd.lua': `local function f(a)\n${'if a then a = 1 end\n'.repeat(times)}end\n`,
    'E.java': `class E { void f(int a) {\n${'if (a > 1) { a = 1; }\n'.repeat(times)}} }\n`,
  });
  const scores = async () => (await checkUncommitted(repo)).results.map((r) => r['new-score'] < 7);
  assert.deepEqual(await scores(), Array(5).fill(true));
  assert.deepEqual(await scores(), Array(5).fill(true));
});

test('broken files are an error in every language, and the check says so', async () => {
  const broken = { 'x.py': 'def f(:\n  if if (((\n', 'x.go': 'package x\nfunc f( {\n', 'x.rs': 'fn f( {\n', 'X.java': 'class X { void ( }\n', 'x.lua': 'function f(\n' };
  for (const [name, text] of Object.entries(broken)) assert.match((await reviewSource(text, name)).error ?? 'none', /^Parse error at line \d/, name);
  write({ 'x.py': broken['x.py'] });
  assert.deepEqual((await checkUncommitted(repo)).metadata.unreadable, ['x.py']);
});

test('valid Rust the grammar does not know is still scored', async () => {
  const review = await reviewSource('fn f(raw: u8) -> u8 { g(&raw) }\nunsafe extern "C" { fn h(); }\nfn p(a: u8) { let _ = &raw const a; }\n', 'x.rs');
  assert.equal(review.score, 10);
});

test('changed files with any name are checked', async () => {
  write({ 'ñandú "x".js': 'export const a = 1;\n' });
  commit();
  write({ 'ñandú "x".js': 'export const a = 2;\n', 'año.py': 'x = 1\n' });
  assert.deepEqual((await checkUncommitted(repo)).results.map((r) => r.name).sort(), ['año.py', 'ñandú "x".js']);
});

test('unused: what a published entry file passes on is used, in a private one it is not', async () => {
  const files = { 'src/index.js': "export { a } from './a.js';\nexport * from './b.js';\n", 'src/a.js': 'export const a = 1;\nexport const dead = 1;\n', 'src/b.js': 'export const b = 1;\n' };
  write({ ...files, 'package.json': pkg({ main: 'src/index.js' }) });
  assert.deepEqual(found(await findUnused(repo)), ['Unused export: src/a.js:2 dead']);
  write({ 'package.json': pkg({ main: 'src/index.js', private: true }) });
  assert.deepEqual(found(await findUnused(repo)), ['Unused export: src/a.js:1 a', 'Unused export: src/a.js:2 dead', 'Unused export: src/b.js:1 b']);
});

test('unused: package.json fields that name built files lead to their sources', async () => {
  const src = { 'src/index.ts': "import './a';\n", 'src/a.ts': '1;\n', 'src/cli.ts': '1;\n', 'src/orphan.ts': '1;\n' };
  write({ ...src, 'package.json': pkg({ private: true, main: 'dist/index.js', bin: { app: './dist/cli.js' } }) });
  assert.deepEqual(found(await findUnused(repo)), ['Unused file: src/orphan.ts:1 nothing']);
  write({ 'package.json': pkg({ exports: { '.': { types: './dist/index.d.ts' }, './cli': './lib/esm/cli.mjs' } }) });
  assert.deepEqual(found(await findUnused(repo)), ['Unused file: src/orphan.ts:1 nothing']);
});

test('unused: methods a library may call are left out in Go and Python', async () => {
  write({
    'm.go': 'package main\ntype E struct{}\nfunc (e E) Error() string { return "" }\nfunc (e E) lost() {}\nfunc main() { panic(E{}) }\n',
    'a.py': 'class A(Base):\n    def visit(self): pass\nclass B:\n    def lost_too(self): pass\nprint(A, B)\n',
  });
  assert.deepEqual(found(await findUnused(repo)), ['Unused definition: a.py:4 lost_too', 'Unused definition: m.go:4 lost']);
});

test('unused: exports written apart from their declaration are checked', async () => {
  write({
    'package.json': pkg({ main: 'src/index.js', private: true }),
    'src/index.js': "import { a } from './a.js';\nimport { Named } from './b.js';\na(Named);\n",
    'src/a.js': 'const a = 1;\nconst dead = 2;\nconst inner = 3;\ninner.x();\nexport { a, dead, inner };\n',
    'src/b.js': 'export const Named = 1;\nexport default Named;\n',
  });
  assert.deepEqual(found(await findUnused(repo)), ['Unused export: src/a.js:5 dead', 'Unused export: src/b.js:2 the']);
});

test('unused dependencies: git settings change nothing and ignored folders are left out', async () => {
  write({
    '.codehealth.json': '{ "ignore": ["old/"] }',
    'package.json': pkg({ main: 'i.js', dependencies: { left: '1', right: '1' } }),
    'i.js': "import x from 'left';\nx();\n",
    'old/package.json': '{ "name": "old", "dependencies": { "zzz": "1" } }',
  });
  ['grep.lineNumber', 'grep.column'].forEach((name) => git('config', name, 'true'));
  git('config', 'color.ui', 'always');
  assert.deepEqual((await findUnused(repo)).findings.map((f) => f.details.split(' ')[0]), ['right']);
});

test('an alias may start like the name of a workspace package', async () => {
  write({
    'package.json': pkg({ main: 'src/main.ts', private: true }),
    'ui/package.json': '{ "name": "ui", "main": "index.ts" }',
    'ui/index.ts': '1;\n',
    'tsconfig.json': '{ "compilerOptions": { "paths": { "ui/*": ["./src/widgets/*"] } } }',
    'src/main.ts': "import { a } from 'ui/a';\na();\n",
    'src/widgets/a.ts': 'export const a = 1;\n',
  });
  assert.deepEqual(found(await findUnused(repo)), []);
});

test('duplicates: different comments are not copies, and a comment does not hide one', async () => {
  const comments = (marker, word) => `${Array.from({ length: 70 }, (_, i) => `${marker} ${word} ${i}`).join('\n')}\n`;
  write({ 'a.rs': comments('//', 'one'), 'b.rs': comments('//', 'two'), 'a.lua': comments('--', 'one'), 'b.lua': comments('--', 'two') });
  assert.equal((await findDuplicates(repo)).metadata.total, 0);
  const body = (note) => `fn f(a: u8) {\n${Array.from({ length: 12 }, (_, i) => `let v${i} = g(a, ${i});${i === 6 ? note : ''}\n`).join('')}}\n`;
  write({ 'c.rs': body(''), 'd.rs': body(' // why') });
  assert.equal((await findDuplicates(repo)).metadata.total, 1);
});

test('duplicates: long repetitive data is quick, and copied code next to it is still found', async () => {
  const zeros = `export const zeros = [${Array(40000).fill('0').join(', ')}];\n`;
  const code = (from) => `${Array.from({ length: 12 }, (_, i) => `export const n${i} = load(${i}, '${i}');`).join('\n')}\n// ${from}\n`;
  write({ 'a.js': zeros + code('a'), 'b.js': `const own = 1;\n${zeros}${code('b')}` });
  const start = performance.now();
  const { duplicates } = await findDuplicates(repo);
  assert.ok(performance.now() - start < 5000);
  assert.ok(duplicates.some((d) => d.endLine >= 13), JSON.stringify(duplicates));
});

test('a broken package.json is reported and the checks go on', async () => {
  write({ 'bad/package.json': '{ nope', 'package.json': pkg({ main: 'a.js' }), 'a.js': "import './b';\n", 'b.js': "import './a';\n" });
  const architecture = await checkArchitecture(repo);
  assert.deepEqual([architecture.errors.map((e) => e.name), architecture.findings.length], [['bad/package.json'], 1]);
  assert.deepEqual((await findUnused(repo)).errors.map((e) => e.name), ['bad/package.json']);
  write({ '.codehealth.json': '{ "ignore": ["bad/"] }' });
  assert.deepEqual((await checkArchitecture(repo)).errors, []);
});

test('one Python import statement gives one finding', async () => {
  write({ '.codehealth.json': '{ "architecture": { "forbidden": [{ "from": "a.py", "to": "db/" }] } }', 'db/__init__.py': '', 'db/m.py': '', 'a.py': 'from db.m import A, B, C\n' });
  assert.equal((await checkArchitecture(repo)).findings.length, 1);
});

test('folder patterns cover names with brackets and hidden folders', () => {
  const cases = [['app/[id]/x.js', 'app/[id]/'], ['legacy/.hidden/x.js', 'legacy/'], ['packages/a/old/.h/x.js', 'packages/*/old'], ['a/b.js', './a/*.js']];
  cases.forEach(([file, pattern]) => assert.ok(matchesPattern(file, pattern), pattern));
  assert.ok(!matchesPattern('legacy2/x.js', 'legacy/'));
});
