import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { languageOf } from './languages.js';
import { parseTree } from './syntax-tree.js';

const WORD = /[A-Za-z_][A-Za-z0-9_]*/g;
const LOCK_OR_BINARY = /(^|[-.])lock(\.\w+)?$|\.(png|jpe?g|gif|ico|icns|webp|pdf|woff2?|ttf|otf|zip|gz|jar|wasm|node|so|dylib|mp[34]|wav)$/i;
const MAX_BYTES = 1024 * 1024;

const child = (node, field) => node?.children.find((c) => c.field === field);
const inside = (node, test) => Boolean(node.parent) && (test(node.parent) || inside(node.parent, test));

const HARMLESS_ATTRIBUTE = /^#\[(derive|inline|must_use|allow|expect|doc|deprecated|cold|track_caller)\b/;

const rustAttributes = (node, text) => {
  const siblings = node.parent.children;
  const found = [];
  for (let i = siblings.indexOf(node) - 1; ['attribute_item', 'line_comment', 'block_comment'].includes(siblings[i]?.type); i -= 1) found.push(text.slice(siblings[i].start, siblings[i].end));
  return found.filter((attribute) => attribute.startsWith('#['));
};

const annotated = (node, text) => /@\w/.test(node.children.filter((c) => c.type === 'modifiers').map((c) => text.slice(c.start, c.end)).join());

// A method of a Python class with a base class may override one a library calls.
const isInheritingMethod = (node) => node.type === 'function_definition' && node.parent.parent?.type === 'class_definition' && Boolean(child(node.parent.parent, 'superclasses'));

// What defines a name, and which of those something outside the code may call:
// trait and interface methods, decorated or annotated code, accessors, entry points.
const RULES = {
  '.rs': {
    types: ['function_item', 'struct_item', 'enum_item', 'trait_item', 'const_item', 'static_item', 'type_item', 'macro_definition'],
    calledElsewhere: (node, name, text) =>
      name === 'main' ||
      inside(node, (n) => n.type === 'impl_item' && Boolean(child(n, 'trait'))) ||
      rustAttributes(node, text).some((attribute) => !HARMLESS_ATTRIBUTE.test(attribute)),
  },
  '.py': {
    types: ['function_definition', 'class_definition'],
    calledElsewhere: (node, name) => /^(__.*__|test_.*)$/.test(name) || node.parent.type === 'decorated_definition' || isInheritingMethod(node),
  },
  '.go': {
    types: ['function_declaration', 'method_declaration', 'type_spec'],
    // An exported method may satisfy an interface of a library, such as error or http.Handler.
    calledElsewhere: (node, name) => ['main', 'init'].includes(name) || (node.type === 'method_declaration' && /^[A-Z]/.test(name)),
  },
  '.java': {
    types: ['method_declaration', 'class_declaration', 'interface_declaration', 'enum_declaration', 'record_declaration'],
    calledElsewhere: (node, name, text) => name === 'main' || /^(get|set|is)[A-Z]/.test(name) || annotated(node, text),
  },
  '.lua': { types: ['function_declaration'], calledElsewhere: (_, name) => name.startsWith('__') },
};

const collect = (node, rule, text) => {
  const nameNode = rule.types.includes(node.type) ? child(node, 'name') : null;
  const name = nameNode && text.slice(nameNode.start, nameNode.end).match(WORD)?.at(-1);
  const own = name && !rule.calledElsewhere(node, name, text) ? [{ name, line: node.line }] : [];
  return [...own, ...node.children.flatMap((c) => collect(c, rule, text))];
};

export const readDefinitions = async (repo, file) => {
  const language = languageOf(file);
  const text = readFileSync(path.join(repo, file), 'utf8');
  return collect(await parseTree(text, language.wasm), RULES[language.extensions[0]], text).map((definition) => ({ ...definition, file }));
};

const readText = (file) => {
  const stats = statSync(file, { throwIfNoEntry: false });
  return stats?.isFile() && stats.size <= MAX_BYTES ? readFileSync(file, 'utf8') : '';
};

// How often each name appears as a word anywhere in the repo: code, configs and docs alike.
export const countMentions = (repo, files, names) => {
  const counts = new Map([...names].map((name) => [name, 0]));
  files
    .filter((file) => !LOCK_OR_BINARY.test(file))
    .forEach((file) => (readText(path.join(repo, file)).match(WORD) ?? []).forEach((word) => counts.has(word) && counts.set(word, counts.get(word) + 1)));
  return counts;
};

const MODULE_DECLARATION = /\bmod\s+(?:r#)?(\w+)\s*;/g;
const CARGO_ENTRY = /(^|\/)(build|main|lib)\.rs$|(^|\/)(bin|examples|benches|tests)\//;

// A .rs file that no `mod` names isn't compiled at all, and the compiler never says so.
export const orphanRustFiles = (repo, sources, texts) => {
  const rustFiles = sources.filter((file) => file.endsWith('.rs'));
  const declared = new Set(rustFiles.flatMap((file) => [...readText(path.join(repo, file)).matchAll(MODULE_DECLARATION)].map((m) => m[1])));
  const candidates = rustFiles.filter((file) => {
    const stem = path.posix.basename(file, '.rs');
    return !CARGO_ENTRY.test(file) && !declared.has(stem === 'mod' ? path.posix.basename(path.posix.dirname(file)) : stem);
  });
  if (candidates.length === 0) return [];
  // #[path = "x.rs"], include!("x.rs") and Cargo.toml name the file itself.
  const everything = texts.filter((file) => /\.(rs|toml)$/.test(file)).map((file) => readText(path.join(repo, file))).join('\n');
  return candidates.filter((file) => !everything.includes(path.posix.basename(file)));
};
