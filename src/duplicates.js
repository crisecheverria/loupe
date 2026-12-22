import { existsSync } from 'node:fs';
import path from 'node:path';
import { isIgnored, loadConfig } from './config.js';
import { MIN_CLONE_TOKENS, windowHashes } from './duplication.js';
import { addedLines, git, isAnalyzable, isTestFile, mergeBase, repoRoot, untrackedFiles } from './git.js';
import { createInterner, readTokens } from './tokens.js';

export const DEFAULT_LIMIT = 20;

const loadFiles = (repo, names) => {
  const interner = createInterner();
  const files = [];
  const errors = [];
  for (const name of names) {
    try {
      const tokens = readTokens(path.join(repo, name), interner);
      files.push({ name, tokens, hashes: windowHashes(tokens.map((t) => t.id)), covered: new Uint8Array(tokens.length) });
    } catch (error) {
      errors.push({ name, error: error.message });
    }
  }
  return { files, errors };
};

// Where each hash that occurs more than once is found.
const indexRepeats = (files) => {
  const sorted = new Float64Array(files.reduce((sum, file) => sum + file.hashes.length, 0));
  files.reduce((offset, file) => {
    sorted.set(file.hashes, offset);
    return offset + file.hashes.length;
  }, 0);
  sorted.sort();
  const places = new Map();
  sorted.forEach((hash, i) => hash === sorted[i - 1] && places.set(hash, []));
  files.forEach((file) => file.hashes.forEach((hash, start) => places.get(hash)?.push({ file, start })));
  return places;
};

const sameToken = (a, i, b, j) => a.tokens[i] !== undefined && a.tokens[i].id === b.tokens[j]?.id;

const matchLength = (file, start, end, place) => {
  let length = 0;
  while (start + length < end && sameToken(file, start + length, place.file, place.start + length)) length += 1;
  return length;
};

// Every match with another file, each reported once from its first token.
const matchesInRange = (file, [from, to], places) => {
  const matches = [];
  for (let start = from; start + MIN_CLONE_TOKENS <= to; start += 1) {
    const others = (places.get(file.hashes[start]) ?? []).filter((place) => place.file !== file);
    const fresh = others.filter((place) => start === from || !sameToken(file, start - 1, place.file, place.start - 1));
    matches.push(...fresh.map((place) => ({ file, start, length: matchLength(file, start, to, place), copy: place })));
  }
  return matches.filter((match) => match.length >= MIN_CLONE_TOKENS);
};

const span = (file, start, length) => ({ name: file.name, line: file.tokens[start].line, endLine: file.tokens[start + length - 1].endLine });

const uncovered = ({ file, start, length }) => file.covered.subarray(start, start + length).filter((mark) => mark === 0).length;

const cover = (file, start, length) => file.covered.fill(1, start, start + length);

const byLength = (a, b) => b.length - a.length;

// The longest match in each other file that shares enough of the block.
const copiesOf = (block, matches) => {
  const shared = ({ start, length }) => Math.min(start + length, block.start + block.length) - Math.max(start, block.start);
  const best = new Map();
  matches
    .filter((match) => shared(match) >= MIN_CLONE_TOKENS)
    .forEach((match) => best.has(match.copy.file) || best.set(match.copy.file, match));
  return [...best.values()];
};

// Longest blocks first. What a block and its copies span is covered, so the same
// code isn't reported again from the other file or as a smaller piece.
const selectBlocks = (matches) => {
  const sorted = [...matches].sort(byLength);
  const byFile = Map.groupBy(sorted, (match) => match.file);
  return sorted.flatMap((block) => {
    if (uncovered(block) < MIN_CLONE_TOKENS) return [];
    const copies = copiesOf(block, byFile.get(block.file));
    cover(block.file, block.start, block.length);
    copies.forEach(({ copy, length }) => cover(copy.file, copy.start, length));
    return [{ tokens: block.length, ...span(block.file, block.start, block.length), copies: copies.map(({ copy, length }) => span(copy.file, copy.start, length)) }];
  });
};

// Runs of consecutive tokens that sit on the given lines.
const tokenRanges = (tokens, lines) => {
  const inside = tokens.map((t) => lines.has(t.line));
  const starts = inside.flatMap((yes, i) => (yes && !inside[i - 1] ? [i] : []));
  const ends = inside.flatMap((yes, i) => (yes && !inside[i + 1] ? [i + 1] : []));
  return starts.map((start, k) => [start, ends[k]]);
};

const repoFiles = (repo) => {
  const config = loadConfig(repo);
  const names = git(repo, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0');
  return [...new Set(names)].filter(
    (name) => name && isAnalyzable(name) && !isTestFile(name) && !isIgnored(name, config) && existsSync(path.join(repo, name)),
  );
};

const report = (repo, limit, linesToCheck) => {
  if (!Number.isInteger(limit) || limit < 1) throw new Error('limit must be a whole number of 1 or more');
  const names = repoFiles(repo);
  const targets = new Map(names.map((name) => [name, linesToCheck(name)]).filter(([, lines]) => lines !== null));
  if (targets.size === 0) return { repo, metadata: { 'checked-file-count': 0, 'compared-file-count': names.length, total: 0 }, duplicates: [], errors: [] };
  const { files, errors } = loadFiles(repo, names);
  const places = indexRepeats(files);
  const matches = files
    .filter((file) => targets.has(file.name))
    .flatMap((file) => tokenRanges(file.tokens, targets.get(file.name)).flatMap((range) => matchesInRange(file, range, places)));
  const duplicates = selectBlocks(matches);
  const metadata = { 'checked-file-count': targets.size, 'compared-file-count': files.length, total: duplicates.length };
  return { repo, metadata, duplicates: duplicates.slice(0, limit), errors };
};

const ALL_LINES = { has: () => true };

// Every block in the folder that also exists in another file of the repo.
export const findDuplicates = (directory, { limit = DEFAULT_LIMIT } = {}) => {
  const prefix = git(directory, ['rev-parse', '--show-prefix']).replace(/\n$/, '');
  return report(repoRoot(directory), limit, (name) => (name.startsWith(prefix) ? ALL_LINES : null));
};

// Only code added since the base (default: uncommitted changes) that also exists in another file.
export const findAddedDuplicates = (directory, { base, limit = DEFAULT_LIMIT } = {}) => {
  const repo = repoRoot(directory);
  const added = addedLines(repo, base ? mergeBase(repo, base) : 'HEAD');
  const untracked = new Set(untrackedFiles(repo));
  return report(repo, limit, (name) => (untracked.has(name) ? ALL_LINES : added.get(name) ?? null));
};
