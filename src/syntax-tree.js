import { createRequire } from 'node:module';
import { Language, Parser } from 'web-tree-sitter';

const { resolve } = createRequire(import.meta.url);
const parsers = new Map();

const createParser = async (wasm) => {
  await Parser.init();
  const parser = new Parser();
  parser.setLanguage(await Language.load(resolve(wasm)));
  return parser;
};

const parserFor = (wasm) => {
  if (!parsers.has(wasm)) parsers.set(wasm, createParser(wasm));
  return parsers.get(wasm);
};

// Copies the tree into plain objects in one pass, which is much faster to walk repeatedly.
const copyNode = (cursor, parent) => {
  const node = {
    type: cursor.nodeType,
    field: cursor.currentFieldName,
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

const isComment = (node) => node.type.includes('comment');

// A string is one token, as in JavaScript, not quotes and content apart.
const STRING = /^(string|string_literal|raw_string_literal|interpreted_string_literal|char_literal)$/;

export const leaves = (node) => {
  if (isComment(node)) return [];
  return node.children.length === 0 || STRING.test(node.type) ? [node] : node.children.flatMap(leaves);
};
