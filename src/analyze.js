import { ESLint } from 'eslint';
import tsParser from '@typescript-eslint/parser';
import sonarjs from 'eslint-plugin-sonarjs';
import { metricsPlugin } from './metrics-plugin.js';
import { findClones } from './duplication.js';
import { findNearCopies } from './near-copies.js';
import { languageOf } from './languages.js';
import { analyzeTree } from './tree-metrics.js';

const SUPPORTED_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts'];

const COGNITIVE_PATTERN = /Cognitive Complexity from (\d+)/;

const eslint = new ESLint({
  cwd: '/',
  overrideConfigFile: true,
  ignore: false,
  overrideConfig: [
    {
      files: SUPPORTED_EXTENSIONS.map((ext) => `**/*${ext}`),
      languageOptions: {
        parser: tsParser,
        parserOptions: { ecmaFeatures: { jsx: true }, sourceType: 'module' },
      },
      linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'off' },
      plugins: { sonarjs, health: metricsPlugin },
      rules: {
        'health/metrics': 'warn',
        'sonarjs/cognitive-complexity': ['warn', 0],
      },
    },
  ],
});

const comparePosition = (a, b) => a.line - b.line || a.column - b.column;

const contains = (fn, position) =>
  comparePosition({ line: fn.line, column: fn.column }, position) <= 0 && comparePosition(position, { line: fn.endLine, column: fn.endColumn }) <= 0;

const innermostFunction = (functions, position) =>
  functions.filter((fn) => contains(fn, position)).sort((a, b) => b.start - a.start)[0];

const withPositions = (message) => {
  const payload = JSON.parse(message.message);
  return { ...payload, column: message.column, endColumn: message.endColumn };
};

const cognitiveScores = (messages, functions) =>
  messages
    .filter((m) => m.ruleId === 'sonarjs/cognitive-complexity')
    .map((m) => ({ fn: innermostFunction(functions, { line: m.line, column: m.column }), value: Number(COGNITIVE_PATTERN.exec(m.message)?.[1] ?? 0) }))
    .filter(({ fn }) => fn)
    .reduce((acc, { fn, value }) => ({ ...acc, [fn.start]: Math.max(acc[fn.start] ?? 0, value) }), {});

const parseError = (messages) => messages.find((m) => m.fatal);

const analyzeScript = async (text, filePath) => {
  const [result] = await eslint.lintText(text, { filePath, warnIgnored: false });
  const messages = result?.messages ?? [];
  const fatal = parseError(messages);
  if (fatal) return { error: `Parse error at line ${fatal.line}: ${fatal.message}` };

  const metrics = messages.filter((m) => m.ruleId === 'health/metrics').map(withPositions);
  const file = metrics.find((m) => m.kind === 'file');
  const rawFunctions = metrics.filter((m) => m.kind === 'function');
  const cognitive = cognitiveScores(messages, rawFunctions);
  const functions = rawFunctions
    .map(({ column, endColumn, kind, ...fn }) => ({ ...fn, cognitive: cognitive[fn.start] ?? 0 }))
    .sort((a, b) => a.start - b.start);

  const tokens = file?.tokens ?? [];
  const clones = findClones(tokens);
  return { loc: file?.loc ?? 0, functions, topLevel: file?.topLevel, clones, nearCopies: findNearCopies(functions, tokens, clones) };
};

export const isScript = (filePath) =>
  SUPPORTED_EXTENSIONS.some((ext) => filePath.endsWith(ext)) && !filePath.endsWith('.d.ts');

export const isSupported = (filePath) => isScript(filePath) || Boolean(languageOf(filePath));

export const analyzeSource = (text, filePath) => {
  const language = languageOf(filePath);
  return language ? analyzeTree(text, language) : analyzeScript(text, filePath);
};
