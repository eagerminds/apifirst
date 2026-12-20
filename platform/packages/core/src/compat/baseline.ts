import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fail } from '../util/errors.js';
import { toJsonFile } from '../util/stable.js';
import type { Surface } from './surface.js';

/**
 * The baseline is the snapshot of the last release, committed in the contract repository under
 * `release/`. Every analysis compares the working contract against it, so the result does not
 * depend on git history, on the CI provider or on how many pull requests were merged in between.
 */
export interface ReleaseInfo {
  schemaVersion: 1;
  project: string;
  version: string;
  contractDigest: string;
  /** Versions of the platform and module packs that produced the release. */
  platform: string;
  modules: Record<string, string>;
}

export interface Baseline {
  info: ReleaseInfo;
  /** Bundled contract of the release. */
  document: Record<string, unknown>;
  /** Public surface of every library of the release, by target id. */
  surfaces: Record<string, Surface>;
}

const INFO_FILE = 'release.json';
const CONTRACT_FILE = 'openapi.json';
const SURFACES_DIR = 'surfaces';

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`Cannot read ${file}: ${(error as Error).message}`);
  }
}

export function loadBaseline(releaseDir: string): Baseline | undefined {
  const infoFile = path.join(releaseDir, INFO_FILE);
  if (!existsSync(infoFile)) return undefined;
  const info = readJson(infoFile) as ReleaseInfo;
  const document = readJson(path.join(releaseDir, CONTRACT_FILE)) as Record<string, unknown>;
  const surfaces: Record<string, Surface> = {};
  const surfacesDir = path.join(releaseDir, SURFACES_DIR);
  if (existsSync(surfacesDir)) {
    for (const name of readdirSync(surfacesDir).sort()) {
      if (!name.endsWith('.json')) continue;
      const surface = readJson(path.join(surfacesDir, name)) as Surface;
      surfaces[surface.target] = surface;
    }
  }
  return { info, document, surfaces };
}

export function writeBaseline(releaseDir: string, baseline: Baseline): void {
  const surfacesDir = path.join(releaseDir, SURFACES_DIR);
  rmSync(surfacesDir, { recursive: true, force: true });
  mkdirSync(surfacesDir, { recursive: true });
  writeFileSync(path.join(releaseDir, INFO_FILE), toJsonFile(baseline.info));
  writeFileSync(path.join(releaseDir, CONTRACT_FILE), toJsonFile(baseline.document));
  for (const [target, surface] of Object.entries(baseline.surfaces)) {
    writeFileSync(path.join(surfacesDir, `${target}.json`), toJsonFile(surface));
  }
}
