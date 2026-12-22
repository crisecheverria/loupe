import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkAddedArchitecture, checkArchitecture } from '../src/architecture.js';
import { findAddedDuplicates, findDuplicates } from '../src/duplicates.js';
import { createImportReader } from '../src/tree-imports.js';
import { findAddedUnused, findUnused } from '../src/unused.js';

let repo;
const git = (...args) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { stdio: 'pipe' });
const write = (files) =>
  Object.entries(files).forEach(([name, text]) => {
    mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    writeFileSync(path.join(repo, name), text);
  });
const commit = () => {
  git('add', '-A');
  git('commit', '-qm', 'change');
};
const importsOf = async (files, from) => {
  write(files);
  git('add', '-A');
  const edges = await createImportReader(repo, Object.keys(files))(from);
  return edges.map((e) => `${e.specifier} -> ${e.to ?? `${e.dir}/`} ${e.kind}`);
};
const found = (report) => report.findings.map((f) => `${f.rule}: ${f.name}:${f.line} ${f.details.split(' ')[0]}`).sort();

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'codehealth-others-'));
  git('init', '-q', '-b', 'main');
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

test('Rust: finds the modules behind use paths, across crates', async () => {
  const edges = await importsOf(
    {
      'core/Cargo.toml': '[package]\nname = "my-core"\n',
      'app/Cargo.toml': '[package]\nname = "app"\n',
      'core/src/lib.rs': 'pub mod session;\n',
      'core/src/session.rs': '',
      'app/src/main.rs': '',
      'app/src/ui/mod.rs': '',
      'app/src/ui/list.rs': '',
      'app/src/ui/feed.rs': 'use my_core::session::{Session, Id as I};\nuse super::list::*;\nuse crate::ui::{self};\nuse std::fmt;\nuse my_core::Root;\n',
    },
    'app/src/ui/feed.rs',
  );
  assert.deepEqual(edges, [
    'my_core::session::Session -> core/src/session.rs module',
    'my_core::session::Id -> core/src/session.rs module',
    'super::list -> app/src/ui/list.rs module',
    'crate::ui::self -> app/src/ui/mod.rs module',
    'my_core::Root -> core/src/lib.rs module',
  ]);
});

test('Python: finds modules, relative ones too, and tells lazy and type-only imports apart', async () => {
  const edges = await importsOf(
    {
      'src/app/__init__.py': '',
      'src/app/util.py': '',
      'src/app/sub/__init__.py': '',
      'src/app/logging.py': '',
      'src/app/sub/a.py': 'import logging\nimport app.util as u\nfrom ..util import x\nfrom .. import util\nif TYPE_CHECKING:\n    from app import util\ndef f():\n    from app.util import y\n',
    },
    'src/app/sub/a.py',
  );
  assert.deepEqual(edges, ['app.util -> src/app/util.py static', '..util -> src/app/util.py static', '.. -> src/app/util.py static', 'app -> src/app/util.py type', 'app.util -> src/app/util.py dynamic']);
});

test('Go, Java and Lua: find packages, classes and modules of the repo only', async () => {
  assert.deepEqual(await importsOf({ 'go.mod': 'module x.io/app\n', 'main.go': 'package main\nimport (\n\t"fmt"\n\tdb "x.io/app/internal/db"\n)\n' }, 'main.go'), ['x.io/app/internal/db -> internal/db/ module']);
  const java = { 'm/src/main/java/a/b/C.java': '', 'm/src/main/java/a/D.java': 'package a;\nimport java.util.List;\nimport a.b.C;\nimport static a.b.C.Inner.go;\nimport a.b.*;\n' };
  assert.deepEqual(await importsOf(java, 'm/src/main/java/a/D.java'), [
    'a.b.C -> m/src/main/java/a/b/C.java module',
    'a.b.C.Inner.go -> m/src/main/java/a/b/C.java module',
    'a.b.* -> m/src/main/java/a/b/ module',
  ]);
  const lua = { 'lua/x/init.lua': '', 'lua/x/y.lua': 'local a = require("x")\nlocal o = require "other"\nreturn { f = function() return require("x") end }\n' };
  assert.deepEqual(await importsOf(lua, 'lua/x/y.lua'), ['x -> lua/x/init.lua static', 'x -> lua/x/init.lua dynamic']);
});

test('forbidden imports work in every language, circles only where load order matters', async () => {
  write({
    'Cargo.toml': '[package]\nname = "app"\n',
    'src/lib.rs': 'mod core;\nmod ui;\n',
    'src/core.rs': 'use crate::ui::Ui;\n',
    'src/ui.rs': 'use crate::core::Core;\n',
    'lua/p/a.lua': 'local b = require("p.b")\n',
    'lua/p/b.lua': 'local a = require("p.a")\n',
    '.codehealth.json': '{ "architecture": { "forbidden": [{ "from": "src/core.rs", "to": "src/ui.rs" }] } }',
  });
  assert.deepEqual(found(await checkArchitecture(repo)), ['Circular import: lua/p/a.lua:1 lua/p/a.lua', "Forbidden import: src/core.rs:1 'crate::ui::Ui'"]);
  commit();
  write({ 'src/core.rs': 'use crate::ui::Ui;\nuse crate::ui::Other;\n' });
  assert.deepEqual(found(await checkAddedArchitecture(repo)), ["Forbidden import: src/core.rs:2 'crate::ui::Other'"]);
});

test('duplicates: finds copies between files of a language, not in Rust test modules', async () => {
  const body = (name) =>
    `pub fn ${name}(items: &[Item]) -> Vec<Row> {\n    let mut rows: Vec<Row> = items.iter().filter(|i| i.active && i.price > 10).map(|i| Row { id: i.id, total: i.price * i.count + i.fee }).collect();\n    rows.sort_by(|a, b| a.total.cmp(&b.total));\n    rows\n}\n`;
  write({ 'src/a.rs': `use std::fmt;\n${body('rows')}`, 'src/t.rs': `#[cfg(test)]\nmod tests {\n${body('rows')}}\n` });
  commit();
  assert.equal((await findDuplicates(repo)).metadata.total, 0);
  write({ 'src/b.rs': body('rows') });
  const { duplicates } = await findAddedDuplicates(repo);
  assert.deepEqual(duplicates.map((d) => [d.name, d.line, d.copies.map((c) => `${c.name}:${c.line}`)]), [['src/b.rs', 1, ['src/a.rs:2']]]);
});

test('unused: names mentioned nowhere else, but not what a framework or trait calls', async () => {
  write({
    'src/main.rs': 'mod used;\nfn main() { used::go(include_str!("js/inlined.js")); }\n',
    'src/used.rs': 'pub fn go() {}\npub fn stale() {}\n#[derive(Debug)]\npub struct Lonely;\n#[tauri::command]\nfn command_only() {}\nimpl Show for u8 { fn from_trait(&self) {} }\n',
    'src/orphan.rs': 'pub fn go() {}\n',
    'src/js/inlined.js': 'go();\n',
    'src/js/loose.js': 'go();\n',
    'app.py': 'def helper(): pass\n@route("/")\ndef page(): pass\nclass Kept:\n    def __repr__(self): pass\n',
    'README.md': 'Use `Kept` from Python.\n',
    'A.java': '@Component class Bean { @Override public void hook() {} public int getTotal() { return 1; } int leftover() { return 1; } }\n',
    'm.go': 'package main\nfunc main() {}\nfunc unusedGo() {}\n',
    'lua/m.lua': 'local M = {}\nfunction M.setup() end\nreturn M\n',
    'plugin/m.lua': 'require("m").setup()\n',
  });
  assert.deepEqual(found(await findUnused(repo)), [
    'Unused definition: A.java:1 leftover',
    'Unused definition: app.py:1 helper',
    'Unused definition: m.go:3 unusedGo',
    'Unused definition: src/used.rs:2 stale',
    'Unused definition: src/used.rs:4 Lonely',
    'Unused file: src/js/loose.js:1 nothing',
    'Unused file: src/orphan.rs:1 no',
  ]);
  commit();
  write({ 'app.py': 'def helper(): pass\n@route("/")\ndef page(): pass\nclass Kept:\n    def __repr__(self): pass\ndef fresh(): pass\n' });
  assert.deepEqual(found(await findAddedUnused(repo)), ['Unused definition: app.py:6 fresh']);
});

test('import aliases: tsconfig paths, extends, references and baseUrl', async () => {
  write({
    'package.json': '{ "name": "app", "scripts": { "start": "node src/main.ts" } }',
    'tsconfig.json': '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }',
    'tsconfig.app.json': '{ // comments are fine\n "extends": "./base.json", "include": ["src"] }',
    'base.json': '{ "compilerOptions": { "paths": { "@/*": ["./src/*"], "@/special/*": ["./src/other/*"], } } }',
    'src/main.ts': "import { a } from '@/lib/a';\nimport { b } from '@/special/b';\nimport { c } from '@/nowhere';\na(b, c);\n",
    'src/lib/a.ts': "import '@/main';\nexport const a = 1;\nexport const dead = 1;\n",
    'src/other/b.ts': 'export const b = 1;\n',
    'web/jsconfig.json': '{ "compilerOptions": { "baseUrl": "./src" } }',
    'web/src/x.js': "import y from 'deep/y';\nimport z from 'npm-package';\n",
    'web/src/deep/y.js': "import '../x';\nexport default 1;\n",
  });
  const report = await checkArchitecture(repo);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(found(report).map((f) => f.split(' ')[2]).sort(), ['src/lib/a.ts:1', 'web/src/deep/y.js:1']);
  assert.deepEqual(found(await findUnused(path.join(repo, 'src'))), ['Unused export: src/lib/a.ts:3 dead']);
});
