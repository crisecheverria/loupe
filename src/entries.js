import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { matchesPattern } from './config.js';
import { git } from './git.js';

const CONFIG_LIKE = /(^|\/)(\.[^/]+|[^/]+\.config|[^/]+\.setup|codegen)\.[cm]?[jt]s$|(^|\/)(scripts|bin|public)\//;
const EXTENSION = /\.[cm]?[jt]sx?$/;
const QUOTED = /["']([^"'\s]+)["']/g;
const WORD = /[^\s"'`,;=()]+/g;

const suffixes = (name) => {
  const parts = name.split('/');
  return parts.map((_, i) => parts.slice(i).join('/'));
};

// Every ending of a file's path, with its extension, or without it when a folder is included.
const indexSuffixes = (files) => {
  const index = new Map();
  const add = (key, file) => index.set(key, [...(index.get(key) ?? []), file]);
  files.forEach((file) =>
    suffixes(file).forEach((suffix) => {
      add(suffix, file);
      if (suffix.includes('/')) add(suffix.replace(EXTENSION, ''), file);
    }),
  );
  return index;
};

const mentionsInText = (repo) => {
  const names = git(repo, ['ls-files', '-z', '--', 'package.json', '*/package.json', '*.html', '*.json', '*.yml', '*.yaml', 'Jenkinsfile', ':!*package-lock.json']).split('\0');
  return names
    .filter((name) => name && existsSync(path.join(repo, name)))
    .filter((name) => /package\.json$|\.html$|\.ya?ml$|Jenkinsfile$|(^|\/)\.?[\w.-]*(config|rc|manifest|project)[\w.-]*\.json$/.test(name))
    .flatMap((name) => {
      const text = readFileSync(path.join(repo, name), 'utf8');
      return [...(text.match(WORD) ?? []), ...[...text.matchAll(QUOTED)].map((m) => m[1])];
    });
};

// Files started by something other than an import: configs, scripts, entries named in the
// repo's settings, and files whose path appears as a string in the code.
export const findEntries = (repo, files, strings, patterns) => {
  const index = indexSuffixes(files);
  const mentioned = [...mentionsInText(repo), ...strings].flatMap((text) => index.get(text.replace(/^(\.{0,2}\/)+/, '')) ?? []);
  const entries = new Set(mentioned);
  files.filter((file) => CONFIG_LIKE.test(file) || patterns.some((pattern) => matchesPattern(file, pattern))).forEach((file) => entries.add(file));
  return entries;
};
