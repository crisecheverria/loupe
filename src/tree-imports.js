import { readFileSync } from 'node:fs';
import path from 'node:path';
import { filesNamed } from './git.js';
import { languageOf } from './languages.js';
import { parseTree } from './syntax-tree.js';

const { dirname, join } = path.posix;

const ancestors = (dir) => (dir === '.' ? ['.'] : [dir, ...ancestors(dirname(dir))]);
const child = (node, field) => node.children.find((c) => c.field === field);
const all = (node, types) => (types.includes(node.type) ? [node] : node.children.flatMap((c) => all(c, types)));
const inside = (node, test) => Boolean(node.parent) && (test(node.parent) || inside(node.parent, test));

// ── Rust: `use` paths, looked up as module files of the crate they name ──

const usePaths = (node, prefix, text) => {
  const own = (n) => [...prefix, ...text.slice(n.start, n.end).split('::')].map((part) => part.trim()).filter(Boolean);
  switch (node.type) {
    case 'scoped_use_list':
      return usePaths(child(node, 'list'), child(node, 'path') ? own(child(node, 'path')) : prefix, text);
    case 'use_list':
      return node.children.filter((c) => !/^[{},]$/.test(c.type)).flatMap((c) => usePaths(c, prefix, text));
    case 'use_as_clause':
      return [own(child(node, 'path'))];
    case 'use_wildcard':
      return [own(node.children[0])];
    default:
      return [own(node)];
  }
};

const CRATE_NAME = /^\s*name\s*=\s*"([^"]+)"/m;

const readCrates = (repo) =>
  filesNamed(repo, 'Cargo.toml')
    .map((file) => ({ dir: dirname(file), name: CRATE_NAME.exec(readFileSync(path.join(repo, file), 'utf8'))?.[1]?.replaceAll('-', '_') }))
    .filter((crate) => crate.name);

const modulePath = (file, root) => {
  const parts = file.slice(root.length + 1).replace(/\.rs$/, '').split('/');
  return ['mod', 'lib', 'main'].includes(parts.at(-1)) ? parts.slice(0, -1) : parts;
};

const rustModule = (known, root, segments) => {
  for (let length = segments.length; length > 0; length -= 1) {
    const base = join(root, ...segments.slice(0, length));
    const file = [`${base}.rs`, `${base}/mod.rs`].find((name) => known.has(name));
    if (file) return file;
  }
  return [`${root}/lib.rs`, `${root}/main.rs`].find((name) => known.has(name)) ?? null;
};

const rustSegments = (parts, here) => {
  const ups = parts.filter((part) => part === 'super').length;
  const rest = parts.filter((part) => !['self', 'super', 'crate'].includes(part));
  if (parts[0] === 'crate') return rest;
  return [...here.slice(0, here.length - ups), ...rest];
};

const rust = {
  read: (root, text) =>
    all(root, ['use_declaration'])
      .flatMap((node) => usePaths(child(node, 'argument'), [], text).map((parts) => ({ node, specifier: parts.join('::'), parts, kind: 'module' }))),
  createResolver: (repo, known) => {
    const crates = readCrates(repo);
    const crateOf = (file) => crates.filter((c) => c.dir === '.' || file.startsWith(`${c.dir}/`)).sort((a, b) => b.dir.length - a.dir.length)[0];
    return (from, { parts }) => {
      const own = crateOf(from);
      if (own && ['crate', 'self', 'super'].includes(parts[0])) {
        const root = join(own.dir, 'src');
        return { to: rustModule(known, root, rustSegments(parts, modulePath(from, root))) };
      }
      const other = crates.find((c) => c.name === parts[0]);
      return other ? { to: rustModule(known, join(other.dir, 'src'), parts.slice(1)) } : null;
    };
  },
};

// ── Python: module files from the importing package or a source root ──

const isLazy = (node) => inside(node, (n) => ['function_definition', 'function_declaration', 'lambda'].includes(n.type));
const isTypeOnly = (node, text) => inside(node, (n) => n.type === 'if_statement' && /TYPE_CHECKING/.test(text.slice(n.start, child(n, 'condition').end)));

const pythonKind = (node, text) => {
  if (isTypeOnly(node, text)) return 'type';
  return isLazy(node) ? 'dynamic' : 'static';
};

const pythonNames = (node, text) =>
  node.children.filter((c) => c.field === 'name').map((c) => (c.type === 'aliased_import' ? child(c, 'name') : c)).map((c) => text.slice(c.start, c.end));

const pythonImport = (node, text) => {
  const from = child(node, 'module_name');
  if (!from) return pythonNames(node, text).map((name) => ({ dots: 0, module: name, names: [] }));
  const [, dots, module] = /^(\.*)\s*(.*)$/s.exec(text.slice(from.start, from.end));
  return [{ dots: dots.length, module, names: pythonNames(node, text) }];
};

const pythonModule = (known, base) => [`${base}.py`, `${base}/__init__.py`].find((name) => known.has(name));

const python = {
  read: (root, text) =>
    all(root, ['import_statement', 'import_from_statement']).flatMap((node) =>
      pythonImport(node, text).flatMap(({ dots, module, names }) => {
        const entry = { node, dots, module, kind: pythonKind(node, text), specifier: `${'.'.repeat(dots)}${module}` };
        return names.length > 0 ? names.map((name) => ({ ...entry, name })) : [entry];
      }),
    ),
  createResolver: (repo, known) => {
    const isPackage = (dir) => known.has(join(dir, '__init__.py'));
    const roots = (from) => ancestors(dirname(from)).filter((dir) => !isPackage(dir)).flatMap((dir) => [dir, join(dir, 'src')]);
    return (from, { dots, module, name }) => {
      const parts = module ? module.split('.') : [];
      const starts = dots > 0 ? [join(dirname(from), ...Array(dots - 1).fill('..'))] : roots(from);
      // `from package import name` may mean the module package/name.py.
      const wanted = name ? [[...parts, name], parts] : [parts];
      const bases = wanted.flatMap((segments) => starts.map((start) => join(start, ...segments)));
      const to = bases.map((base) => pythonModule(known, base)).find(Boolean);
      return to ? { to } : null;
    };
  },
};

// ── Go: package folders of the repo's modules ──

const readGoModules = (repo) =>
  filesNamed(repo, 'go.mod').map((file) => ({ dir: dirname(file), name: /^module\s+(\S+)/m.exec(readFileSync(path.join(repo, file), 'utf8'))?.[1] }));

const go = {
  read: (root, text) =>
    all(root, ['import_spec']).map((node) => {
      const target = child(node, 'path');
      return { node, specifier: text.slice(target.start + 1, target.end - 1), kind: 'module' };
    }),
  createResolver: (repo) => {
    const modules = readGoModules(repo);
    return (_, { specifier }) => {
      const owner = modules.find(({ name }) => specifier === name || specifier.startsWith(`${name}/`));
      return owner ? { to: null, dir: join(owner.dir, specifier.slice(owner.name.length)) } : null;
    };
  },
};

// ── Java and Lua: dotted names that match the end of a file's path ──

const endings = (known) => {
  const index = new Map();
  known.forEach((file) => {
    const parts = file.split('/');
    parts.forEach((_, i) => index.has(parts.slice(i).join('/')) || index.set(parts.slice(i).join('/'), file));
  });
  return index;
};

// A nested class or static member comes after the class that has the file.
const javaClassFile = (index, parts) => {
  const lengths = Array.from({ length: Math.max(0, parts.length - 1) }, (_, i) => parts.length - i);
  return lengths.map((length) => index.get(`${parts.slice(0, length).join('/')}.java`)).find(Boolean);
};

const java = {
  read: (root, text) =>
    all(root, ['import_declaration']).map((node) => ({
      node,
      specifier: text.slice(node.start, node.end).replace(/^import\s+(static\s+)?|\s*;$/g, ''),
      kind: 'module',
    })),
  createResolver: (_, known) => {
    const index = endings(known);
    const folders = endings(new Set([...known].map(dirname)));
    return (_from, { specifier }) => {
      const parts = specifier.split('.');
      const dir = parts.at(-1) === '*' ? folders.get(parts.slice(0, -1).join('/')) : null;
      return dir ? { to: null, dir } : { to: javaClassFile(index, parts) };
    };
  },
};

const lua = {
  read: (root, text) =>
    all(root, ['function_call'])
      .map((node) => ({ node, match: /^require\s*\(?\s*["']([^"']+)["']\s*\)?$/.exec(text.slice(node.start, node.end)) }))
      .filter(({ match }) => match)
      .map(({ node, match }) => ({ node, specifier: match[1], kind: isLazy(node) || inside(node, (n) => n.type === 'function_definition') ? 'dynamic' : 'static' })),
  createResolver: (_, known) => {
    const index = endings(known);
    return (_from, { specifier }) => {
      const base = specifier.replaceAll('.', '/');
      const to = [`lua/${base}.lua`, `lua/${base}/init.lua`].map((name) => index.get(name)).find(Boolean) ?? [`${base}.lua`, `${base}/init.lua`].find((name) => known.has(name));
      return to ? { to } : null;
    };
  },
};

const READERS = { '.rs': rust, '.py': python, '.go': go, '.java': java, '.lua': lua };

// Returns a reader of one file's imports, each with the repo file or folder it points to.
export const createImportReader = (repo, files) => {
  const known = new Set(files);
  const resolvers = new Map();
  return async (from) => {
    const language = languageOf(from);
    const { read, createResolver } = READERS[language.extensions[0]];
    if (!resolvers.has(language)) resolvers.set(language, createResolver(repo, known));
    const text = readFileSync(path.join(repo, from), 'utf8');
    return read(await parseTree(text, language.wasm), text).flatMap(({ node, specifier, kind, ...details }) => {
      const target = resolvers.get(language)(from, { specifier, ...details });
      const found = target && (target.to || target.dir) && target.to !== from;
      return found ? [{ from, to: target.to, dir: target.dir, specifier, kind, line: node.line, endLine: node.endLine }] : [];
    });
  };
};
