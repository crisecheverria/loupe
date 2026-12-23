import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

// Data behind "Code for Machines, Not Just Humans" (arXiv 2601.02200): Python files with
// their CodeScene score, and whether an AI refactoring of each still passed its tests. It has
// no licence, so it is downloaded when needed and kept outside this repository. Only the
// download uses the network; the code in it is parsed, never run.
const COMMIT = 'c7e7afd437cfaecb282b9e7c366ed1dbae06ca2d';
const SOURCE = `https://raw.githubusercontent.com/codescene-research/ai-friendliness-forge-2026/${COMMIT}/results`;
const CACHE = path.join(homedir(), '.cache', 'local-codehealth', COMMIT);

const download = async (name) => {
  const response = await fetch(`${SOURCE}/${name}`);
  if (!response.ok) throw new Error(`could not download ${name}: HTTP ${response.status}`);
  const file = path.join(CACHE, name);
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(`${file}.part`, await response.text());
  renameSync(`${file}.part`, file);
};

const parseSmells = (value) => (typeof value === 'string' ? JSON.parse(value.replaceAll("'", '"')) : value ?? []);

const toSample = (row) => ({
  code: row.task,
  refactored: row['ref-task'],
  score: Number(row['task-score']),
  refactoredScore: Number(row['ref-score']),
  smells: parseSmells(row.smells).map((smell) => ({ category: smell['code-smell'], function: smell.title?.split('.').at(-1) })),
  passed: row.status === 'passed-tests',
});

export const loadSamples = async (model) => {
  const name = `${model}_tested.jsonl`;
  if (!existsSync(path.join(CACHE, name))) await download(name);
  return readFileSync(path.join(CACHE, name), 'utf8').split('\n').filter(Boolean).map((line) => toSample(JSON.parse(line)));
};
