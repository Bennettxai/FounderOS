import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CONTRACTS_DIR } from '../src/registry.ts';

export const CONTRACTS = DEFAULT_CONTRACTS_DIR;

/** A scratch copy of contracts/ (without the runner) that a test may break. */
export function scratchContracts(): string {
  const dir = mkdtempSync(join(tmpdir(), 'fos-contracts-'));
  cpSync(CONTRACTS, dir, { recursive: true, filter: (src) => !src.includes(`${'/'}conformance`) && !src.includes('node_modules') });
  return dir;
}

export function readJson<T = any>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

export function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
}

export const SPACE = '0193a1b2-c3d4-7e5f-8a6b-000000000100';
