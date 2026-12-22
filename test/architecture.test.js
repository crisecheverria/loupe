import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkAddedArchitecture, checkArchitecture } from '../src/architecture.js';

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
const found = ({ findings }) => findings.map((f) => `${f.rule} ${f.name}:${f.line}`).sort();
const cycles = (report) => report.findings.filter((f) => f.cycle).map((f) => f.cycle);

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'codehealth-architecture-'));
  git('init', '-q', '-b', 'main');
  write('package.json', '{ "name": "root" }');
  write('packages/app/package.json', '{ "name": "@x/app", "dependencies": { "@x/ui": "*" } }');
  write('packages/ui/package.json', '{ "name": "@x/ui", "main": "dist/index.js" }');
  write('packages/ui/src/index.ts', "export { Button } from './Button';\n");
  write('packages/ui/src/Button.tsx', "import React from 'react';\nexport const Button = () => <b />;\n");
  write('packages/app/src/page.tsx', "import { Button } from '@x/ui';\nexport const Page = () => <Button />;\n");
  commit();
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

test('a clean repo has no findings', async () => {
  const report = await checkArchitecture(repo);
  assert.deepEqual(report.findings, []);
  assert.equal(report.metadata['checked-import-count'], 2);
});

test('finds a circle across packages and folders, with the shortest way round', async () => {
  write('packages/ui/package.json', '{ "name": "@x/ui", "dependencies": { "@x/app": "*" } }');
  write('packages/ui/src/Button.tsx', "import { Page } from '@x/app/page';\nexport const Button = () => <Page />;\n");
  const [cycle] = cycles(await checkArchitecture(repo));
  assert.equal(cycle.length, 4);
  assert.equal(cycle[0], cycle.at(-1));
  assert.deepEqual([...new Set(cycle)].sort(), ['packages/app/src/page.tsx', 'packages/ui/src/Button.tsx', 'packages/ui/src/index.ts']);
});

test('type-only and lazy imports do not make a circle, require does', async () => {
  const back = async (text) => {
    write('packages/ui/src/Button.tsx', `${text}\nexport const Button = () => <b />;\n`);
    return cycles(await checkArchitecture(repo)).length;
  };
  assert.equal(await back("import type { A } from './index';"), 0);
  assert.equal(await back("import { type A } from './index';"), 0);
  assert.equal(await back("const lazy = () => import('./index');"), 0);
  assert.equal(await back("const now = require('./index');"), 1);
  assert.equal(await back("import { type A, b } from './index.js';"), 1);
});

test('reports forbidden imports, types and lazy ones included, and undeclared packages', async () => {
  write('.codehealth.json', JSON.stringify({ architecture: { forbidden: [{ from: 'packages/!(app)/', to: 'packages/app/', message: 'nothing may import app' }] } }));
  write('packages/ui/src/Button.tsx', "import type { P } from '@x/app/page';\nconst lazy = () => import('../../app/src/page');\nimport x from '@x/app/missing';\nexport const Button = () => <b />;\n");
  const report = await checkArchitecture(repo);
  assert.deepEqual(found(report), [
    'Forbidden import packages/ui/src/Button.tsx:1',
    'Forbidden import packages/ui/src/Button.tsx:2',
    'Forbidden import packages/ui/src/Button.tsx:3',
    'Undeclared dependency packages/ui/src/Button.tsx:1',
    'Undeclared dependency packages/ui/src/Button.tsx:3',
  ]);
  assert.match(report.findings[0].details, /nothing may import app/);
});

test('a change is only blamed for the imports it adds', async () => {
  write('packages/ui/src/a.ts', "import { b } from './b';\nexport const a = 1;\n");
  write('packages/ui/src/b.ts', "import { a } from './a';\nexport const b = 1;\n");
  commit();
  write('packages/ui/src/a.ts', "import { b } from './b';\nexport const a = 2;\n");
  assert.deepEqual(found(await checkAddedArchitecture(repo)), []);
  assert.deepEqual(cycles(await checkArchitecture(repo)).length, 1);
  write('packages/ui/src/Button.tsx', "import {\n  Other,\n} from './index';\nexport const Button = () => <b />;\n");
  assert.deepEqual(found(await checkAddedArchitecture(repo)), ['Circular import packages/ui/src/Button.tsx:1']);
});

test('checks a whole branch against its base, and a folder on its own', async () => {
  git('switch', '-qc', 'feature');
  write('packages/ui/src/self.ts', "import { x } from './self';\nexport const x = 1;\n");
  commit();
  assert.deepEqual(found(await checkAddedArchitecture(repo)), []);
  assert.deepEqual(found(await checkAddedArchitecture(repo, { base: 'main' })), ['Circular import packages/ui/src/self.ts:1']);
  assert.deepEqual(found(await checkArchitecture(path.join(repo, 'packages/app'))), []);
});
