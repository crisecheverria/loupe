import path from 'node:path';
import { createAliasResolver } from './aliases.js';
import { isScript } from './analyze.js';
import { loadConfig, matchesPattern } from './config.js';
import { repoRoot } from './git.js';
import { cycleGroups, shortestPath } from './graph.js';
import { createResolver, readImports } from './imports.js';
import { readPackages } from './packages.js';
import { createImportReader } from './tree-imports.js';
import { linesAdded, linesInFolder, selectFiles } from './repo-files.js';

const createScriptReader = (repo, files, packages) => {
  const resolve = createResolver(files, packages, createAliasResolver(repo));
  return (from) =>
    readImports(path.join(repo, from)).flatMap((found) => {
      const target = resolve(from, found.specifier);
      return target ? [{ from, to: target.file, via: target.via, ...found }] : [];
    });
};

// An import of a whole package or folder is judged by the folder.
const targetName = (edge) => edge.to ?? `${edge.dir ?? edge.via.dir}/`;

// `from a import x, y` names one module twice.
const oncePerStatement = (edges) => [...new Map(edges.map((edge) => [[edge.from, edge.line, edge.kind, targetName(edge)].join('\0'), edge])).values()];

const readAllImports = async (repo, files, packages) => {
  const readScript = createScriptReader(repo, files.filter(isScript), packages);
  const readOther = createImportReader(repo, files);
  const errors = [];
  const edges = [];
  for (const from of files) {
    try {
      edges.push(...(isScript(from) ? readScript(from) : await readOther(from)));
    } catch (error) {
      errors.push({ name: from, error: error.message });
    }
  }
  return { edges: oncePerStatement(edges), errors };
};

const packageOf = (packages) => {
  const longestFirst = [...packages].sort((a, b) => b.dir.length - a.dir.length);
  return (file) => longestFirst.find((pkg) => pkg.dir === '.' || file.startsWith(`${pkg.dir}/`));
};

const finding = (rule, edge, details) => ({ rule, name: edge.from, line: edge.line, details });

const forbiddenImports = (edges, rules) =>
  edges.flatMap((edge) =>
    rules
      .filter((rule) => matchesPattern(edge.from, rule.from) && matchesPattern(targetName(edge), rule.to))
      .map((rule) => finding('Forbidden import', edge, `'${edge.specifier}' ${rule.message ?? `(${rule.from} must not import ${rule.to})`}`)),
  );

const isDeclared = (owner, pkg) => owner === pkg || owner.declared.has(pkg.name);

const undeclaredPackages = (edges, ownerOf) =>
  edges.filter((edge) => edge.via).flatMap((edge) => {
    const owner = ownerOf(edge.from);
    if (!owner || isDeclared(owner, edge.via)) return [];
    return [finding('Undeclared dependency', edge, `${edge.via.name} is not in ${path.posix.join(owner.dir, 'package.json')}`)];
  });

const toGraph = (edges) => {
  const graph = new Map();
  edges.forEach(({ from, to }) => graph.set(from, [...(graph.get(from) ?? []), to]));
  return graph;
};

const describeCycle = (files, size) => ({ cycle: files, details: `${files.join(' -> ')}${size > files.length - 1 ? ` (${size} files import each other in this group)` : ''}` });

const shortestCycle = (graph, edge) => [edge.from, ...shortestPath(graph, edge.to, edge.from)];

// One finding per group in a folder check; one per added import when checking a change.
const circularImports = (edges, isChecked, onlyAdded) => {
  const loadEdges = edges.filter((edge) => edge.kind === 'static' && edge.to);
  const graph = toGraph(loadEdges);
  return cycleGroups(graph).flatMap((group) => {
    const members = new Set(group);
    const inGroup = loadEdges.filter((edge) => members.has(edge.from) && members.has(edge.to) && isChecked(edge));
    const cycles = inGroup.map((edge) => ({ edge, files: shortestCycle(graph, edge) })).sort((a, b) => a.files.length - b.files.length);
    return (onlyAdded ? cycles : cycles.slice(0, 1)).map(({ edge, files }) => ({ ...finding('Circular import', edge), ...describeCycle(files, group.length) }));
  });
};

const isOnLines = (edge, lines) => {
  if (!lines) return false;
  for (let line = edge.line; line <= edge.endLine; line += 1) if (lines.has(line)) return true;
  return false;
};

const check = async (repo, linesToCheck, onlyAdded) => {
  const config = loadConfig(repo);
  const { names: files } = selectFiles(repo, config, linesToCheck);
  const { packages, errors: packageErrors } = readPackages(repo, config);
  const { edges, errors } = await readAllImports(repo, files, packages);
  const isChecked = (edge) => isOnLines(edge, linesToCheck(edge.from));
  const checked = edges.filter(isChecked);
  const findings = [
    ...forbiddenImports(checked, config.architecture.forbidden),
    ...undeclaredPackages(checked, packageOf(packages)),
    ...circularImports(edges, isChecked, onlyAdded),
  ];
  return { repo, metadata: { 'file-count': files.length, 'checked-import-count': checked.length, total: findings.length }, findings, errors: [...packageErrors, ...errors] };
};

export const checkArchitecture = (directory) => check(repoRoot(directory), linesInFolder(directory), false);

// Only problems on import lines added since the base (default: uncommitted changes).
export const checkAddedArchitecture = (directory, { base } = {}) => {
  const repo = repoRoot(directory);
  return check(repo, linesAdded(repo, base), true);
};
