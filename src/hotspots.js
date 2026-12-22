import { existsSync } from 'node:fs';
import path from 'node:path';
import { isIgnored, loadConfig } from './config.js';
import { git, isAnalyzable, repoRoot } from './git.js';
import { reviewFile } from './review.js';

export const DEFAULT_SINCE = '6 months ago';
export const DEFAULT_LIMIT = 20;

const MAX_SCORE = 10;
const MAX_PENALTY = 9;
const BATCH_SIZE = 16;
const TEST_FILE = /(^|\/)(__tests__|__mocks__|tests?|e2e)\/|\.(test|spec)\.[^/]+$/;
const RENAME_OR_COPY = /^[RC]/;

const round = (value) => Math.round(value * 100) / 100;

// `git log -z --name-status` gives: status, path (or status, old path, new path for renames).
const parseChanges = (output) => {
  const tokens = output.split('\0').map((token) => token.replace(/^\n+/, '')).filter(Boolean);
  const changes = [];
  for (let i = 0; i < tokens.length; ) {
    const status = tokens[i];
    const pathCount = RENAME_OR_COPY.test(status) ? 2 : 1;
    const paths = tokens.slice(i + 1, i + 1 + pathCount);
    changes.push({ status, from: paths[0], to: paths.at(-1) });
    i += 1 + pathCount;
  }
  return changes;
};

// Commits per file, newest first, so earlier commits of a renamed file count towards its current name.
const commitCounts = (repo, since) => {
  const output = git(repo, ['log', '--no-merges', `--since=${since}`, '-M', '--name-status', '--format=', '-z']);
  const currentName = new Map();
  const counts = new Map();
  for (const { status, from, to } of parseChanges(output)) {
    const name = currentName.get(to) ?? to;
    counts.set(name, (counts.get(name) ?? 0) + 1);
    if (status.startsWith('R')) {
      currentName.delete(to);
      currentName.set(from, name);
    }
  }
  return counts;
};

const measure = async (repo, { name, commits }) => {
  const review = await reviewFile(path.join(repo, name));
  if (review.error) return { name, commits, error: review.error };
  return { name, commits, score: review.score, hotspot: round((MAX_SCORE - review.score) * commits) };
};

const byHotspot = (a, b) => b.hotspot - a.hotspot || b.commits - a.commits || a.name.localeCompare(b.name);

// Candidates come most-changed first. Once even the worst possible health could not
// lift the next file into the list, the remaining files don't need analyzing.
const rank = async (repo, candidates, limit) => {
  let top = [];
  let analyzed = 0;
  const errors = [];
  const canStillEnter = (next) => next && (top.length < limit || next.commits * MAX_PENALTY >= top.at(-1).hotspot);
  while (canStillEnter(candidates[analyzed])) {
    const batch = candidates.slice(analyzed, analyzed + BATCH_SIZE);
    const measured = await Promise.all(batch.map((candidate) => measure(repo, candidate)));
    errors.push(...measured.filter((m) => m.error));
    top = [...top, ...measured.filter((m) => m.hotspot > 0)].sort(byHotspot).slice(0, limit);
    analyzed += batch.length;
  }
  return { hotspots: top, analyzed, errors };
};

const isCandidate = (name, config) =>
  isAnalyzable(name) && !isIgnored(name, config) && !(config.hotspots.excludeTests && TEST_FILE.test(name));

export const findHotspots = async (directory, { since = DEFAULT_SINCE, limit = DEFAULT_LIMIT } = {}) => {
  if (!Number.isInteger(limit) || limit < 1) throw new Error('limit must be a whole number of 1 or more');
  const repo = repoRoot(directory);
  const config = loadConfig(repo);
  const prefix = git(directory, ['rev-parse', '--show-prefix']).replace(/\n$/, '');
  const candidates = [...commitCounts(repo, since)]
    .map(([name, commits]) => ({ name, commits }))
    .filter(({ name }) => name.startsWith(prefix) && isCandidate(name, config) && existsSync(path.join(repo, name)))
    .sort((a, b) => b.commits - a.commits);
  const { hotspots, analyzed, errors } = await rank(repo, candidates, limit);
  return { repo, since, metadata: { 'changed-file-count': candidates.length, 'analyzed-file-count': analyzed }, hotspots, errors };
};
