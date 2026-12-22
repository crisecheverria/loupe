#!/usr/bin/env node
import path from 'node:path';
import { reviewFile } from './review.js';
import { checkBranch, checkUncommitted } from './changes.js';

const USAGE = `Usage:
  codehealth <file>...            review files (quickfix format: file:line: message)
  codehealth --changed [repo]     uncommitted changes vs HEAD
  codehealth --branch [base]      this branch vs base (default main)
  codehealth --json ...           print JSON instead`;

const HELP_FLAGS = ['--help', '-h'];

const quickfixLines = (result) =>
  result.error
    ? [`${result.path}:1: error: ${result.error}`]
    : [
        `${result.path}:1: Code Health ${result.score}`,
        ...result.review.map((f) => `${result.path}:${f.line}: [${f.category}] ${f.function ? `${f.function}: ` : ''}${f.details} (-${f.penalty})`),
      ];

const changeLines = (repo, report) => [
  `Quality gates: ${report.quality_gates} (${report.metadata['checked-file-count']} files vs ${report.metadata.base.slice(0, 10)})`,
  ...report.results.flatMap((r) => [
    `${path.join(repo, r.name)}:1: ${r.verdict} ${r['old-score'] ?? '-'} -> ${r['new-score'] ?? '-'}${r.error ? ` ${r.error}` : ''}`,
    ...(r.findings ?? []).map((f) => `${path.join(repo, r.name)}:${f.line}: ${f.change} [${f.category}] ${f.function ? `${f.function}: ` : ''}${f.details}`),
  ]),
];

const reviewFiles = async (files, asJson) => {
  const results = await Promise.all(files.map((file) => reviewFile(path.resolve(file))));
  return asJson ? JSON.stringify(results, null, 2) : results.flatMap(quickfixLines).join('\n');
};

const reviewChanges = async (args, asJson) => {
  const branch = args[0] === '--branch';
  const repo = path.resolve(branch ? '.' : args[1] ?? '.');
  const report = branch ? await checkBranch(repo, args[1] ?? 'main') : await checkUncommitted(repo);
  return { text: asJson ? JSON.stringify(report, null, 2) : changeLines(repo, report).join('\n'), failed: report.quality_gates === 'failed' };
};

const main = async (argv) => {
  const asJson = argv.includes('--json');
  const args = argv.filter((a) => a !== '--json');
  if (HELP_FLAGS.includes(args[0] ?? '--help')) return { text: USAGE, failed: args.length === 0 };
  if (args[0] === '--changed' || args[0] === '--branch') return reviewChanges(args, asJson);
  return { text: await reviewFiles(args, asJson), failed: false };
};

const { text, failed } = await main(process.argv.slice(2));
console.log(text);
process.exitCode = failed ? 1 : 0;
