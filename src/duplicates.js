import path from 'node:path';
import { loadConfig } from './config.js';
import { MIN_CLONE_TOKENS, windowHashes } from './duplication.js';
import { repoRoot } from './git.js';
import { linesAdded, linesInFolder, selectFiles } from './repo-files.js';
import { createInterner, readTokens } from './tokens.js';

export const DEFAULT_LIMIT = 20;

const LONGEST_PATTERN = 30;

// Windows that only repeat a short pattern, such as a list of zeros, aren't copied code,
// and matching each with every other one would take forever. NaN never equals anything.
const distinctHashes = (ids) => {
  const hashes = windowHashes(ids);
  for (let period = 1; period <= LONGEST_PATTERN; period += 1) {
    let run = 0;
    for (let i = ids.length - period - 1; i >= 0; i -= 1) {
      run = ids[i] === ids[i + period] ? run + 1 : 0;
      if (run >= MIN_CLONE_TOKENS - period && i < hashes.length) hashes[i] = NaN;
    }
  }
  return hashes;
};

const loadFiles = async (repo, names) => {
  const interner = createInterner();
  const files = [];
  const errors = [];
  for (const name of names) {
    try {
      const tokens = await readTokens(path.join(repo, name), interner);
      files.push({ name, tokens, hashes: distinctHashes(tokens.map((t) => t.id)), covered: new Uint8Array(tokens.length) });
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
    const fresh = others.filter((place) => start === from || Number.isNaN(file.hashes[start - 1]) || !sameToken(file, start - 1, place.file, place.start - 1));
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

const report = async (repo, limit, linesToCheck) => {
  if (!Number.isInteger(limit) || limit < 1) throw new Error('limit must be a whole number of 1 or more');
  const { names, targets } = selectFiles(repo, loadConfig(repo), linesToCheck);
  if (targets.size === 0) return { repo, metadata: { 'checked-file-count': 0, 'compared-file-count': names.length, total: 0 }, duplicates: [], errors: [] };
  const { files, errors } = await loadFiles(repo, names);
  const places = indexRepeats(files);
  const matches = files
    .filter((file) => targets.has(file.name))
    .flatMap((file) => tokenRanges(file.tokens, targets.get(file.name)).flatMap((range) => matchesInRange(file, range, places)));
  const duplicates = selectBlocks(matches);
  const metadata = { 'checked-file-count': targets.size, 'compared-file-count': files.length, total: duplicates.length };
  return { repo, metadata, duplicates: duplicates.slice(0, limit), errors };
};

// Every block in the folder that also exists in another file of the repo.
export const findDuplicates = (directory, { limit = DEFAULT_LIMIT } = {}) => report(repoRoot(directory), limit, linesInFolder(directory));

// Only code added since the base (default: uncommitted changes) that also exists in another file.
export const findAddedDuplicates = (directory, { base, limit = DEFAULT_LIMIT } = {}) => {
  const repo = repoRoot(directory);
  return report(repo, limit, linesAdded(repo, base));
};
