import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { isIgnored, loadConfig } from './config.js';
import { git, isAnalyzable, mergeBase, names, repoRoot, untrackedFiles } from './git.js';
import { reviewSource } from './review.js';
import { NEAR_COPY } from './smells.js';

const NEW_FILE_MIN_SCORE = 9;

const tryGit = (repo, args) => {
  try {
    return git(repo, args);
  } catch {
    return null;
  }
};

const changedSince = (repo, ref) => names(git(repo, ['diff', '-z', '--name-only', '--diff-filter=d', ref]));

const uniqueSupported = (repo, files) => {
  const config = loadConfig(repo);
  return [...new Set(files)].filter((file) => isAnalyzable(file) && !isIgnored(file, config));
};

const baseKey = (finding) => `${finding.category}|${finding.function ?? ''}`;

const keyed = (findings) =>
  findings.map((finding, i) => {
    const occurrence = findings.slice(0, i).filter((other) => baseKey(other) === baseKey(finding)).length;
    return [`${baseKey(finding)}|${occurrence}`, finding];
  });

const compareFindings = (before, after) => {
  const beforeByKey = new Map(keyed(before));
  const afterByKey = new Map(keyed(after));
  const introduced = [...afterByKey].filter(([key]) => !beforeByKey.has(key)).map(([, f]) => ({ change: 'introduced', ...f }));
  const worsened = [...afterByKey]
    .filter(([key, f]) => beforeByKey.has(key) && f.penalty > beforeByKey.get(key).penalty)
    .map(([key, f]) => ({ change: 'worsened', ...f, before: beforeByKey.get(key).details }));
  const fixed = [...beforeByKey].filter(([key]) => !afterByKey.has(key)).map(([, f]) => ({ change: 'fixed', ...f }));
  return [...introduced, ...worsened, ...fixed];
};

const nearCopies = (result) => result.review.filter((f) => f.category === NEAR_COPY).length;

// Compares penalties, not scores: two very unhealthy files can round to the same score.
const verdictOf = (before, after) => {
  if (!before) return after.score >= NEW_FILE_MIN_SCORE ? 'new' : 'new-unhealthy';
  // A file loses only so much for near-copies, so one more may cost nothing: count them too.
  if (after.penalty > before.penalty + 0.005 || nearCopies(after) > nearCopies(before)) return 'degraded';
  if (after.penalty < before.penalty - 0.005) return 'improved';
  return 'stable';
};

const compareFile = async (repo, ref, file) => {
  const absolute = path.join(repo, file);
  const oldText = tryGit(repo, ['show', `${ref}:${file}`]);
  const after = await reviewSource(await readFile(absolute, 'utf8'), absolute);
  if (after.error) return { name: file, verdict: 'unknown', error: after.error };
  const before = oldText === null ? null : await reviewSource(oldText, absolute);
  const old = before?.error ? null : before;
  return {
    name: file,
    verdict: verdictOf(old, after),
    'old-score': old?.score ?? null,
    'new-score': after.score,
    'old-penalty': old?.penalty ?? null,
    'new-penalty': after.penalty,
    findings: compareFindings(before?.review ?? [], after.review),
  };
};

const summarize = async (repo, ref, files) => {
  const results = await Promise.all(files.map((file) => compareFile(repo, ref, file)));
  const failing = results.filter((r) => r.verdict === 'degraded' || r.verdict === 'new-unhealthy');
  return {
    quality_gates: failing.length === 0 ? 'passed' : 'failed',
    metadata: { base: ref, 'checked-file-count': files.length, failing: failing.map((r) => r.name), unreadable: results.filter((r) => r.error).map((r) => r.name) },
    results,
  };
};

export const checkUncommitted = async (repoPath) => {
  const repo = repoRoot(repoPath);
  const files = uniqueSupported(repo, [...changedSince(repo, 'HEAD'), ...untrackedFiles(repo)]);
  return summarize(repo, 'HEAD', files);
};

export const checkBranch = async (repoPath, baseRef = 'main') => {
  const repo = repoRoot(repoPath);
  const base = mergeBase(repo, baseRef);
  const files = uniqueSupported(repo, [...changedSince(repo, base), ...untrackedFiles(repo)]);
  return { ...(await summarize(repo, base, files)), base_ref: baseRef };
};
