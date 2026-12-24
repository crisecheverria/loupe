import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findHotspots } from '../src/hotspots.js';

const complexSource = (ifs, note) =>
  `// ${note}\nexport function big(x) {\n  let y = 0;\n${Array.from({ length: ifs }, (_, i) => `  if (x === ${i}) y += 1;`).join('\n')}\n  return y;\n}\n`;

const repo = mkdtempSync(path.join(tmpdir(), 'codehealth-hotspots-'));
const git = (...args) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { stdio: 'pipe' });
const commit = (files) => {
  Object.entries(files).forEach(([name, text]) => writeFileSync(path.join(repo, name), text));
  git('add', '-A');
  git('commit', '-qm', 'change');
};
const names = (report) => report.hotspots.map((h) => h.name);

before(() => {
  git('init', '-q');
  mkdirSync(path.join(repo, 'src'));
  commit({ 'src/old name.js': complexSource(12, 'a1'), 'rare.js': complexSource(20, 'b1'), 'healthy.js': 'export const a = 1;\n', 'gone.js': complexSource(12, 'c1') });
  commit({ 'src/old name.js': complexSource(12, 'a2'), 'healthy.js': 'export const a = 2;\n' });
  git('mv', 'src/old name.js', 'src/new é.js');
  git('rm', '-q', 'gone.js');
  commit({ 'healthy.js': 'export const a = 3;\n' });
  commit({ 'src/new é.js': complexSource(12, 'a3') });
});

after(() => rmSync(repo, { recursive: true, force: true }));

test('ranks unhealthy, often-changed files first and leaves out healthy and deleted ones', async () => {
  const report = await findHotspots(repo);
  assert.deepEqual(names(report), ['src/new é.js', 'rare.js']);
  assert.ok(report.hotspots.every((h) => h.loc > 1));
});

test('counts commits made before a rename', async () => {
  const [first] = (await findHotspots(repo)).hotspots;
  assert.equal(first.commits, 4);
  assert.equal(first.hotspot, Math.round((10 - first.score) * 4 * 100) / 100);
});

test('looks only inside the given folder and respects the limit', async () => {
  assert.deepEqual(names(await findHotspots(path.join(repo, 'src'))), ['src/new é.js']);
  assert.deepEqual(names(await findHotspots(repo, { limit: 1 })), ['src/new é.js']);
});

test('rejects an invalid limit', async () => {
  await assert.rejects(findHotspots(repo, { limit: 0 }), /limit/);
});
