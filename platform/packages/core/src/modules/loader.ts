import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isObject } from '../util/stable.js';
import { fail } from '../util/errors.js';
import type { Rule } from '../standards/rule.js';
import { MODULE_API_VERSION, type Generator, type ModulePack } from './types.js';

export interface LoadedGenerator {
  generator: Generator;
  module: string;
  moduleVersion: string;
}

export interface LoadedModules {
  /** Module pack name -> version, as installed. */
  packs: Record<string, string>;
  generators: Map<string, LoadedGenerator>;
  rules: Rule[];
}

interface PackageInfo {
  name: string;
  version: string;
}

function readPackage(file: string): PackageInfo | undefined {
  try {
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (isObject(data) && typeof data.name === 'string') {
      return { name: data.name, version: typeof data.version === 'string' ? data.version : '0.0.0' };
    }
  } catch {
    // not a package manifest
  }
  return undefined;
}

/** Finds the package.json owning `file` by walking up the directory tree. */
function owningPackage(file: string): PackageInfo | undefined {
  let dir = path.dirname(file);
  for (;;) {
    const info = readPackage(path.join(dir, 'package.json'));
    if (info) return info;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function resolveEntry(specifier: string, projectDir: string): string {
  const require = createRequire(path.join(projectDir, 'package.json'));
  const isPath = specifier.startsWith('.') || path.isAbsolute(specifier);
  try {
    if (!isPath) return require.resolve(specifier);
    const target = path.resolve(projectDir, specifier);
    if (existsSync(target) && statSync(target).isFile()) return target;
    return require.resolve(target);
  } catch {
    fail(
      isPath
        ? `Module "${specifier}" not found (resolved from ${projectDir}).`
        : `Module package "${specifier}" is not installed in ${projectDir}. Add it to the project's package.json and install dependencies.`,
    );
  }
}

/** Loads the module packs enabled by a project, in the order they are listed. */
export async function loadModules(specifiers: string[], projectDir: string): Promise<LoadedModules> {
  const loaded: LoadedModules = { packs: {}, generators: new Map(), rules: [] };

  for (const specifier of specifiers) {
    const entry = resolveEntry(specifier, projectDir);
    const info = owningPackage(entry) ?? { name: specifier, version: '0.0.0' };
    const imported = (await import(pathToFileURL(entry).href)) as { default?: unknown };
    const pack = imported.default as ModulePack | undefined;

    if (!isObject(pack) || typeof pack.apiVersion !== 'number') {
      fail(`Module "${specifier}" must default-export a module pack ({ apiVersion, generators, rules }).`);
    }
    if (pack.apiVersion !== MODULE_API_VERSION) {
      fail(`Module "${info.name}@${info.version}" targets module API v${pack.apiVersion}, but this platform provides v${MODULE_API_VERSION}.`);
    }

    loaded.packs[info.name] = info.version;
    for (const generator of pack.generators ?? []) {
      const previous = loaded.generators.get(generator.id);
      if (previous) fail(`Generator id "${generator.id}" is provided by both "${previous.module}" and "${info.name}".`);
      loaded.generators.set(generator.id, { generator, module: info.name, moduleVersion: info.version });
    }
    for (const rule of pack.rules ?? []) {
      if (loaded.rules.some((existing) => existing.id === rule.id)) fail(`Rule id "${rule.id}" is defined twice (module "${info.name}").`);
      loaded.rules.push(rule);
    }
  }
  return loaded;
}
