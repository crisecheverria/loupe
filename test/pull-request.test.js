import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pullRequestLines, reviewPullRequest } from '../src/pull-request.js';

const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'codehealth-pull-test-')));
const at = (...names) => path.join(root, ...names);
const git = (name, ...args) =>
  execFileSync('git', ['-C', at(name), '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { stdio: 'pipe', encoding: 'utf8' });
const commit = (name, files) => {
  Object.entries(files).forEach(([file, text]) => writeFileSync(at(name, file), text));
  git(name, 'add', '-A');
  git(name, 'commit', '-qm', 'change');
};
const steps = (name, count) => `export function ${name}(b) {\n  let sum = 0;\n${Array.from({ length: count }, (_, i) => `  if (b.has('${i}')) sum += b.size;`).join('\n')}\n  return sum;\n}\n`;
const branches = (name, count) => `export function ${name}(a) {\n${Array.from({ length: count }, (_, i) => `  if (a === ${i}) return ${i * 7};`).join('\n')}\n  return a;\n}\n`;
const copied = 'export const rows = (items) => items.filter((i) => i.active && i.price > 10).map((i) => ({ id: i.id, total: i.price * i.count + i.fee, name: i.name.trim() })).sort((a, b) => a.total - b.total).slice(0, 10);\n';
const checkouts = () => readdirSync(tmpdir()).filter((name) => name.startsWith('codehealth-pr-'));
const state = () => [git('mine', 'status', '--porcelain'), git('mine', 'worktree', 'list'), git('mine', 'branch'), git('mine', 'stash', 'list')].join('\n');

let report;
let existing;
let untouched;

before(async () => {
  execFileSync('git', ['init', '-q', '-b', 'main', at('theirs')]);
  commit('theirs', { 'package.json': '{ "name": "x", "main": "main.js" }', 'main.js': "import './large.js';\nimport './small.js';\nimport './rows.js';\n", 'large.js': branches('large', 3), 'small.js': steps('small', 12), 'rows.js': copied });
  execFileSync('git', ['clone', '-q', at('theirs'), at('mine')], { stdio: 'pipe' });
  git('theirs', 'switch', '-qc', 'feature/search');
  commit('theirs', { 'large.js': branches('large', 30), 'small.js': steps('small', 13), 'again.js': copied.replace('rows', 'again') });
  writeFileSync(at('mine', 'main.js'), 'work in progress');
  writeFileSync(at('mine', '.git', 'hooks', 'post-checkout'), `#!/bin/sh\ntouch '${at('hook-ran')}'\n`);
  chmodSync(at('mine', '.git', 'hooks', 'post-checkout'), 0o755);
  existing = checkouts();
  const earlier = state();
  report = await reviewPullRequest(at('mine'), 'feature/search');
  untouched = earlier === state();
});

after(() => rmSync(root, { recursive: true, force: true }));

test('fetches the branch and lists what got worse, biggest drop first', () => {
  assert.deepEqual([report.branch, report.base, report.fetched], ['origin/feature/search', 'origin/HEAD', true]);
  assert.deepEqual(report.worse.map((r) => [r.name, r.small]), [['large.js', false], ['small.js', true]]);
});

test('runs the other checks on what the branch adds', () => {
  assert.deepEqual(report.duplicates.map((d) => [d.name, d.copies[0].name]), [['again.js', 'rows.js']]);
  assert.deepEqual(report.unused.map((f) => f.name), ['again.js']);
  assert.deepEqual(report.errors, []);
});

test('leaves the repository, work in progress and temporary folders as they were, and runs no hooks', () => {
  assert.ok(untouched);
  assert.deepEqual(checkouts(), existing);
  assert.equal(existsSync(at('hook-ran')), false);
});

test('prints small drops on one line, without their findings', () => {
  const lines = pullRequestLines(report);
  assert.match(lines[0], /^origin\/feature\/search \(\w{10}\) against origin\/HEAD: 3 files checked, 2 worse, 0 better$/);
  assert.equal(lines.filter((line) => line.startsWith('small.js')).length, 1);
  assert.ok(lines.some((line) => line.startsWith('large.js:1:   introduced [Complex Method] large:')));
});

test('without the server it says the version may be old, and an unknown branch is an error', async () => {
  renameSync(at('theirs'), at('gone'));
  const offline = await reviewPullRequest(at('mine'), 'feature/search');
  assert.equal(offline.fetched, false);
  assert.match(pullRequestLines(offline)[1], /may be old/);
  await assert.rejects(reviewPullRequest(at('mine'), 'nope'), /no branch "nope"/);
  assert.deepEqual(checkouts(), existing);
});
