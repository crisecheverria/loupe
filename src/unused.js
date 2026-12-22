import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createAliasResolver } from './aliases.js';
import { isScript, isSupported } from './analyze.js';
import { isIgnored, loadConfig, matchesPattern } from './config.js';
import { countMentions, orphanRustFiles, readDefinitions } from './definitions.js';
import { findEntries } from './entries.js';
import { git, isTestFile, repoRoot } from './git.js';
import { createResolver, importsOf } from './imports.js';
import { readNames } from './module-names.js';
import { builtSources, readPackages } from './packages.js';
import { allFiles, linesAdded, linesInFolder, repoFiles, selectFiles } from './repo-files.js';
import { parseFile } from './tokens.js';

const TEST_SUPPORT = /(^|\/)(mocks?|fixtures)\/|mocks?\.[jt]sx?$|test[-_]?utils?/i;
const COMPILER_ADDED = ['@babel/runtime', 'tslib', 'core-js'];

const readModules = (repo, files, resolve) => {
  const errors = [];
  const modules = new Map();
  files.forEach((name) => {
    try {
      const ast = parseFile(path.join(repo, name));
      const at = (specifier) => resolve(name, specifier)?.file ?? null;
      const names = readNames(ast);
      const targets = importsOf(ast).map((found) => ({ ...found, to: at(found.specifier) }));
      const withTarget = (list) => list.map((item) => ({ ...item, to: at(item.specifier) })).filter((item) => item.to);
      modules.set(name, { ...names, targets: targets.filter((t) => t.to), imports: withTarget(names.imports), reExports: withTarget(names.reExports) });
    } catch (error) {
      errors.push({ name, error: error.message });
    }
  });
  return { modules, errors };
};

const reachableFrom = (starts, modules) => {
  const reached = new Set(starts);
  for (const name of reached) modules.get(name)?.targets.forEach(({ to }) => reached.add(to));
  return reached;
};

// import('x') and require('x') hand over the whole module.
const wholeModule = (module) => module.targets.filter((t) => t.call).map((t) => ({ to: t.to, name: '*' }));

const passedOn = (module, name) =>
  module.reExports
    .filter((r) => name === '*' || r.name === name || r.name === null)
    .map((r) => ({ to: r.to, name: r.name === null ? name : r.original }));

// Follows every imported name through `export ... from` to the file that defines it.
const usedNames = (modules, published) => {
  const used = new Set();
  const queue = [...published.map((to) => ({ to, name: '*' })), ...[...modules.values()].flatMap((module) => [...module.imports, ...wholeModule(module)])];
  for (const { to, name } of queue) {
    const key = `${to}\0${name}`;
    if (used.has(key)) continue;
    used.add(key);
    queue.push(...passedOn(modules.get(to) ?? { reExports: [] }, name));
  }
  return (file, name) => used.has(`${file}\0${name}`) || used.has(`${file}\0*`);
};

const finding = (rule, name, line, details) => ({ rule, name, line, details });

const unusedFiles = (files, live, tested) =>
  files
    .filter((name) => !live.has(name) && !(tested.has(name) && TEST_SUPPORT.test(name)))
    .map((name) => (tested.has(name) ? finding('Only used by tests', name, 1, 'no other code reaches this file') : finding('Unused file', name, 1, 'nothing imports this file')));

const unusedExports = (files, modules, isUsed) =>
  files.flatMap((name) =>
    modules
      .get(name)
      .exports.filter((e) => !e.usedInFile && !isUsed(name, e.name))
      .map((e) => finding('Unused export', name, e.line, `${e.name === 'default' ? 'the default export' : e.name} is not used anywhere`)),
  );

const QUOTED_NAME = `['"\`~](@[a-zA-Z0-9._-]+/)?[a-zA-Z0-9._-]+`;

const mentionedPackages = (repo, dir) => {
  try {
    const found = git(repo, ['grep', '--untracked', '--no-line-number', '--no-column', '--no-color', '-hoIE', QUOTED_NAME, '--', dir, ':!*package.json', ':!*package-lock.json']);
    return new Set(found.split('\n').map((text) => text.slice(1)));
  } catch {
    return new Set();
  }
};

const readJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});

const installed = (repo, dir, name) => [dir, '.'].map((base) => readJson(path.join(repo, base, 'node_modules', name, 'package.json'))).find((json) => json.name) ?? {};

const lineOf = (repo, file, name) => readFileSync(path.join(repo, file), 'utf8').split('\n').findIndex((line) => line.includes(`"${name}":`)) + 1;

// A dependency also counts as used when a script runs it or another dependency needs it as a peer.
const unusedDependencies = (repo, packages) =>
  packages.flatMap(({ dir, json }) => {
    const names = Object.keys(json.dependencies ?? {}).filter((name) => !name.startsWith('@types/') && !COMPILER_ADDED.includes(name));
    if (names.length === 0) return [];
    const mentioned = mentionedPackages(repo, dir);
    const file = path.posix.join(dir, 'package.json');
    const peers = new Set([...names, ...Object.keys(json.devDependencies ?? {})].flatMap((name) => Object.keys(installed(repo, dir, name).peerDependencies ?? {})));
    const scripts = Object.values(json.scripts ?? {}).join(' ');
    return names
      .filter((name) => !mentioned.has(name) && !peers.has(name) && !scripts.includes(name))
      .map((name) => finding('Unused dependency', file, lineOf(repo, file, name), `${name} is not mentioned in ${dir === '.' ? 'the repo' : dir}`));
  });

const mainFile = (pkg, resolve) => resolve('', pkg.name)?.file;

// Where code outside the repo enters a package: a published one's main file, and the sources of its built files.
const packageEntries = (packages, resolve) =>
  packages.flatMap((pkg) => [pkg.isPublic && mainFile(pkg, resolve), ...builtSources(pkg).map((source) => resolve('', source)?.file)]).filter(Boolean);

const checkScripts = (repo, config, allNames) => {
  const files = allNames.filter(isScript);
  const { packages, errors: packageErrors } = readPackages(repo, config);
  const resolve = createResolver(files, packages, createAliasResolver(repo));
  const { modules, errors } = readModules(repo, files, resolve);
  const strings = [...modules].filter(([name]) => !isTestFile(name)).flatMap(([, module]) => {
    const imported = new Set(module.targets.map((t) => t.specifier));
    return module.strings.filter((text) => !imported.has(text));
  });
  const entries = new Set([...findEntries(repo, files.filter((name) => !isTestFile(name)), strings, config.unused.entries), ...packageEntries(packages, resolve)]);
  modules.forEach((module, name) => module.hasGraphql && !isTestFile(name) && entries.add(name));
  // Everything that uses a private package is in the repo, so passing a name on isn't a use there.
  const internal = new Set(packages.filter((pkg) => !pkg.isPublic).map((pkg) => mainFile(pkg, resolve)));
  const published = [...entries].filter((name) => !internal.has(name));
  const live = reachableFrom(entries, modules);
  const tested = reachableFrom(files.filter(isTestFile), modules);
  const reported = repoFiles(repo, config, files).filter((name) => modules.has(name));
  const exportsToCheck = reported.filter((name) => live.has(name) && !entries.has(name));
  const findings = [...unusedFiles(reported, live, tested), ...unusedExports(exportsToCheck, modules, usedNames(modules, published)), ...unusedDependencies(repo, packages.filter((pkg) => !isIgnored(pkg.file, config)))];
  return { findings, errors: [...packageErrors, ...errors], entries: entries.size };
};

const isEntry = (name, config) => config.unused.entries.some((pattern) => matchesPattern(name, pattern));

// Names in the other languages count as used when they appear anywhere else in the repo.
const checkOthers = async (repo, config, { names, allNames }) => {
  const errors = [];
  const definitions = [];
  for (const name of names.filter((file) => !isEntry(file, config))) {
    try {
      definitions.push(...(await readDefinitions(repo, name)));
    } catch (error) {
      errors.push({ name, error: error.message });
    }
  }
  const mentions = countMentions(repo, allNames, new Set(definitions.map((d) => d.name)));
  const orphans = new Set(names.some((name) => name.endsWith('.rs')) ? orphanRustFiles(repo, allNames, allNames) : []);
  const findings = [
    ...names.filter((name) => orphans.has(name) && !isEntry(name, config)).map((name) => finding('Unused file', name, 1, 'no `mod` declares this file, so it is never compiled')),
    ...definitions.filter((d) => mentions.get(d.name) <= 1).map((d) => finding('Unused definition', d.file, d.line, `${d.name} is not mentioned anywhere else`)),
  ];
  return { findings, errors };
};

const NOTHING = { findings: [], errors: [], entries: 0 };

const check = async (repo, linesToCheck) => {
  const config = loadConfig(repo);
  const allNames = allFiles(repo);
  const { targets } = selectFiles(repo, config, linesToCheck);
  const checksScripts = allNames.some((name) => (isScript(name) || name.endsWith('package.json')) && linesToCheck(name));
  const scripts = checksScripts ? checkScripts(repo, config, allNames) : NOTHING;
  const others = await checkOthers(repo, config, { names: [...targets.keys()].filter((name) => !isScript(name)), allNames });
  const findings = [...scripts.findings, ...others.findings].filter((f) => linesToCheck(f.name)?.has(f.line));
  return { repo, metadata: { 'file-count': allNames.filter(isSupported).length, 'entry-count': scripts.entries, total: findings.length }, findings, errors: [...scripts.errors, ...others.errors] };
};

export const findUnused = (directory) => check(repoRoot(directory), linesInFolder(directory));

// Only unused files, exports and dependencies on lines added since the base.
export const findAddedUnused = (directory, { base } = {}) => {
  const repo = repoRoot(directory);
  return check(repo, linesAdded(repo, base));
};
