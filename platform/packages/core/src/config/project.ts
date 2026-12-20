import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Ajv } from 'ajv';
import { parse } from 'yaml';
import { fail } from '../util/errors.js';
import type { ExceptionDeclaration } from '../standards/exceptions.js';
import type { RuleSetting } from '../standards/rule.js';

export const CONFIG_FILE = 'apifirst.yaml';

export interface Versioned {
  name: string;
  version: string;
}

export interface TargetConfig {
  id: string;
  generator: string;
  /** Required unless the generator declares a default (`Generator.languageVersion`). */
  language?: Versioned;
  framework?: Versioned;
  /** Validated by the generator (`artifactSchema`); an empty block when left out. */
  artifact?: Record<string, unknown>;
  options?: Record<string, unknown>;
}

export interface ProjectConfig {
  apiVersion: 'apifirst/v1';
  project: { name: string; contract: string; initialVersion?: string; license?: string };
  standards?: { rules?: Record<string, RuleSetting>; exceptions?: ExceptionDeclaration[] };
  modules: string[];
  targets: TargetConfig[];
}

/** A contract project on disk, with the conventional locations the platform uses. */
export interface Project {
  dir: string;
  config: ProjectConfig;
  /** The apifirst.yaml file. */
  configFile: string;
  /** Root file of the modular contract. */
  contractFile: string;
  /** Snapshot of the last release: contract, public surfaces and metadata. */
  releaseDir: string;
  /** Pending change declarations, consumed by the next release. */
  changesDir: string;
  /** Default output directory for reports and generated libraries. */
  buildDir: string;
}

const schemaFile = new URL('../../../schemas/apifirst.schema.json', import.meta.url);

export function loadProject(dir: string): Project {
  const projectDir = path.resolve(dir);
  const file = path.join(projectDir, CONFIG_FILE);
  if (!existsSync(file)) fail(`No ${CONFIG_FILE} found in ${projectDir}.`);

  let config: unknown;
  try {
    config = parse(readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`Invalid YAML in ${file}: ${(error as Error).message.split('\n')[0]}`);
  }

  const validate = new Ajv({ allErrors: true }).compile(JSON.parse(readFileSync(schemaFile, 'utf8')) as object);
  if (!validate(config)) {
    const details = (validate.errors ?? []).map((error) => `  - ${error.instancePath || '/'} ${error.message}`).join('\n');
    fail(`${file} is invalid:\n${details}`);
  }
  const valid = config as ProjectConfig;

  const ids = new Set<string>();
  for (const target of valid.targets) {
    if (ids.has(target.id)) fail(`${file}: target id "${target.id}" is used more than once.`);
    ids.add(target.id);
  }

  return {
    dir: projectDir,
    config: valid,
    configFile: file,
    contractFile: path.resolve(projectDir, valid.project.contract),
    releaseDir: path.join(projectDir, 'release'),
    changesDir: path.join(projectDir, 'changes'),
    buildDir: path.join(projectDir, 'build'),
  };
}
