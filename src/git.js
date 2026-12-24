import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { isSupported } from './analyze.js';

const GENERATED = /(^|\/)(node_modules|__generated__|generated|dist|build)\/|\.generated\.|\.min\.js$/;

// Exit codes in `accepted` are answers rather than failures (merge-tree's 1 means conflicts).
export const git = (repo, args, env = {}, accepted = []) => {
  try {
    return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, ...env } });
  } catch (error) {
    if (accepted.includes(error.status)) return error.stdout;
    throw error;
  }
};

export const succeeds = (repo, args) => {
  try {
    git(repo, args);
    return true;
  } catch {
    return false;
  }
};

const DEFAULT_BASES = ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master'];

export const isCommit = (repo, ref) => succeeds(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);

export const findBase = (repo, wanted) => {
  const base = (wanted ? [wanted] : DEFAULT_BASES).find((ref) => isCommit(repo, ref));
  if (!base) throw new Error(wanted ? `unknown base "${wanted}"` : 'no main branch found; name one with --base');
  return base;
};

export const repoRoot = (repo) => git(repo, ['rev-parse', '--show-toplevel']).trim();

export const isAnalyzable = (file) => isSupported(file) && !GENERATED.test(file);

const TEST_FILE = /(^|\/)(__\w*tests?__|__mocks__|tests?|e2e)\/|\.(test|spec)\.[^/]+$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$|Tests?\.java$|_spec\.lua$/;

export const isTestFile = (file) => TEST_FILE.test(file);

// With -z git separates names by NUL and never quotes them, whatever characters they have.
export const names = (output) => output.split('\0').filter(Boolean);

export const untrackedFiles = (repo) => names(git(repo, ['ls-files', '-z', '--others', '--exclude-standard']));

// Tracked and new files with this name, in any folder.
export const filesNamed = (repo, name) => {
  const found = git(repo, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', name, `*/${name}`]).split('\0');
  return [...new Set(found)].filter((file) => file && existsSync(path.join(repo, file)));
};

export const mergeBase = (repo, ref) => git(repo, ['merge-base', ref, 'HEAD']).trim();

const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

// Line numbers added per file since the ref. Hunk bodies are skipped by their length,
// so code that looks like a diff header can't be mistaken for one.
export const addedLines = (repo, ref) => {
  const diff = git(repo, ['-c', 'core.quotepath=false', 'diff', '-U0', '-M', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', ref]).split('\n');
  const added = new Map();
  let current = null;
  for (let i = 0; i < diff.length; i += 1) {
    const hunk = HUNK.exec(diff[i]);
    if (hunk) {
      const [removed, first, count] = [Number(hunk[1] ?? 1), Number(hunk[2]), Number(hunk[3] ?? 1)];
      Array.from({ length: count }, (_, k) => current.add(first + k));
      i += removed + count;
    } else if (diff[i].startsWith('+++ ')) {
      current = new Set();
      added.set(diff[i].slice('+++ b/'.length).replace(/\t$/, ''), current);
    }
  }
  return added;
};
