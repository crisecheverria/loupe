import { readFileSync } from 'node:fs';
import { parseForESLint } from '@typescript-eslint/parser';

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
export const readTokens = (absolutePath, interner) => {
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
