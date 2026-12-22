import { execFileSync } from 'node:child_process';
import { isSupported } from './analyze.js';

const GENERATED = /(^|\/)(node_modules|__generated__|generated|dist|build)\/|\.generated\.|\.min\.js$/;

export const git = (repo, args) =>
  execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });

export const repoRoot = (repo) => git(repo, ['rev-parse', '--show-toplevel']).trim();

export const isAnalyzable = (file) => isSupported(file) && !GENERATED.test(file);
