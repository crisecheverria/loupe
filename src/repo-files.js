import { existsSync } from 'node:fs';
import path from 'node:path';
import { isSupported } from './analyze.js';
import { isIgnored } from './config.js';
import { familyOf } from './languages.js';
import { addedLines, git, isAnalyzable, isTestFile, mergeBase, untrackedFiles } from './git.js';

const ALL_LINES = { has: () => true };

const MAX_FILES = 20000;

export const allFiles = (repo) => {
  const names = git(repo, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0');
  return [...new Set(names)].filter((name) => name && existsSync(path.join(repo, name)));
};

// The files whole-repo checks report on: no tests, generated or ignored files.
export const repoFiles = (repo, config, names = allFiles(repo)) =>
  names.filter((name) => isSupported(name) && isAnalyzable(name) && !isTestFile(name) && !isIgnored(name, config));

// The files to check, each with its lines, and all files of the same languages to compare them with.
export const selectFiles = (repo, config, linesToCheck) => {
  const files = repoFiles(repo, config);
  const targets = new Map(files.map((name) => [name, linesToCheck(name)]).filter(([, lines]) => lines !== null));
  const families = new Set([...targets.keys()].map(familyOf));
  const names = files.filter((name) => families.has(familyOf(name)));
  if (names.length > MAX_FILES) throw new Error(`this check would read ${names.length} files, more than the ${MAX_FILES} it can handle; narrow it with "ignore" in .codehealth.json`);
  return { names, targets };
};

// Both return a function from file name to the lines to check, or null to skip the file.
export const linesInFolder = (directory) => {
  const prefix = git(directory, ['rev-parse', '--show-prefix']).replace(/\n$/, '');
  return (name) => (name.startsWith(prefix) ? ALL_LINES : null);
};

export const linesAdded = (repo, base) => {
  const added = addedLines(repo, base ? mergeBase(repo, base) : 'HEAD');
  const untracked = new Set(untrackedFiles(repo));
  return (name) => (untracked.has(name) ? ALL_LINES : added.get(name) ?? null);
};
