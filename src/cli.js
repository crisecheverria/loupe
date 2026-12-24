#!/usr/bin/env node
import path from 'node:path';
import { parseArgs } from 'node:util';
import { reviewFile } from './review.js';
import { checkBranch, checkUncommitted } from './changes.js';
import { checkAddedArchitecture, checkArchitecture } from './architecture.js';
import { findAddedDuplicates, findDuplicates } from './duplicates.js';
import { DEFAULT_LIMIT, DEFAULT_SINCE, findHotspots } from './hotspots.js';
import { findOverlap } from './overlap.js';
import { pullRequestLines, reviewPullRequest } from './pull-request.js';
import { findAddedUnused, findUnused } from './unused.js';

const USAGE = `Usage:
  codehealth <file>...            review files, costliest problem first (quickfix format: file:line: message)
  codehealth --changed [repo]     uncommitted changes vs HEAD
  codehealth --branch [base]      this branch vs base (default main)
  codehealth --pr <branch>        review someone's branch: every check, only what got worse, biggest drop first
    --base <ref>                  what it will be merged into (default: origin's main branch)
  codehealth --hotspots [dir]     unhealthy files that change often: what to refactor first
    --since <date>                history to count (default "${DEFAULT_SINCE}")
    --limit <n>                   files to list (default ${DEFAULT_LIMIT})
  codehealth --duplicates [dir]   code that also exists in another file (tests left out)
    --changed                     only code you added since the last commit
    --branch <base>               only code added on this branch
    --limit <n>                   blocks to list (default ${DEFAULT_LIMIT})
  codehealth --architecture [dir] circular, forbidden and undeclared imports (tests left out)
    --changed                     only imports you added since the last commit
    --branch <base>               only imports added on this branch
  codehealth --unused [dir]       files, exports and dependencies nothing uses
    --changed                     only code you added since the last commit
    --branch <base>               only code added on this branch
  codehealth --overlap [repo]     git worktrees that change the same files, and likely merge conflicts
    --base <ref>                  what they will be merged into (default: origin's main branch)
    --file <path>                 only which other worktrees change this file or folder (repeatable)
  codehealth --json ...           print JSON instead

Settings: an optional .codehealth.json at the repo root, for example
  {
    "limits": { "complexity": 12, "functionLoc": 90 },
    "ignore": ["public/js/texts.js", "legacy/", "**/*.stories.tsx"],
    "hotspots": { "excludeTests": true },
    "architecture": { "forbidden": [{ "from": "packages/ui/", "to": "packages/app/", "message": "ui is shared" }] },
    "unused": { "entries": ["src/worker.ts"] }
  }
ignore applies to every check except reviewing named files; a file you name yourself is always reviewed.

Languages: JS/TS, Rust, Python, Go, Java and Lua. Circular imports are checked in JS/TS, Python and Lua,
where load order matters; unused exports and dependencies in JS/TS, unused definitions in the others.`;

const HELP_FLAGS = ['--help', '-h'];

const quickfixLines = (result) =>
  result.error
    ? [`${result.path}:1: error: ${result.error}`]
    : [
        `${result.path}:1: Code Health ${result.score}, ${result.loc} lines of code`,
        ...result.problems.map((p) => `${result.path}:1: ${p.category} costs ${p.penalty} in ${p.count} ${p.count === 1 ? 'place' : 'places'}. ${p.fix}`),
        ...result.review.map((f) => `${result.path}:${f.line}: [${f.category}] ${f.function ? `${f.function}: ` : ''}${f.details} (-${f.penalty})`),
      ];

const unreadableNote = ({ unreadable }) => (unreadable.length > 0 ? `, ${unreadable.length} could not be read and were NOT checked` : '');

const changeLines = (repo, report) => [
  `Quality gates: ${report.quality_gates} (${report.metadata['checked-file-count']} files vs ${report.metadata.base.slice(0, 10)}${unreadableNote(report.metadata)})`,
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

const hotspotLines = ({ repo, since, metadata, hotspots, errors }) => [
  `Hotspots since ${since} (${metadata['changed-file-count']} changed files, ${metadata['analyzed-file-count']} analyzed)`,
  ...hotspots.map((h) => `${path.join(repo, h.name)}:1: hotspot ${h.hotspot} (Code Health ${h.score}, ${h.loc} lines of code, ${h.commits} commits)`),
  ...errors.map((e) => `${path.join(repo, e.name)}:1: error: ${e.error}`),
];

const reviewHotspots = async (args, asJson) => {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { since: { type: 'string', default: DEFAULT_SINCE }, limit: { type: 'string', default: String(DEFAULT_LIMIT) } },
  });
  const report = await findHotspots(path.resolve(positionals[0] ?? '.'), { since: values.since, limit: Number(values.limit) });
  return { text: asJson ? JSON.stringify(report, null, 2) : hotspotLines(report).join('\n'), failed: false };
};

const duplicateLines = ({ repo, metadata, duplicates, errors }) => {
  const at = (place) => `${path.join(repo, place.name)}:${place.line}`;
  return [
    `Duplicates: ${metadata.total} (${metadata['checked-file-count']} files checked against ${metadata['compared-file-count']})`,
    ...duplicates.flatMap((d) => [
      `${at(d)}: lines ${d.line}-${d.endLine} also in ${d.copies.length} other file${d.copies.length > 1 ? 's' : ''} (${d.tokens} tokens)`,
      ...d.copies.map((copy) => `${at(copy)}:   copy, lines ${copy.line}-${copy.endLine}`),
    ]),
    ...errors.map((e) => `${path.join(repo, e.name)}:1: error: ${e.error}`),
  ];
};

const reviewDuplicates = async (args, asJson) => {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { changed: { type: 'boolean' }, branch: { type: 'string' }, limit: { type: 'string', default: String(DEFAULT_LIMIT) } },
  });
  const directory = path.resolve(positionals[0] ?? '.');
  const limit = Number(values.limit);
  const onlyAdded = values.changed || values.branch !== undefined;
  const report = await (onlyAdded ? findAddedDuplicates(directory, { base: values.branch, limit }) : findDuplicates(directory, { limit }));
  return { text: asJson ? JSON.stringify(report, null, 2) : duplicateLines(report).join('\n'), failed: false };
};

const findingLines = ({ repo, findings, errors }, summary) => [
  summary,
  ...findings.map((f) => `${path.join(repo, f.name)}:${f.line}: [${f.rule}] ${f.details}`),
  ...errors.map((e) => `${path.join(repo, e.name)}:1: error: ${e.error}`),
];

const architectureLines = (report) =>
  findingLines(report, `Architecture: ${report.metadata.total} problems (${report.metadata['checked-import-count']} imports checked in ${report.metadata['file-count']} files)`);

const unusedLines = (report) => findingLines(report, `Unused: ${report.metadata.total} (${report.metadata['file-count']} files read, ${report.metadata['entry-count']} entry points)`);

// A folder check only informs; a check of added code fails when it finds something.
const reviewScope = ({ checkAll, checkAdded, toLines }) => async (args, asJson) => {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { changed: { type: 'boolean' }, branch: { type: 'string' } } });
  const directory = path.resolve(positionals[0] ?? '.');
  const onlyAdded = Boolean(values.changed) || values.branch !== undefined;
  const report = await (onlyAdded ? checkAdded(directory, { base: values.branch }) : checkAll(directory));
  return { text: asJson ? JSON.stringify(report, null, 2) : toLines(report).join('\n'), failed: onlyAdded && report.metadata.total > 0 };
};

const overlapPairLines = ({ worktrees, stacked, files, conflicts }) => {
  const [a, b] = worktrees.map((folder) => path.basename(folder));
  const relation = stacked ? `, stacked: ${path.basename(stacked.top)} is built on ${path.basename(stacked.base)}` : '';
  return [
    `${a} + ${b}: ${files.length} shared files, ${conflicts.length} likely conflicts${relation}`,
    ...conflicts.map((file) => `  conflict  ${file}`),
    ...files.filter((file) => !conflicts.includes(file)).map((file) => `  shared    ${file}`),
  ];
};

const worktreeLine = (w) => `  ${path.basename(w.path)}: ${w['changed-file-count']} files, last change ${w['last-change']}${w.uncommitted ? ', uncommitted changes' : ''} [${w.branch}]`;

const touchingLines = (touching) => [
  `Overlap: ${touching.length} other worktrees change these files`,
  ...touching.flatMap((w) => [worktreeLine(w), ...w.files.map((file) => `    ${file}`)]),
];

const allPairLines = ({ base, metadata, worktrees, pairs }) => [
  `Overlap: ${pairs.length} pairs (${metadata['active-count']} of ${metadata['worktree-count']} worktrees have work that is not in ${base})`,
  ...worktrees.map(worktreeLine),
  ...pairs.flatMap((pair) => ['', ...overlapPairLines(pair)]),
];

const overlapLines = (report) => [
  ...(report.touching ? touchingLines(report.touching) : allPairLines(report)),
  ...report.errors.map((e) => `${e.path}: NOT checked: ${e.error}`),
];

const reviewOverlap = (args, asJson) => {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { base: { type: 'string' }, file: { type: 'string', multiple: true } } });
  const report = findOverlap(path.resolve(positionals[0] ?? '.'), { base: values.base, files: values.file });
  return { text: asJson ? JSON.stringify(report, null, 2) : overlapLines(report).join('\n'), failed: false };
};

const reviewPr = async (args, asJson) => {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { base: { type: 'string' } } });
  if (positionals.length !== 1) throw new Error('name one branch, as in: codehealth --pr feature/search');
  const report = await reviewPullRequest(path.resolve('.'), positionals[0], { base: values.base });
  const failed = [report.worse, report.duplicates, report.unused, report.architecture, report.errors].some((list) => list.length > 0);
  return { text: asJson ? JSON.stringify(report, null, 2) : pullRequestLines(report).join('\n'), failed };
};

const COMMANDS = new Map([
  ['--pr', reviewPr],
  ['--overlap', reviewOverlap],
  ['--hotspots', reviewHotspots],
  ['--duplicates', reviewDuplicates],
  ['--architecture', reviewScope({ checkAll: checkArchitecture, checkAdded: checkAddedArchitecture, toLines: architectureLines })],
  ['--unused', reviewScope({ checkAll: findUnused, checkAdded: findAddedUnused, toLines: unusedLines })],
]);

const main = async (argv) => {
  const asJson = argv.includes('--json');
  const args = argv.filter((a) => a !== '--json');
  if (HELP_FLAGS.includes(args[0] ?? '--help')) return { text: USAGE, failed: args.length === 0 };
  if (args[0] === '--changed' || args[0] === '--branch') return reviewChanges(args, asJson);
  const command = COMMANDS.get(args[0]);
  if (command) return command(args.slice(1), asJson);
  return { text: await reviewFiles(args, asJson), failed: false };
};

try {
  const { text, failed } = await main(process.argv.slice(2));
  console.log(text);
  process.exitCode = failed ? 1 : 0;
} catch (error) {
  console.error(`codehealth: ${error.message}`);
  process.exitCode = 2;
}
