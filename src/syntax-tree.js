import { createRequire } from 'node:module';
import { Language, Parser } from 'web-tree-sitter';

const { resolve } = createRequire(import.meta.url);
const parsers = new Map();

let runtime = null;

// One shared runtime: starting it twice at the same time gives earlier parsers the wrong memory.
const startRuntime = () => (runtime ??= Parser.init());

const createParser = async (wasm) => {
  await startRuntime();
  const parser = new Parser();
  parser.setLanguage(await Language.load(resolve(wasm)));
  return parser;
};

const parserFor = (wasm) => {
  if (!parsers.has(wasm)) {
    const parser = createParser(wasm);
    parser.catch(() => parsers.delete(wasm));
    parsers.set(wasm, parser);
  }
  return parsers.get(wasm);
};

// Copies the tree into plain objects in one pass, which is much faster to walk repeatedly.
const copyNode = (cursor, parent) => {
  const node = {
    type: cursor.nodeType,
    field: cursor.currentFieldName,
    isError: cursor.nodeType === 'ERROR' || cursor.nodeIsMissing,
    parent,
    line: cursor.startPosition.row + 1,
    endLine: cursor.endPosition.row + 1,
    start: cursor.startIndex,
    end: cursor.endIndex,
    children: [],
  };
  if (cursor.gotoFirstChild()) {
    do node.children.push(copyNode(cursor, node));
    while (cursor.gotoNextSibling());
    cursor.gotoParent();
  }
  return node;
};

export const parseTree = async (text, wasm) => {
  const parser = await parserFor(wasm);
  const tree = parser.parse(text);
  const cursor = tree.walk();
  try {
    return copyNode(cursor, null);
  } finally {
    cursor.delete();
    tree.delete();
  }
};

export const isComment = (node) => node.type.includes('comment');

// A Rust file's own tests: `#[cfg(test)] mod tests { ... }`.
export const isTestModule = (node, text) => {
  if (node.type !== 'mod_item') return false;
  const before = node.parent.children[node.parent.children.indexOf(node) - 1];
  return before?.type === 'attribute_item' && /cfg\(.*\btest\b/.test(text.slice(before.start, before.end));
};

export const isInTestModule = (node, text) => Boolean(node) && (isTestModule(node, text) || isInTestModule(node.parent, text));

// The first place the parser had to skip or make up code, if any.
export const syntaxError = (node) => {
  if (node.isError) return node;
  for (const child of node.children) {
    const found = syntaxError(child);
    if (found) return found;
  }
  return null;
};

// A string is one token, as in JavaScript, not quotes and content apart.
const STRING = /^(string|string_literal|raw_string_literal|interpreted_string_literal|char_literal)$/;

export const leaves = (node) => {
  if (isComment(node)) return [];
  return node.children.length === 0 || STRING.test(node.type) ? [node] : node.children.flatMap(leaves);
};
