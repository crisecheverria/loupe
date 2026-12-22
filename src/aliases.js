import { existsSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const CONFIG_NAMES = ['tsconfig.json', 'jsconfig.json'];

// Reads options with `extends` followed, without listing the project's files.
const readConfig = (file) => {
  const host = { ...ts.sys, readDirectory: () => [], onUnRecoverableConfigFileDiagnostic: () => {} };
  return ts.getParsedCommandLineOfConfigFile(file, {}, host);
};

const referencedConfigs = (config) =>
  (config.projectReferences ?? []).map((reference) => ts.resolveProjectReferencePath(reference)).filter((file) => existsSync(file)).map(readConfig).filter(Boolean);

const toAliases = ({ options }) => {
  const base = options.baseUrl ?? options.pathsBasePath;
  const paths = Object.entries(options.paths ?? {}).map(([pattern, targets]) => ({ pattern, targets: targets.map((target) => path.resolve(base, target)) }));
  return options.baseUrl ? [...paths, { pattern: '*', targets: [path.join(options.baseUrl, '*')] }] : paths;
};

// Longest fixed part first, as TypeScript does; an exact name beats any pattern.
const specificity = ({ pattern }) => (pattern.includes('*') ? pattern.indexOf('*') : Infinity);

const loadAliases = (file) => {
  const config = readConfig(file);
  return config ? [config, ...referencedConfigs(config)].flatMap(toAliases).sort((a, b) => specificity(b) - specificity(a)) : [];
};

const expand = ({ pattern, targets }, specifier) => {
  const [start, end] = pattern.split('*');
  if (end === undefined) return pattern === specifier ? targets : [];
  const fits = specifier.length >= start.length + end.length && specifier.startsWith(start) && specifier.endsWith(end);
  return fits ? targets.map((target) => target.replace('*', () => specifier.slice(start.length, specifier.length - end.length))) : [];
};

// Repo paths an import such as '@/utils' may stand for, from the nearest tsconfig or jsconfig.
export const createAliasResolver = (repo) => {
  const byFolder = new Map();
  const aliasesFor = (folder) => {
    if (!byFolder.has(folder)) {
      const file = CONFIG_NAMES.map((name) => path.join(repo, folder, name)).find((name) => existsSync(name));
      const inherited = () => (folder === '.' ? [] : aliasesFor(path.posix.dirname(folder)));
      byFolder.set(folder, file ? loadAliases(file) : inherited());
    }
    return byFolder.get(folder);
  };
  return (from, specifier) =>
    aliasesFor(path.posix.dirname(from))
      .flatMap((alias) => expand(alias, specifier))
      .map((target) => path.relative(repo, target).split(path.sep).join('/'));
};
