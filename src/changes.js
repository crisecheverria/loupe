import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { isSupported } from './analyze.js';
import { reviewSource } from './review.js';

const NEW_FILE_MIN_SCORE = 9;

const git = (repo, args) =>
  execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });

const tryGit = (repo, args) => {
  try {
    return git(repo, args);
  } catch {
    return null;
  }
};

const lines = (output) => (output ?? '').split('\n').filter(Boolean);

const untrackedFiles = (repo) => lines(git(repo, ['ls-files', '--others', '--exclude-standard']));

const changedSince = (repo, ref) => lines(git(repo, ['diff', '--name-only', '--diff-filter=d', ref]));

const GENERATED = /(^|\/)(node_modules|__generated__|generated|dist|build)\/|\.generated\.|\.min\.js$/;

const uniqueSupported = (files) => [...new Set(files)].filter((file) => isSupported(file) && !GENERATED.test(file));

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

const verdictOf = (oldScore, newScore) => {
  if (oldScore === null) return newScore >= NEW_FILE_MIN_SCORE ? 'new' : 'new-unhealthy';
  if (newScore < oldScore - 0.005) return 'degraded';
  if (newScore > oldScore + 0.005) return 'improved';
  return 'stable';
};

const compareFile = async (repo, ref, file) => {
  const absolute = path.join(repo, file);
  const oldText = tryGit(repo, ['show', `${ref}:${file}`]);
  const after = await reviewSource(await readFile(absolute, 'utf8'), absolute);
  if (after.error) return { name: file, verdict: 'unknown', error: after.error };
  const before = oldText === null ? null : await reviewSource(oldText, absolute);
  const oldScore = before && !before.error ? before.score : null;
  return {
    name: file,
    verdict: verdictOf(oldScore, after.score),
    'old-score': oldScore,
    'new-score': after.score,
    findings: compareFindings(before?.review ?? [], after.review),
  };
};

const summarize = async (repo, ref, files) => {
  const results = await Promise.all(files.map((file) => compareFile(repo, ref, file)));
  const failing = results.filter((r) => r.verdict === 'degraded' || r.verdict === 'new-unhealthy');
  return {
    quality_gates: failing.length === 0 ? 'passed' : 'failed',
    metadata: { base: ref, 'checked-file-count': files.length, failing: failing.map((r) => r.name) },
    results,
  };
};

const repoRoot = (repo) => git(repo, ['rev-parse', '--show-toplevel']).trim();

export const checkUncommitted = async (repoPath) => {
  const repo = repoRoot(repoPath);
  const files = uniqueSupported([...changedSince(repo, 'HEAD'), ...untrackedFiles(repo)]);
  return summarize(repo, 'HEAD', files);
};

export const checkBranch = async (repoPath, baseRef = 'main') => {
  const repo = repoRoot(repoPath);
  const base = git(repo, ['merge-base', baseRef, 'HEAD']).trim();
  const files = uniqueSupported([...changedSince(repo, base), ...untrackedFiles(repo)]);
  return { ...(await summarize(repo, base, files)), base_ref: baseRef };
};
