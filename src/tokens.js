import { readFileSync } from 'node:fs';
import { parseForESLint } from '@typescript-eslint/parser';
import { languageOf } from './languages.js';
import { isComment, leaves, parseTree } from './syntax-tree.js';

const isImport = (node) => node.type === 'ImportDeclaration' || (node.type.startsWith('Export') && Boolean(node.source));

// Ids are shared by all files read with the same interner, so equal ids mean equal tokens.
export const createInterner = () => {
  const ids = new Map();
  let last = 0;
  const next = () => (last += 1);
  const idOf = (value) => ids.get(value) ?? ids.set(value, next()).get(value);
  return { idOf, unique: next };
};

export const parseFile = (absolutePath) =>
  parseForESLint(readFileSync(absolutePath, 'utf8'), {
    filePath: absolutePath,
    ecmaFeatures: { jsx: true },
    sourceType: 'module',
    tokens: true,
    loc: true,
    range: true,
  }).ast;

// Imports look alike everywhere, so each one becomes a single token that matches nothing.
const readScriptTokens = (absolutePath, interner) => {
  const ast = parseFile(absolutePath);
  const imports = ast.body.filter(isImport);
  let current = 0;
  const tokens = [];
  for (const token of ast.tokens) {
    while (imports[current]?.range[1] <= token.range[0]) current += 1;
    const node = imports[current];
    const inImport = node && token.range[0] >= node.range[0];
    if (inImport && token.range[0] !== node.range[0]) continue;
    tokens.push({ id: inImport ? interner.unique() : interner.idOf(token.value), line: token.loc.start.line, endLine: token.loc.end.line });
  }
  return tokens;
};

const isTestModule = (node, text) => {
  if (node.type !== 'mod_item') return false;
  const before = node.parent.children[node.parent.children.indexOf(node) - 1];
  return before?.type === 'attribute_item' && /cfg\(.*\btest\b/.test(text.slice(before.start, before.end));
};

// The same for the other languages; a Rust file's own test module is left out like test files are.
const treeTokens = (node, { text, language, interner }) => {
  if (isComment(node)) return [];
  if (language.imports?.includes(node.type) || isTestModule(node, text)) return [{ id: interner.unique(), line: node.line, endLine: node.line }];
  const isSplit = node.children.length > 0 && leaves(node)[0] !== node;
  if (isSplit) return node.children.flatMap((child) => treeTokens(child, { text, language, interner }));
  return leaves(node).map((leaf) => ({ id: interner.idOf(text.slice(leaf.start, leaf.end)), line: leaf.line, endLine: leaf.endLine }));
};

export const readTokens = async (absolutePath, interner) => {
  const language = languageOf(absolutePath);
  if (!language) return readScriptTokens(absolutePath, interner);
  const text = readFileSync(absolutePath, 'utf8');
  return treeTokens(await parseTree(text, language.wasm), { text, language, interner });
};
