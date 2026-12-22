import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findAddedUnused, findUnused } from '../src/unused.js';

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
const found = (report) => report.findings.map((f) => `${f.rule}: ${f.name}:${f.line} ${f.details.split(' ')[0]}`).sort();

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'codehealth-unused-'));
  git('init', '-q', '-b', 'main');
  write('package.json', '{\n  "name": "app",\n  "scripts": { "start": "node src/main.js" },\n  "dependencies": {\n    "left": "1"\n  }\n}\n');
  write('src/main.js', "import left from 'left';\nimport { a } from './lib';\nleft(a);\n");
  write('src/lib/index.js', "export { a } from './a';\n");
  write('src/lib/a.js', 'export const a = 1;\n');
  commit();
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

test('a repo where everything is used has no findings', async () => assert.deepEqual(found(await findUnused(repo)), []));

test('finds unused files, exports and dependencies, and files only tests use', async () => {
  write('package.json', '{\n  "name": "app",\n  "scripts": { "start": "node src/main.js" },\n  "dependencies": {\n    "left": "1",\n    "right": "1"\n  }\n}\n');
  write('src/lib/a.js', 'export const a = 1;\nexport const dead = 2;\nexport const local = 3;\nlocal.toString();\n');
  write('src/orphan.js', "import { a } from './lib/a';\nexport default a;\n");
  write('src/tested.js', 'export const t = 1;\n');
  write('src/__tests__/tested.test.js', "import { t } from '../tested';\n");
  assert.deepEqual(found(await findUnused(repo)), [
    'Only used by tests: src/tested.js:1 no',
    'Unused dependency: package.json:6 right',
    'Unused export: src/lib/a.js:2 dead',
    'Unused file: src/orphan.js:1 nothing',
  ]);
});

test('follows renames, stars, namespaces, lazy imports and require', async () => {
  write('src/lib/index.js', "export { a } from './a';\nexport { b as renamed } from './b';\nexport * from './c';\nexport * as d from './d';\n");
  write('src/lib/b.js', 'export const b = 1;\n');
  write('src/lib/c.js', 'export const c = 1;\nexport const deadC = 1;\n');
  write('src/lib/d.js', 'export const inD = 1;\n');
  write('src/lib/e.js', 'export const inE = 1;\n');
  write('src/lib/f.js', 'export const inF = 1;\n');
  write('src/lib/g.js', 'export default function g() {}\nexport const { x, y: [z] } = {};\n');
  write('src/main.js', "import left from 'left';\nimport { a, renamed, c, d } from './lib';\nimport g, { x } from './lib/g';\nimport('./lib/e');\nconst f = require('./lib/f');\nleft(a, renamed, c, d, f, g, x);\n");
  assert.deepEqual(found(await findUnused(repo)), ['Unused export: src/lib/c.js:2 deadC', 'Unused export: src/lib/g.js:2 z']);
});

test('knows entries from path strings, configs, GraphQL documents and settings', async () => {
  write('src/worker.js', 'export const w = 1;\n');
  write('build.config.js', "export default { entry: path.resolve(root, 'src/worker.js') };\n");
  write('src/query.js', 'export const Q = gql`query { a }`;\n');
  write('src/plugin.js', 'export const p = 1;\n');
  assert.deepEqual(found(await findUnused(repo)), ['Unused file: src/plugin.js:1 nothing']);
  write('.codehealth.json', '{ "unused": { "entries": ["src/plugin.js"] } }');
  assert.deepEqual(found(await findUnused(repo)), []);
});

test('code used only from ignored or generated files still counts as used', async () => {
  write('src/lib/a.js', 'export const a = 1;\nexport const g = 2;\n');
  write('src/__generated__/x.js', "import { g } from '../lib/a';\ng();\n");
  assert.deepEqual(found(await findUnused(repo)), []);
});

test('a change is only blamed for what it adds', async () => {
  write('src/lib/a.js', 'export const a = 1;\nexport const old = 2;\n');
  commit();
  write('src/lib/a.js', 'export const a = 1;\nexport const old = 2;\nexport const fresh = 3;\n');
  assert.deepEqual(found(await findAddedUnused(repo)), ['Unused export: src/lib/a.js:3 fresh']);
  commit();
  assert.deepEqual(found(await findAddedUnused(repo)), []);
  assert.deepEqual(found(await findAddedUnused(repo, { base: 'HEAD~1' })), ['Unused export: src/lib/a.js:3 fresh']);
});
