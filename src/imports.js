import path from 'node:path';
import { parseFile } from './tokens.js';

const EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];
const COMPILED = /\.([cm]?)jsx?$/;

const isTypeOnly = (node) => {
  if (node.importKind === 'type' || node.exportKind === 'type') return true;
  const specifiers = node.specifiers ?? [];
  return specifiers.length > 0 && specifiers.every((s) => s.importKind === 'type' || s.exportKind === 'type');
};

const staticImports = (ast) =>
  ast.body
    .filter((node) => node.source)
    .map((node) => ({ specifier: node.source.value, line: node.loc.start.line, endLine: node.loc.end.line, kind: isTypeOnly(node) ? 'type' : 'static' }));

const CALLS = new Map([['import', 'dynamic'], ['require', 'static']]);

const callKind = (tokens, i) => (tokens[i - 1]?.value === '.' ? undefined : CALLS.get(tokens[i].value));

// import('x') and require('x'), read from the tokens so the whole tree needn't be walked.
const callImports = ({ tokens }) =>
  tokens.flatMap((token, i) => {
    const kind = callKind(tokens, i);
    if (!kind || tokens[i + 1]?.value !== '(') return [];
    const argument = tokens[i + 2];
    if (argument.type !== 'String') return [];
    return [{ specifier: argument.value.slice(1, -1), line: token.loc.start.line, endLine: argument.loc.end.line, kind, call: true }];
  });

export const importsOf = (ast) => [...staticImports(ast), ...callImports(ast)];

export const readImports = (absolutePath) => importsOf(parseFile(absolutePath));

const candidates = (base) => [
  base,
  ...EXTENSIONS.map((ext) => base + ext),
  ...(COMPILED.test(base) ? ['ts', 'tsx'].map((ext) => base.replace(COMPILED, `.$1${ext}`)) : []),
  ...EXTENSIONS.map((ext) => path.posix.join(base, `index${ext}`)),
];

const packageBases = (pkg, subpath) => (subpath ? [subpath, `src/${subpath}`] : ['src', '']).map((part) => path.posix.join(pkg.dir, part));

const splitSpecifier = (specifier) => {
  const parts = specifier.split('/');
  const size = specifier.startsWith('@') ? 2 : 1;
  return { name: parts.slice(0, size).join('/'), subpath: parts.slice(size).join('/') };
};

// Finds the repo file and workspace package an import points to; null for npm packages
// and for files that aren't checked, such as styles, images and generated code.
export const createResolver = (files, packages, aliasTargets = () => []) => {
  const known = new Set(files);
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  const firstKnown = (bases) => bases.flatMap(candidates).find((name) => known.has(name)) ?? null;
  return (from, specifier) => {
    if (specifier.startsWith('.')) {
      const file = firstKnown([path.posix.join(path.posix.dirname(from), specifier)]);
      return file && { file, via: null };
    }
    const { name, subpath } = splitSpecifier(specifier);
    const via = byName.get(name);
    const inPackage = via && firstKnown(packageBases(via, subpath));
    if (inPackage) return { file: inPackage, via };
    // An alias may start like a package's name.
    const file = firstKnown(aliasTargets(from, specifier));
    if (file) return { file, via: null };
    return via ? { file: null, via } : null;
  };
};
