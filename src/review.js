import { readFile } from 'node:fs/promises';
import { analyzeSource, isSupported } from './analyze.js';
import { configForFile, pathInRepo } from './config.js';
import { byCost, rankProblems } from './problems.js';
import { detectSmells, penaltyOf, scoreOf } from './smells.js';

export const reviewSource = async (text, filePath) => {
  if (!isSupported(filePath)) return { path: filePath, error: 'Unsupported file type: only JavaScript, TypeScript, Rust, Python, Go, Java and Lua files are analyzed.' };
  const analysis = await analyzeSource(text, filePath);
  if (analysis.error) return { path: filePath, error: analysis.error };
  const review = detectSmells(analysis, pathInRepo(filePath), configForFile(filePath).limits);
  return { path: filePath, score: scoreOf(review), penalty: penaltyOf(review), loc: analysis.loc, review };
};

// For reading: the costliest problems first, each kind with a suggested fix.
export const reviewFile = async (filePath) => {
  const result = await reviewSource(await readFile(filePath, 'utf8'), filePath);
  if (result.error) return result;
  const { review, ...summary } = result;
  const problems = rankProblems(review);
  return { ...summary, problems, review: byCost(review, problems) };
};
