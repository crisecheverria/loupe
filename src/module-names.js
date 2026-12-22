const nameOf = (node) => node?.name ?? node?.value ?? null;

const patternNames = (pattern) => {
  switch (pattern?.type) {
    case 'Identifier':
      return [pattern];
    case 'ObjectPattern':
      return pattern.properties.flatMap((p) => patternNames(p.value ?? p.argument));
    case 'ArrayPattern':
      return pattern.elements.flatMap(patternNames);
    case 'AssignmentPattern':
      return patternNames(pattern.left);
    default:
      return [];
  }
};

const declaredNames = (declaration) =>
  declaration.type === 'VariableDeclaration' ? declaration.declarations.flatMap((d) => patternNames(d.id)) : patternNames(declaration.id);

// `mentions` is how often the export itself names the local: once where it is declared,
// and once more when `export { a }` or `export default a` stands apart from that.
const exported = (name, local, node, mentions = 1) => ({ name, local, line: node.loc.start.line, mentions });

// `export` in front of a declaration, or `export { a, b as c }` without a source.
const localExports = (node) => {
  if (node.type === 'ExportDefaultDeclaration') return [exported('default', nameOf(node.declaration.id ?? node.declaration), node, node.declaration.type === 'Identifier' ? 2 : 1)];
  if (node.type !== 'ExportNamedDeclaration' || node.source) return [];
  if (node.declaration) return declaredNames(node.declaration).map((id) => exported(id.name, id.name, id));
  return node.specifiers.map((s) => exported(nameOf(s.exported), nameOf(s.local), s, 2));
};

const IMPORTED = {
  ImportSpecifier: (s) => nameOf(s.imported),
  ImportDefaultSpecifier: () => 'default',
  ImportNamespaceSpecifier: () => '*',
};

// `export ... from`: which name of the source each exported name stands for.
const reExports = (node) => {
  if (!node.source || !node.type.startsWith('Export')) return [];
  if (node.type === 'ExportNamedDeclaration') return node.specifiers.map((s) => ({ name: nameOf(s.exported), original: nameOf(s.local), specifier: node.source.value }));
  return [{ name: node.exported ? nameOf(node.exported) : null, original: '*', specifier: node.source.value }];
};

const importedNames = (node) =>
  node.type === 'ImportDeclaration' ? node.specifiers.map((s) => ({ name: IMPORTED[s.type](s), specifier: node.source.value })) : [];

const countIdentifiers = (tokens) => {
  const counts = new Map();
  tokens.filter((t) => t.type !== 'String').forEach((t) => counts.set(t.value, (counts.get(t.value) ?? 0) + 1));
  return counts;
};

// GraphQL documents are found by tools that scan the code and used by their own name.
const GRAPHQL_TAG = /^(gql|graphql)$/;
const hasGraphql = ({ tokens }) => tokens.some((t, i) => GRAPHQL_TAG.test(t.value) && ['Template', 'Punctuator'].includes(tokens[i + 1]?.type) && /^[`(]/.test(tokens[i + 1].value));

// What a module exports, passes on from other modules, and imports by name.
export const readNames = (ast) => {
  const counts = countIdentifiers(ast.tokens);
  return {
    exports: ast.body.flatMap(localExports).map((e) => ({ ...e, usedInFile: counts.get(e.local) > e.mentions })),
    hasGraphql: hasGraphql(ast),
    reExports: ast.body.flatMap(reExports),
    imports: ast.body.flatMap(importedNames),
    strings: ast.tokens.filter((t) => t.type === 'String').map((t) => t.value.slice(1, -1)),
  };
};
