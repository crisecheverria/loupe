import { existsSync } from 'node:fs';
import path from 'node:path';
import { isScript } from './analyze.js';
import { isIgnored } from './config.js';
import { addedLines, git, isAnalyzable, isTestFile, mergeBase, untrackedFiles } from './git.js';

const ALL_LINES = { has: () => true };

// Every JS/TS file of the repo, tests and generated code included.
export const sourceFiles = (repo) => {
  const names = git(repo, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0');
  return [...new Set(names)].filter((name) => name && isScript(name) && existsSync(path.join(repo, name)));
};

// The files whole-repo checks report on: no tests, generated or ignored files.
export const repoFiles = (repo, config) => sourceFiles(repo).filter((name) => isAnalyzable(name) && !isTestFile(name) && !isIgnored(name, config));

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
