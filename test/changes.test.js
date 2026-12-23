import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkUncommitted } from '../src/changes.js';

let repo;
const git = (...args) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { stdio: 'pipe' });

// Each is nearly the same as the others: only the name and the operator differ.
const search = (name, sign) =>
  `export function ${name}(items, target) {\n  let low = 0;\n  let high = items.length - 1;\n  let found = -1;\n  while (low <= high) {\n    const middle = Math.floor((low + high) / 2);\n    if (items[middle] ${sign} target) {\n      found = middle;\n      high = middle - 1;\n    } else {\n      low = middle + 1;\n    }\n  }\n  return found;\n}\n`;
const SEARCHES = [search('a', '>='), search('b', '>'), search('c', '<='), search('d', '<')];
const write = (functions) => writeFileSync(path.join(repo, 'a.js'), functions.join('\n'));
const verdict = async () => (await checkUncommitted(repo)).results[0];

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'codehealth-changes-'));
  git('init', '-q', '-b', 'main');
  write(SEARCHES);
  git('add', '-A');
  git('commit', '-qm', 'first');
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

test('one more near-copy fails the check, even where it costs no more points', async () => {
  write([...SEARCHES, search('e', '===')]);
  const result = await verdict();
  assert.equal(result['new-score'], result['old-score']);
  assert.equal(result.verdict, 'degraded');
});

test('renaming or removing a near-copy does not fail the check', async () => {
  write([...SEARCHES.slice(0, 3), search('renamed', '<')]);
  assert.equal((await verdict()).verdict, 'stable');
  write(SEARCHES.slice(0, 3));
  assert.notEqual((await verdict()).verdict, 'degraded');
});
