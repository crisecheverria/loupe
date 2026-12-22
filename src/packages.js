import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { git } from './git.js';

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

const readPackage = (repo, file) => {
  const json = JSON.parse(readFileSync(path.join(repo, file), 'utf8'));
  const declared = new Set(DEPENDENCY_FIELDS.flatMap((field) => Object.keys(json[field] ?? {})));
  return { name: json.name, dir: path.posix.dirname(file), declared, json };
};

export const readPackages = (repo) =>
  git(repo, ['ls-files', '-z', '--', 'package.json', '*/package.json'])
    .split('\0')
    .filter((file) => file && existsSync(path.join(repo, file)))
    .map((file) => readPackage(repo, file))
    .filter((pkg) => pkg.name);
