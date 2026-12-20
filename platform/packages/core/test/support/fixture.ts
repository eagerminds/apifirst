import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { buildModel } from '../../src/model/build.js';
import type { ApiModel } from '../../src/model/types.js';
import { SAMPLE_CONTRACT } from '../../src/testing.js';

/** A small but representative contract: every test derives its variants from it. */
export const LIBRARY_API = SAMPLE_CONTRACT;

export type Doc = Record<string, any>;

export function libraryDocument(mutate?: (doc: Doc) => void): Doc {
  const doc = parse(LIBRARY_API) as Doc;
  mutate?.(doc);
  return doc;
}

export function libraryModel(mutate?: (doc: Doc) => void): ApiModel {
  return buildModel(libraryDocument(mutate)).model;
}

/** Writes files (relative path -> content) into a fresh temporary directory and returns it. */
export function tempDir(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'apifirst-test-'));
  writeFiles(dir, files);
  return dir;
}

export function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(dir, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}
