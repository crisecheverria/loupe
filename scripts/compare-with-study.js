// Compares this tool with CodeScene's published scores: `npm run study`, before and after
// changing a rule. `npm run study -- --save` keeps the result as the one to compare with.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { reviewSource } from '../src/review.js';
import { TOP_LEVEL } from '../src/top-level.js';
import { chanceLowerIsBroken, rankCorrelation } from './statistics.js';
import { loadSamples } from './study-data.js';

const SAVED = new URL('study-result.json', import.meta.url);
const PATH = '/nowhere/study.py';
const SMELLS = ['Bumpy Road Ahead', 'Complex Method', 'Deep, Nested Complexity', 'Complex Conditional', 'Excess Number of Function Arguments', 'Large Method'];
const NOTICEABLE = 0.005;

const round = (value) => Math.round(value * 1000) / 1000;
const share = (part, whole) => round(part.length / whole.length);

const withReviews = async (samples) => {
  const reviewed = await Promise.all(samples.map(async (sample) => ({ ...sample, own: await reviewSource(sample.code, PATH) })));
  return reviewed.filter((sample) => !sample.own.error);
};

// CodeScene reports nothing for code outside functions, so it can't confirm those findings.
const smellAgreement = (samples, category) => {
  const keys = (smells) => new Set(smells.filter((s) => s.category === category && s.function !== TOP_LEVEL).map((s) => s.function));
  const pairs = samples.map((sample) => ({ theirs: keys(sample.smells), ours: keys(sample.own.review) }));
  const theirs = pairs.flatMap((p) => [...p.theirs].map((name) => p.ours.has(name)));
  const ours = pairs.flatMap((p) => [...p.ours].map((name) => p.theirs.has(name)));
  return { [`${category}: theirs we find`]: share(theirs.filter(Boolean), theirs), [`${category}: ours they find`]: share(ours.filter(Boolean), ours) };
};

const scoreAgreement = (samples) => {
  const [theirs, ours, broken] = [samples.map((s) => s.score), samples.map((s) => s.own.score), samples.map((s) => !s.passed)];
  const unhealthy = samples.filter((s) => s.score < 9);
  return {
    'same order of files (1 is identical)': round(rankCorrelation(theirs, ours)),
    'below 9 for them, 9 or more for us': share(unhealthy.filter((s) => s.own.score >= 9), unhealthy),
    'predicts broken refactorings, ours (0.5 is chance)': round(chanceLowerIsBroken(ours, broken)),
    'predicts broken refactorings, theirs': round(chanceLowerIsBroken(theirs, broken)),
  };
};

// Of the working refactorings that changed CodeScene's score, how many changed ours the same way.
// Moving loose code into functions is worse for CodeScene, which only then sees it, and better for us.
const changeAgreement = async (samples) => {
  const working = await withReviews(samples.filter((s) => s.passed && s.refactoredScore));
  const changes = await Promise.all(working.map(async (s) => ({ theirs: s.refactoredScore - s.score, after: await reviewSource(s.refactored, PATH), before: s.own })));
  const known = changes.filter((c) => !c.after.error).map((c) => ({ theirs: c.theirs, ours: c.after.score - c.before.score }));
  const [worse, better] = [known.filter((c) => c.theirs < -NOTICEABLE), known.filter((c) => c.theirs > NOTICEABLE)];
  return {
    'got worse for them, also for us': share(worse.filter((c) => c.ours < -NOTICEABLE), worse),
    'got better for them, also for us': share(better.filter((c) => c.ours > NOTICEABLE), better),
  };
};

const [main, sonnet, claude] = await Promise.all(['qwen3', 'sonnet', 'claude'].map(loadSamples));
const samples = await withReviews(main);
const result = Object.assign(scoreAgreement(samples), await changeAgreement([...sonnet, ...claude]), ...SMELLS.map((category) => smellAgreement(samples, category)));
const saved = existsSync(SAVED) ? JSON.parse(readFileSync(SAVED, 'utf8')) : {};
console.log(`${samples.length} Python files`);
console.table(Object.fromEntries(Object.entries(result).map(([name, now]) => [name, { saved: saved[name], now }])));
if (process.argv.includes('--save')) writeFileSync(SAVED, `${JSON.stringify(result, null, 2)}\n`);
