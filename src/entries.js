import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { matchesPattern } from './config.js';
import { git } from './git.js';
import { languageOf } from './languages.js';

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

const SETTINGS = /package\.json$|\.html$|\.ya?ml$|Jenkinsfile$|(^|\/)\.?[\w.-]*(config|rc|manifest|project)[\w.-]*\.json$/;

const quoted = (text) => [...text.matchAll(QUOTED)].map((m) => m[1]);

// Settings can name a file in plain words, as in "node src/main.js". Code in another
// language names it in a string, such as Rust's include_str!("js/click.js").
const mentionsInText = (repo) => {
  const names = git(repo, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ':!*package-lock.json']).split('\0');
  const read = (name) => readFileSync(path.join(repo, name), 'utf8');
  const existing = [...new Set(names)].filter((name) => name && existsSync(path.join(repo, name)));
  return [
    ...existing.filter((name) => SETTINGS.test(name)).map(read).flatMap((text) => [...(text.match(WORD) ?? []), ...quoted(text)]),
    ...existing.filter((name) => languageOf(name)).map(read).flatMap(quoted),
  ];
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
