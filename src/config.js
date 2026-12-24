import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { THRESHOLDS } from './smells.js';

export const CONFIG_FILE = '.loupe.json';
// The name before this tool was called loupe, still read where there is no new one.
const OLD_CONFIG_FILE = '.codehealth.json';

const limit = z.number().int().min(1).optional();

const configSchema = z.strictObject({
  limits: z.strictObject(Object.fromEntries(Object.keys(THRESHOLDS).map((name) => [name, limit]))).default({}),
  ignore: z.array(z.string().min(1)).default([]),
  architecture: z
    .strictObject({ forbidden: z.array(z.strictObject({ from: z.string().min(1), to: z.string().min(1), message: z.string().optional() })).default([]) })
    .prefault({}),
  unused: z.strictObject({ entries: z.array(z.string().min(1)).default([]) }).prefault({}),
  hotspots: z.strictObject({ excludeTests: z.boolean().default(false) }).prefault({}),
});

const describeIssue = (issue) => `${issue.path.join('.') || 'top level'}: ${issue.message}`;

const parseConfig = (text, file) => {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${error.message}`);
  }
  const { success, data, error } = configSchema.safeParse(raw);
  if (!success) throw new Error(`${file} is invalid. ${error.issues.map(describeIssue).join('; ')}`);
  return data;
};

// In a linked worktree `.git` is a file pointing to <main>/.git/worktrees/<name>, whose
// `commondir` leads back to <main>/.git. Submodules have the file but no `commondir`.
const mainCheckout = (root) => {
  const dotGit = path.join(root, '.git');
  if (!statSync(dotGit, { throwIfNoEntry: false })?.isFile()) return null;
  const gitDir = path.resolve(root, readFileSync(dotGit, 'utf8').replace(/^gitdir:/, '').trim());
  const pointer = path.join(gitDir, 'commondir');
  return existsSync(pointer) ? path.dirname(path.resolve(gitDir, readFileSync(pointer, 'utf8').trim())) : null;
};

// The checkout's own file wins; a worktree without one uses the main checkout's.
const findConfigFile = (root) =>
  [root, root && mainCheckout(root)]
    .filter(Boolean)
    .flatMap((directory) => [CONFIG_FILE, OLD_CONFIG_FILE].map((name) => path.join(directory, name)))
    .find((file) => existsSync(file));

// Read on every call: the MCP server is long-lived and must notice edits.
export const loadConfig = (root) => {
  const file = findConfigFile(root);
  const config = file ? parseConfig(readFileSync(file, 'utf8'), file) : configSchema.parse({});
  return { ...config, limits: { ...THRESHOLDS, ...config.limits } };
};

const findRoot = (directory) => {
  if (existsSync(path.join(directory, '.git'))) return directory;
  const parent = path.dirname(directory);
  return parent === directory ? null : findRoot(parent);
};

// Relative to the repository, so that a folder above it can't make a file look like a test.
export const pathInRepo = (filePath) => {
  const root = findRoot(path.dirname(path.resolve(filePath)));
  return root ? path.relative(root, path.resolve(filePath)) : filePath;
};

export const configForFile = (filePath) => loadConfig(findRoot(path.dirname(path.resolve(filePath))));

// A pattern is a glob from the repo root; naming a folder covers everything in it.
export const matchesPattern = (file, pattern) => {
  const glob = pattern.replace(/^\.?\//, '').replace(/\/$/, '');
  const parts = file.split('/');
  // Compared as plain text too, for names such as app/[id].
  return parts.map((_, i) => parts.slice(0, i + 1).join('/')).some((name) => name === glob || path.matchesGlob(name, glob));
};

export const isIgnored = (file, config) => config.ignore.some((pattern) => matchesPattern(file, pattern));
