import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isIgnored } from './config.js';
import { filesNamed } from './git.js';

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

const readPackage = (repo, file) => {
  const json = JSON.parse(readFileSync(path.join(repo, file), 'utf8'));
  const declared = new Set(DEPENDENCY_FIELDS.flatMap((field) => Object.keys(json[field] ?? {})));
  return { name: json.name, dir: path.posix.dirname(file), file, declared, json, isPublic: json.private !== true };
};

const strings = (value) => (typeof value === 'object' && value ? Object.values(value).flatMap(strings) : [value].filter((v) => typeof v === 'string'));

const BUILT = /^(?:\.\/)?(?:dist|build|lib|out)\/(?:(?:esm|cjs|es|src)\/)?(.+?)(?:\.d)?\.[cm]?js$|^(?:\.\/)?(?:dist|build|lib|out)\/(?:(?:esm|cjs|es|src)\/)?(.+)\.d\.[cm]?ts$/;

// Sources behind the built files a package.json names: dist/cli.js comes from src/cli or cli.
export const builtSources = ({ dir, json }) =>
  [json.main, json.module, json.types, json.bin, json.exports]
    .flatMap(strings)
    .map((target) => BUILT.exec(target))
    .filter(Boolean)
    .flatMap((match) => ['src', ''].map((folder) => `./${path.posix.join(dir, folder, match[1] ?? match[2])}`));

// A package.json that can't be read is reported and left out, unless it is ignored.
export const readPackages = (repo, config) => {
  const packages = [];
  const errors = [];
  for (const file of filesNamed(repo, 'package.json')) {
    try {
      packages.push(readPackage(repo, file));
    } catch (error) {
      if (!isIgnored(file, config)) errors.push({ name: file, error: error.message });
    }
  }
  return { packages: packages.filter((pkg) => pkg.name), errors };
};
