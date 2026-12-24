#!/usr/bin/env node
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { reviewFile } from './review.js';
import { checkBranch, checkUncommitted } from './changes.js';
import { checkAddedArchitecture, checkArchitecture } from './architecture.js';
import { findAddedDuplicates, findDuplicates } from './duplicates.js';
import { DEFAULT_LIMIT, DEFAULT_SINCE, findHotspots } from './hotspots.js';
import { findOverlap } from './overlap.js';
import { findAddedUnused, findUnused } from './unused.js';
import { CONFIG_FILE, loadConfig } from './config.js';
import { repoRoot } from './git.js';

const SCALE = 'Scores run from 10.0 (optimal) to 1.0. 9.0-9.9 is green, 4.0-8.9 yellow (technical debt), below 4.0 red.';
const LANGUAGES = 'JS/TS, Rust, Python, Go, Java or Lua';
const OFFLINE = 'Runs fully offline on this machine (ESLint, sonarjs and tree-sitter); nothing is sent anywhere.';

const server = new McpServer({ name: 'codehealth', version: '0.1.0' });

const json = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });
const failure = (error) => ({ isError: true, content: [{ type: 'text', text: String(error?.message ?? error) }] });
const absolute = (file) => path.resolve(process.cwd(), file);

const run = (handler) => async (args) => {
  try {
    return await handler(args);
  } catch (error) {
    return failure(error);
  }
};

const filePathInput = { file_path: z.string().describe('Absolute path to the file.') };
const repoInput = { git_repository_path: z.string().describe('Absolute path to a git repository.') };

server.registerTool(
  'code_health_score',
  { description: `Code Health score of one ${LANGUAGES} file. ${SCALE} ${OFFLINE}`, inputSchema: filePathInput },
  run(async ({ file_path }) => {
    const result = await reviewFile(absolute(file_path));
    return result.error ? failure(result.error) : { content: [{ type: 'text', text: `Code Health score: ${result.score}` }] };
  }),
);

server.registerTool(
  'code_health_review',
  {
    description: `Detailed Code Health review of one ${LANGUAGES} file: score plus code smells per function, and for the code outside functions (Complex Method, Large Method, Brain Method, High Cognitive Complexity, Deep Nested Complexity, Bumpy Road, Complex Conditional, Excess Arguments, Code Duplication, Near-Copy, Large File) with line numbers and the penalty each costs. "problems" sums up each kind, costliest first, with a suggested fix; start with the first. loc is the file's lines of code. ${SCALE} ${OFFLINE}`,
    inputSchema: filePathInput,
  },
  run(async ({ file_path }) => {
    const result = await reviewFile(absolute(file_path));
    return result.error ? failure(result.error) : json(result);
  }),
);

server.registerTool(
  'pre_commit_code_health_safeguard',
  {
    description: `Compare the Code Health of every modified, staged and untracked ${LANGUAGES} file against HEAD. quality_gates is "failed" when a file degraded (a lower score or one more near-copy) or a new file scores below 9. ${OFFLINE}`,
    inputSchema: repoInput,
  },
  run(async ({ git_repository_path }) => json(await checkUncommitted(absolute(git_repository_path)))),
);

server.registerTool(
  'analyze_change_set',
  {
    description: `Branch-level Code Health check before a PR: compares every ${LANGUAGES} file changed since the merge base with base_ref (committed and uncommitted). quality_gates is "failed" when a file degraded or a new file scores below 9. ${OFFLINE}`,
    inputSchema: { ...repoInput, base_ref: z.string().default('main').describe('Branch or ref to compare against (default main).') },
  },
  run(async ({ git_repository_path, base_ref }) => json(await checkBranch(absolute(git_repository_path), base_ref))),
);

server.registerTool(
  'code_health_hotspots',
  {
    description: `Rank the ${LANGUAGES} files most worth refactoring: hotspot = (10 - Code Health) x commits in the period, so files that are both unhealthy and changed often come first. loc is the file's lines of code: long files cost more to read. ${OFFLINE}`,
    inputSchema: {
      directory: z.string().describe('Absolute path to a git repository, or a folder inside it to look only there.'),
      since: z.string().default(DEFAULT_SINCE).describe(`How far back to count commits, as git accepts it (default "${DEFAULT_SINCE}").`),
      limit: z.number().int().min(1).default(DEFAULT_LIMIT).describe(`How many files to list (default ${DEFAULT_LIMIT}).`),
    },
  },
  run(async ({ directory, since, limit }) => json(await findHotspots(absolute(directory), { since, limit }))),
);

server.registerTool(
  'code_health_duplicates',
  {
    description: `Find ${LANGUAGES} code that also exists in another file of the repository (tests, imports and ignored files are left out). Use scope "changed" after writing code, to catch a helper that already exists. Informational: it does not affect scores. ${OFFLINE}`,
    inputSchema: {
      directory: z.string().describe('Absolute path to a git repository, or with scope "all" a folder inside it.'),
      scope: z.enum(['changed', 'branch', 'all']).default('changed').describe('changed: code added since HEAD. branch: code added since base_ref. all: everything in the directory.'),
      base_ref: z.string().default('main').describe('Base for scope "branch" (default main).'),
      limit: z.number().int().min(1).default(DEFAULT_LIMIT).describe(`How many blocks to list, longest first (default ${DEFAULT_LIMIT}).`),
    },
  },
  run(async ({ directory, scope, base_ref, limit }) => {
    const target = absolute(directory);
    if (scope === 'all') return json(await findDuplicates(target, { limit }));
    return json(await findAddedDuplicates(target, { base: scope === 'branch' ? base_ref : undefined, limit }));
  }),
);

// A check that covers a whole folder, or only what a change or a branch adds.
const registerScopedTool = (name, description, what, { checkAll, checkAdded }) =>
  server.registerTool(
    name,
    {
      description: `${description} ${OFFLINE}`,
      inputSchema: {
        directory: z.string().describe('Absolute path to a git repository, or with scope "all" a folder inside it.'),
        scope: z.enum(['changed', 'branch', 'all']).default('changed').describe(`changed: ${what} added since HEAD. branch: ${what} added since base_ref. all: everything in the directory.`),
        base_ref: z.string().default('main').describe('Base for scope "branch" (default main).'),
      },
    },
    run(async ({ directory, scope, base_ref }) => {
      const target = absolute(directory);
      if (scope === 'all') return json(await checkAll(target));
      return json(await checkAdded(target, { base: scope === 'branch' ? base_ref : undefined }));
    }),
  );

registerScopedTool(
  'code_health_architecture',
  `Check ${LANGUAGES} imports: imports the repository forbids (architecture.forbidden in ${CONFIG_FILE}), circular imports (JS/TS, Python and Lua), and workspace packages used without being declared in package.json. Tests and ignored files are left out. Use scope "changed" after adding imports.`,
  'imports',
  { checkAll: checkArchitecture, checkAdded: checkAddedArchitecture },
);

registerScopedTool(
  'code_health_unused',
  `Find code nothing uses. JS/TS: files, exports and package.json dependencies, and files only tests use. Rust, Python, Go, Java and Lua: definitions whose name appears nowhere else, and Rust files no mod statement declares. Entry points are found from configs, scripts and path strings; name others under unused.entries in ${CONFIG_FILE}. Check a finding before deleting it.`,
  'code',
  { checkAll: findUnused, checkAdded: findAddedUnused },
);

server.registerTool(
  'code_health_overlap',
  {
    description: `Compare a repository's git worktrees (uncommitted work included): which change the same files, which are stacked on another, and which files would conflict when merged. Give files to ask, before starting work, which other worktrees already change them; leave files out before opening a PR. A pair without conflicts can still break each other's behaviour. The repository is not modified. ${OFFLINE}`,
    inputSchema: {
      ...repoInput,
      base_ref: z.string().optional().describe("What the worktrees will be merged into (default: origin's main branch)."),
      files: z.array(z.string().min(1)).min(1).optional().describe('Files or folders, relative to the repository root: lists only the other worktrees that change them.'),
    },
  },
  run(async ({ git_repository_path, base_ref, files }) => json(findOverlap(absolute(git_repository_path), { base: base_ref, files }))),
);

server.registerTool(
  'code_health_thresholds',
  {
    description: `List the limits each Code Health rule uses: the defaults, or a repository's own when it sets them in ${CONFIG_FILE}.`,
    inputSchema: { git_repository_path: repoInput.git_repository_path.optional() },
  },
  run(async ({ git_repository_path }) => json(loadConfig(git_repository_path && repoRoot(absolute(git_repository_path))).limits)),
);

await server.connect(new StdioServerTransport());
