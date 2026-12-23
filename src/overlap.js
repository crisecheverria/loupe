import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isIgnored, loadConfig, matchesPattern } from './config.js';
import { git, names, repoRoot, succeeds } from './git.js';

const DEFAULT_BASES = ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master'];
const RECENT_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
const NO_COMMIT = /^0+$/;
const IDENTITY = { GIT_AUTHOR_NAME: 'codehealth', GIT_AUTHOR_EMAIL: 'codehealth@example.invalid', GIT_COMMITTER_NAME: 'codehealth', GIT_COMMITTER_EMAIL: 'codehealth@example.invalid' };

const isCommit = (repo, ref) => succeeds(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);

const findBase = (repo, wanted) => {
  const base = (wanted ? [wanted] : DEFAULT_BASES).find((ref) => isCommit(repo, ref));
  if (!base) throw new Error(wanted ? `unknown base "${wanted}"` : 'no main branch found; name one with --base');
  return base;
};

// One record per worktree: "worktree <path>", "HEAD <sha>", then "branch <ref>", "detached", "bare" or "prunable".
const listWorktrees = (repo) =>
  git(repo, ['worktree', 'list', '--porcelain', '-z'])
    .split('\0\0')
    .filter(Boolean)
    .map((record) => new Map(record.split('\0').map((line) => [line.split(' ', 1)[0], line.slice(line.indexOf(' ') + 1)])))
    .filter((fields) => fields.has('HEAD') && !NO_COMMIT.test(fields.get('HEAD')))
    .map((fields) => ({
      path: fields.get('worktree'),
      branch: fields.get('branch')?.replace('refs/heads/', '') ?? `detached at ${fields.get('HEAD').slice(0, 10)}`,
      head: fields.get('HEAD'),
    }));

// Everything git writes here goes to a temporary folder, so the repository stays as it is.
const scratchEnv = (repo, scratch) => {
  const objects = path.join(scratch, 'objects');
  mkdirSync(objects);
  return { ...IDENTITY, GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: git(repo, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']).trim() };
};

// A commit of the worktree as it is now, uncommitted and new files included.
const snapshot = (worktree, env, scratch) => {
  const status = git(worktree.path, ['--no-optional-locks', 'status', '--porcelain', '-z']);
  if (!status) return worktree.head;
  const index = path.join(mkdtempSync(path.join(scratch, 'index-')), 'index');
  copyFileSync(git(worktree.path, ['rev-parse', '--path-format=absolute', '--git-path', 'index']).trim(), index);
  const withIndex = { ...env, GIT_INDEX_FILE: index };
  git(worktree.path, ['add', '-A'], withIndex);
  const tree = git(worktree.path, ['write-tree'], withIndex).trim();
  return git(worktree.path, ['commit-tree', tree, '-p', worktree.head, '-m', 'snapshot'], env).trim();
};

const createReader = (repo, env) => {
  const run = (args) => git(repo, args, env);
  const changed = (from, to) => names(run(['diff', '-z', '--no-renames', '--name-only', from, to]));
  const treeOf = (commit) => run(['rev-parse', `${commit}^{tree}`]).trim();
  const mergeBase = (a, b) => run(['merge-base', a, b]).trim();
  // Old and new names, as [status, old, new, status, old, new, ...].
  const renames = (from, to) => {
    const fields = names(run(['diff', '-z', '-M', '--diff-filter=R', '--name-status', from, to]));
    return Array.from({ length: fields.length / 3 }, (_, i) => fields.slice(i * 3 + 1, i * 3 + 3));
  };
  // merge-tree exits with 1 when there are conflicts, and lists the files after the tree's id.
  const merge = (a, b) => {
    const [tree, ...conflicts] = names(git(repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', a, b], env, [1]));
    return { tree, conflicts };
  };
  return { run, changed, treeOf, mergeBase, renames, merge };
};

// The base's commits since a point, newest first, each with the files it changed.
const landedSince = (reader, base, parted, files) =>
  reader
    .run(['log', '--first-parent', '--diff-merges=first-parent', '--no-renames', '--full-diff', '--name-only', '-z', '--format=%x01%H', `${parted}..${base}`, '--', ...files])
    .split('\x01')
    .filter(Boolean)
    .map((record) => names(record).map((field) => field.replace(/^\n/, '')))
    .map(([id, ...changed]) => ({ id, changed: changed.filter(Boolean) }));

// A squash merge leaves no link to the branch. It is one if merging the branch into the
// commit's parent gives exactly that commit, whatever the base did before or since.
const wasSquashed = (reader, base, { commit, parted, own }) => {
  const ours = new Set(own);
  return landedSince(reader, base, parted, own)
    .filter(({ changed }) => changed.length > 0 && changed.every((file) => ours.has(file)))
    .some(({ id }) => reader.merge(`${id}^`, commit).tree === reader.treeOf(id));
};

const isMerged = (reader, base, work) => {
  if (work.own.length === 0) return true;
  return reader.merge(base, work.commit).tree === reader.treeOf(base) || wasSquashed(reader, base, work);
};

// When someone last worked here: the last commit, or a later edit that isn't committed yet.
const lastChange = (reader, { path: folder, head, commit }) => {
  const committed = Number(reader.run(['log', '-1', '--format=%ct', head])) * 1000;
  const edited = (head === commit ? [] : reader.changed(head, commit)).map((file) => statSync(path.join(folder, file), { throwIfNoEntry: false })?.mtimeMs ?? 0);
  return new Date(Math.max(committed, ...edited));
};

const describeWorktree = (reader, base, worktree) => {
  const parted = reader.mergeBase(base, worktree.commit);
  const own = reader.changed(parted, worktree.commit);
  const merged = isMerged(reader, base, { commit: worktree.commit, parted, own });
  return { ...worktree, files: merged ? [] : own, lastChange: lastChange(reader, worktree) };
};

const relationOf = (repo, a, b) => {
  const contains = (older, newer) => succeeds(repo, ['merge-base', '--is-ancestor', older.head, newer.head]);
  if (a.head === b.head) return null;
  if (contains(a, b)) return { base: a.path, top: b.path };
  return contains(b, a) ? { base: b.path, top: a.path } : null;
};

// Files both changed since they parted, leaving out those that ended up the same.
const sharedFiles = (reader, a, b, isWatched) => {
  const candidates = a.files.filter((file) => b.files.includes(file) && isWatched(file));
  if (candidates.length === 0) return { files: [], conflicts: [] };
  const parted = reader.mergeBase(a.commit, b.commit);
  const changes = [[parted, a.commit], [parted, b.commit], [a.commit, b.commit]].map(([from, to]) => new Set(reader.changed(from, to)));
  const files = candidates.filter((file) => changes.every((set) => set.has(file)));
  if (files.length === 0) return { files, conflicts: [] };
  const renamed = [a, b].flatMap((side) => reader.renames(parted, side.commit)).filter(([from]) => files.includes(from));
  const relevant = new Set([...files, ...renamed.map(([, to]) => to)]);
  return { files, conflicts: reader.merge(a.commit, b.commit).conflicts.filter((file) => relevant.has(file)) };
};

const comparePairs = (repo, reader, worktrees, isWatched) =>
  worktrees
    .flatMap((a, i) => worktrees.slice(i + 1).map((b) => [a, b]))
    .map(([a, b]) => ({ worktrees: [a.path, b.path], stacked: relationOf(repo, a, b), ...sharedFiles(reader, a, b, isWatched) }))
    .filter((pair) => pair.stacked || pair.files.length > 0)
    .sort((x, y) => y.conflicts.length - x.conflicts.length || y.files.length - x.files.length);

const readWorktrees = (repo, reader, base, takeSnapshot) => {
  const read = [];
  const errors = [];
  for (const worktree of listWorktrees(repo)) {
    try {
      if (!existsSync(worktree.path)) throw new Error('the folder is missing');
      read.push(describeWorktree(reader, base, { ...worktree, commit: takeSnapshot(worktree) }));
    } catch (error) {
      errors.push({ path: worktree.path, error: error.message.split('\n')[0] });
    }
  }
  return { read, errors };
};

const summarize = ({ path: folder, branch, files, lastChange: changed, head, commit }) => ({
  path: folder,
  branch,
  'last-change': changed.toISOString().slice(0, 10),
  recent: Date.now() - changed.getTime() <= RECENT_DAYS * DAY_MS,
  uncommitted: head !== commit,
  'changed-file-count': files.length,
});

// The other worktrees that already change any of these files or folders.
const findTouching = (worktrees, wanted) =>
  worktrees
    .map((worktree) => ({ ...summarize(worktree), files: worktree.files.filter((file) => wanted.some((pattern) => matchesPattern(file, pattern))) }))
    .filter((worktree) => worktree.files.length > 0);

// Which worktrees change the same files, and where merging them would conflict.
// With `files`, only which other worktrees change those: to ask before starting work.
export const findOverlap = (directory, { base: wanted, files } = {}) => {
  const repo = repoRoot(directory);
  const base = findBase(repo, wanted);
  const config = loadConfig(repo);
  const scratch = mkdtempSync(path.join(tmpdir(), 'codehealth-overlap-'));
  try {
    const env = scratchEnv(repo, scratch);
    const reader = createReader(repo, env);
    const { read, errors } = readWorktrees(repo, reader, base, (worktree) => snapshot(worktree, env, scratch));
    const active = read.filter((worktree) => worktree.files.length > 0);
    const report = { repo, base, metadata: { 'worktree-count': read.length, 'active-count': active.length } };
    if (files) return { ...report, touching: findTouching(active.filter((worktree) => worktree.path !== repo), files), errors };
    return {
      ...report,
      worktrees: active.map(summarize),
      pairs: comparePairs(repo, reader, active, (file) => !isIgnored(file, config)),
      errors,
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};
