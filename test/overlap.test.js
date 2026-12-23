import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findOverlap } from '../src/overlap.js';

const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'codehealth-overlap-test-')));
const at = (name) => path.join(root, name);
const git = (name, ...args) =>
  execFileSync('git', ['-C', at(name), '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { stdio: 'pipe', encoding: 'utf8' });
const write = (name, files) => Object.entries(files).forEach(([file, text]) => writeFileSync(path.join(at(name), file), text));
const commit = (name, files) => {
  write(name, files);
  git(name, 'add', '-A');
  git(name, 'commit', '-qm', 'change');
};
const worktree = (name, from = 'main') => git('main', 'worktree', 'add', '-q', '-b', name, at(name), from);
const lines = (changes = {}) => Array.from({ length: 30 }, (_, i) => changes[i + 1] ?? `line ${i + 1}`).join('\n');
const pairOf = (report, ...wanted) => report.pairs.find((pair) => wanted.every((name) => pair.worktrees.includes(at(name))));
const state = () => [git('main', 'for-each-ref'), git('main', 'count-objects', '-v'), git('new', 'status', '--porcelain')].join('\n');

let report;
let untouched;

before(() => {
  execFileSync('git', ['init', '-q', '-b', 'main', at('main')]);
  commit('main', { 'shared é.txt': lines(), 'far.txt': lines(), 'moved.txt': lines(), 'same.txt': 'a\n', 'skip.txt': 'a\n', '.codehealth.json': '{"ignore":["skip.txt"]}' });
  ['one', 'two', 'new', 'idle', 'landed'].forEach((name) => worktree(name));
  commit('one', { 'shared é.txt': lines({ 5: 'one' }), 'far.txt': lines({ 2: 'one' }), 'same.txt': 'b\n', 'skip.txt': 'one\n', 'moved.txt': lines({ 9: 'one' }) });
  commit('two', { 'shared é.txt': lines({ 5: 'two' }), 'far.txt': lines({ 28: 'two' }), 'same.txt': 'b\n', 'skip.txt': 'two\n' });
  git('two', 'mv', 'moved.txt', 'renamed.txt');
  commit('two', { 'renamed.txt': lines({ 9: 'two' }) });
  worktree('top', 'one');
  commit('top', { 'shared é.txt': lines({ 5: 'one', 20: 'top' }) });
  write('new', { 'shared é.txt': lines({ 5: 'new' }), 'added.txt': 'new\n' });
  commit('landed', { 'landed.txt': 'x\n', 'far.txt': lines({ 15: 'landed' }) });
  commit('main', { 'far.txt': lines({ 22: 'main first' }) });
  git('main', 'merge', '-q', '--squash', 'landed');
  git('main', 'commit', '-qm', 'squashed');
  commit('main', { 'landed.txt': 'changed on main since\n' });
  const earlier = state();
  report = findOverlap(at('one'));
  untouched = earlier === state();
});

after(() => rmSync(root, { recursive: true, force: true }));

test('tells conflicts from files that merge cleanly', () => {
  const pair = pairOf(report, 'one', 'two');
  assert.deepEqual(pair.files.toSorted(), ['far.txt', 'moved.txt', 'shared é.txt']);
  assert.deepEqual(pair.conflicts.toSorted(), ['renamed.txt', 'shared é.txt']);
  assert.equal(pair.stacked, null);
});

test('counts uncommitted and new files, and leaves the repository alone', () => {
  assert.deepEqual(pairOf(report, 'one', 'new').conflicts, ['shared é.txt']);
  const listed = report.worktrees.find((w) => w.path === at('new'));
  assert.equal(listed.uncommitted, true);
  assert.equal(listed['changed-file-count'], 2);
  assert.equal(untouched, true);
});

test('names a stack instead of calling it a conflict', () => {
  const pair = pairOf(report, 'one', 'top');
  assert.deepEqual(pair.stacked, { base: at('one'), top: at('top') });
  assert.deepEqual([pair.files, pair.conflicts], [[], []]);
});

test('leaves out worktrees with nothing new, squash merges included even when main moved on', () => {
  assert.deepEqual(report.worktrees.map((w) => path.basename(w.path)).toSorted(), ['new', 'one', 'top', 'two']);
  assert.equal(report.metadata['worktree-count'], 7);
});

test('tells which other worktrees change given files, and how recently', () => {
  const { touching } = findOverlap(at('one'), { files: ['shared é.txt', 'added.txt'] });
  assert.deepEqual(touching.map((w) => [path.basename(w.path), w.files]).toSorted(), [['new', ['added.txt', 'shared é.txt']], ['top', ['shared é.txt']], ['two', ['shared é.txt']]]);
  assert.ok(touching.every((w) => w.recent));
  assert.deepEqual(findOverlap(at('one'), { files: ['nobody.txt'] }).touching, []);
});

test('calls work recent by its last commit or a later uncommitted edit', () => {
  const recent = () => findOverlap(at('one'), { files: ['old.txt', 'edit.txt'] }).touching.map((w) => w.recent);
  worktree('old');
  write('old', { 'old.txt': 'x\n' });
  git('old', 'add', '-A');
  execFileSync('git', ['-C', at('old'), '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'old'], { env: { ...process.env, GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z' } });
  assert.deepEqual(recent(), [false]);
  write('old', { 'edit.txt': 'y\n' });
  assert.deepEqual(recent(), [true]);
});

test('rejects an unknown base, and reports a worktree whose folder is gone', () => {
  assert.throws(() => findOverlap(at('main'), { base: 'nope' }), /unknown base "nope"/);
  rmSync(at('idle'), { recursive: true });
  assert.deepEqual(findOverlap(at('main')).errors, [{ path: at('idle'), error: 'the folder is missing' }]);
});
