#!/usr/bin/env node
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { reviewFile } from './review.js';
import { checkBranch, checkUncommitted } from './changes.js';
import { THRESHOLDS } from './smells.js';

const SCALE = 'Scores run from 10.0 (optimal) to 1.0. 9.0-9.9 is green, 4.0-8.9 yellow (technical debt), below 4.0 red.';
const OFFLINE = 'Runs fully offline on this machine (ESLint + sonarjs metrics); nothing is sent anywhere.';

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

const filePathInput = { file_path: z.string().describe('Absolute path to a JavaScript or TypeScript file.') };
const repoInput = { git_repository_path: z.string().describe('Absolute path to a git repository.') };

server.registerTool(
  'code_health_score',
  { description: `Code Health score of one JS/TS file. ${SCALE} ${OFFLINE}`, inputSchema: filePathInput },
  run(async ({ file_path }) => {
    const result = await reviewFile(absolute(file_path));
    return result.error ? failure(result.error) : { content: [{ type: 'text', text: `Code Health score: ${result.score}` }] };
  }),
);

server.registerTool(
  'code_health_review',
  {
    description: `Detailed Code Health review of one JS/TS file: score plus code smells per function (Complex Method, Large Method, Brain Method, High Cognitive Complexity, Deep Nested Complexity, Bumpy Road, Complex Conditional, Excess Arguments, Code Duplication, Large File) with line numbers and the penalty each costs. ${SCALE} ${OFFLINE}`,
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
    description: `Compare the Code Health of every modified, staged and untracked JS/TS file against HEAD. quality_gates is "failed" when a file degraded or a new file scores below 9. ${OFFLINE}`,
    inputSchema: repoInput,
  },
  run(async ({ git_repository_path }) => json(await checkUncommitted(absolute(git_repository_path)))),
);

server.registerTool(
  'analyze_change_set',
  {
    description: `Branch-level Code Health check before a PR: compares every JS/TS file changed since the merge base with base_ref (committed and uncommitted). quality_gates is "failed" when a file degraded or a new file scores below 9. ${OFFLINE}`,
    inputSchema: { ...repoInput, base_ref: z.string().default('main').describe('Branch or ref to compare against (default main).') },
  },
  run(async ({ git_repository_path, base_ref }) => json(await checkBranch(absolute(git_repository_path), base_ref))),
);

server.registerTool(
  'code_health_thresholds',
  { description: 'List the limits each Code Health rule uses.', inputSchema: {} },
  run(async () => json(THRESHOLDS)),
);

await server.connect(new StdioServerTransport());
