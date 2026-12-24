import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkUncommitted } from '../src/changes.js';
import { CONFIG_FILE, isIgnored, loadConfig } from '../src/config.js';
import { findHotspots } from '../src/hotspots.js';
import { reviewFile } from '../src/review.js';
import { THRESHOLDS } from '../src/smells.js';

const SOURCE = `export function big(x, a, b, c) {\n  let y = 0;\n${Array.from({ length: 12 }, (_, i) => `  if (x === ${i}) y += 1;`).join('\n')}\n  if (a && b && c) y += 1;\n  return y;\n}\n`;

let repo;
const git = (...args) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { stdio: 'pipe' });
const write = (name, text) => {
  mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
  writeFileSync(path.join(repo, name), text);
};
const configure = (config) => write(CONFIG_FILE, JSON.stringify(config));
const categories = async () => (await reviewFile(path.join(repo, 'src/app.js'))).review.map((f) => f.category).sort();
const hotspotNames = async () => (await findHotspots(repo)).hotspots.map((h) => h.name).sort();

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'loupe-config-'));
  git('init', '-q');
  write('src/app.js', SOURCE);
  write('src/__tests__/app.test.js', SOURCE);
  write('legacy/old.js', SOURCE);
  git('add', '-A');
  git('commit', '-qm', 'first');
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

test('without a config file the defaults apply', async () => {
  assert.deepEqual(loadConfig(repo).limits, THRESHOLDS);
  assert.deepEqual(await categories(), ['Complex Conditional', 'Complex Method']);
  assert.deepEqual(await hotspotNames(), ['legacy/old.js', 'src/__tests__/app.test.js', 'src/app.js']);
});

test('repo limits replace only the defaults they name', async () => {
  configure({ limits: { complexity: 30 } });
  assert.deepEqual(await categories(), ['Complex Conditional']);
  configure({ limits: { conditionalOperators: 3 } });
  assert.deepEqual(await categories(), ['Complex Method']);
});

test('ignored files are left out of hotspots, but still reviewed when named', async () => {
  configure({ ignore: ['legacy/', 'src/*.js'] });
  assert.deepEqual(await hotspotNames(), ['src/__tests__/app.test.js']);
  assert.equal((await categories()).length, 2);
});

test('ignored files are left out of the uncommitted check', async () => {
  configure({ ignore: ['legacy'] });
  write('legacy/old.js', `${SOURCE}// changed\n`);
  write('src/app.js', `${SOURCE}// changed\n`);
  assert.deepEqual((await checkUncommitted(repo)).results.map((r) => r.name), ['src/app.js']);
});

test('excludeTests leaves test files out of hotspots', async () => {
  configure({ hotspots: { excludeTests: true } });
  assert.deepEqual(await hotspotNames(), ['legacy/old.js', 'src/app.js']);
});

test('ignore patterns match files, folders and globs', () => {
  const ignored = (pattern, file) => isIgnored(file, { ignore: [pattern] });
  assert.ok(ignored('./a/texts.js', 'a/texts.js'));
  assert.ok(ignored('/a', 'a/b/c.js'));
  assert.ok(ignored('**/*.stories.tsx', 'a/b/x.stories.tsx'));
  assert.ok(ignored('**/legacy', 'a/legacy/x.js'));
  assert.ok(!ignored('a', 'ab/x.js'));
});

test('a mistake in the config is an error, not ignored', () => {
  configure({ limits: { complexty: 12 } });
  assert.throws(() => loadConfig(repo), /\.loupe\.json is invalid.*complexty/);
  configure({ limits: { complexity: 'high' } });
  assert.throws(() => loadConfig(repo), /limits\.complexity/);
  write(CONFIG_FILE, '{ nope');
  assert.throws(() => loadConfig(repo), /not valid JSON/);
});

test('a settings file with the old name still works, and the new name wins', () => {
  write('.codehealth.json', JSON.stringify({ limits: { complexity: 30 } }));
  assert.equal(loadConfig(repo).limits.complexity, 30);
  configure({ limits: { complexity: 40 } });
  assert.equal(loadConfig(repo).limits.complexity, 40);
});

test('a worktree uses the main checkout config unless it has its own', async () => {
  const worktree = path.join(repo, 'trees/one');
  git('worktree', 'add', '-q', worktree);
  configure({ limits: { complexity: 30 } });
  assert.equal(loadConfig(worktree).limits.complexity, 30);
  assert.deepEqual((await reviewFile(path.join(worktree, 'src/app.js'))).review.map((f) => f.category), ['Complex Conditional']);
  write(`trees/one/${CONFIG_FILE}`, JSON.stringify({ limits: { complexity: 40 } }));
  assert.equal(loadConfig(worktree).limits.complexity, 40);
});
