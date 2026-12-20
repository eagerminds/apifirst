import type { Project } from '../config/project.js';
import type { Surface } from '../compat/surface.js';
import { artifactVersion } from '../compat/versioning.js';
import { canonicalDocument } from '../contract/bundle.js';
import { toolVersions } from '../cicd/cicd.js';
import { contractHistory } from '../contract/history.js';
import type { ApiModel } from '../model/types.js';
import type { LoadedModules } from '../modules/loader.js';
import { resolveTarget } from '../modules/profiles.js';
import type { ArtifactDescriptor, ArtifactVersion, GeneratorKind, PublishedContract, ResolvedTarget } from '../modules/types.js';
import { fail } from '../util/errors.js';
import { platformVersion } from '../util/platform.js';
import { cloneJson, toJsonFile } from '../util/stable.js';

export interface GeneratedLibrary {
  target: ResolvedTarget;
  kind: GeneratorKind;
  generator: { id: string; module: string; moduleVersion: string };
  /** Library files by relative path, sorted. */
  files: Map<string, string>;
  surface: Surface;
  artifact: ArtifactDescriptor;
  /** What the generator could not do as the contract says. */
  warnings: string[];
}

export interface GenerateInput {
  project: Project;
  model: ApiModel;
  /** The bundled contract the model was built from (`LoadedContract.bundle.document`). */
  document: Record<string, unknown>;
  contractDigest: string;
  modules: LoadedModules;
  version: ArtifactVersion;
  /** Restrict generation to these target ids. */
  targets?: string[];
  /** Restrict generation to servers or clients. */
  kind?: 'server' | 'client';
  /**
   * The published versions of the contract, for `context.releases()`. By default they are read from
   * the git tags of the repository of the project (`contractHistory`), once and only if a generator
   * asks for them.
   */
  releases?: () => Promise<{ releases: PublishedContract[]; warnings: string[] }>;
}

/**
 * The bundled contract published with the libraries of a version: self-contained, in canonical form
 * and with `info.version` set to that version. `apifirst generate` writes it next to the libraries
 * (`openapi.json`) and every generator receives it in `context.contract.openapi`, so a library that
 * ships it carries exactly the contract of its version.
 */
export function publishedContract(document: Record<string, unknown>, version: ArtifactVersion): string {
  const published = cloneJson(canonicalDocument(document)) as { info?: Record<string, unknown> };
  published.info = { ...published.info, version: version.semver };
  return toJsonFile(canonicalDocument(published));
}

/**
 * The published versions of the contract of `project`: the contract of each release tag `v<semver>`
 * of its repository, published like the current one (the documentation portal of the API and the
 * common portal of several APIs). Oldest first; `warnings` say which tags were left out and why.
 */
export async function publishedReleases(project: Project): Promise<{ releases: PublishedContract[]; warnings: string[] }> {
  const { releases, warnings } = contractHistory(project);
  return { releases: releases.map((release) => ({ version: release.version, openapi: publishedContract(release.document, artifactVersion(release.version)) })), warnings };
}

function normalizePath(file: string, target: string): string {
  const normalized = file.replace(/\\/g, '/');
  if (normalized.startsWith('/') || normalized.split('/').some((segment) => segment === '..' || segment === '')) {
    fail(`Target "${target}": generator tried to write outside the library directory ("${file}").`);
  }
  return normalized;
}

/** Runs the generators of the selected targets in memory. Nothing is written to disk here. */
export async function generateLibraries(input: GenerateInput): Promise<GeneratedLibrary[]> {
  const { project, modules } = input;
  for (const id of input.targets ?? []) {
    if (!project.config.targets.some((target) => target.id === id)) {
      fail(`Unknown target "${id}". Configured targets: ${project.config.targets.map((target) => target.id).join(', ')}.`);
    }
  }

  const openapi = publishedContract(input.document, input.version);
  // The published versions of the contract: read once, and only if a generator asks for them.
  let history: Promise<{ releases: PublishedContract[]; warnings: string[] }> | undefined;
  const readHistory = () => (history ??= input.releases ? input.releases() : publishedReleases(project));
  const libraries: GeneratedLibrary[] = [];
  for (const config of project.config.targets) {
    if (input.targets && input.targets.length > 0 && !input.targets.includes(config.id)) continue;
    const { resolved, generator, module, moduleVersion } = resolveTarget(config, modules);
    if (input.kind && generator.kind !== input.kind) continue;
    if (input.model.events.length > 0 && !generator.features?.includes('events')) {
      fail(`Target "${config.id}": generator "${generator.id}" (${module}) does not generate events, and the contract declares ${input.model.events.length} (webhooks). Remove the target or use a generator that supports them.`);
    }

    const files = new Map<string, string>();
    const symbols = new Map<string, string>();
    const warnings: string[] = [];
    let artifact: ArtifactDescriptor | undefined;

    await generator.generate({
      project: project.config.project.name,
      license: project.config.project.license,
      model: input.model,
      contract: { version: input.version.base, digest: input.contractDigest, openapi },
      version: input.version,
      async releases() {
        const { releases, warnings: notes } = await readHistory();
        // Reported once per library, however many times the generator asks.
        for (const note of notes) if (!warnings.includes(note)) warnings.push(note);
        return releases.map((release) => ({ ...release }));
      },
      target: resolved,
      generator: { id: generator.id, module, moduleVersion, platformVersion: platformVersion() },
      write(file, content) {
        const key = normalizePath(file, config.id);
        if (files.has(key)) fail(`Target "${config.id}": generator wrote "${key}" twice.`);
        files.set(key, content.replace(/\r\n/g, '\n'));
      },
      symbol(key, signature) {
        const previous = symbols.get(key);
        if (previous !== undefined && previous !== signature) fail(`Target "${config.id}": symbol "${key}" declared with two signatures.`);
        symbols.set(key, signature);
      },
      artifact(descriptor) {
        if (artifact) fail(`Target "${config.id}": generator described its artifact twice.`);
        const env = descriptor.env ?? {};
        const invalid = Object.entries(env).filter(([name, value]) => !/^CICD_[A-Z0-9_]+$/.test(name) || typeof value !== 'string');
        if (invalid.length > 0) fail(`Target "${config.id}": generator "${generator.id}" gives invalid ci-cd variables (artifact.env: CICD_* names, string values): ${invalid.map(([name]) => name).join(', ')}.`);
        artifact = descriptor;
      },
      warn(message) {
        warnings.push(message);
      },
    });
    if (!artifact) fail(`Target "${config.id}": generator "${generator.id}" did not describe its artifact.`);
    // The toolchain for asdf/mise and for ci-cd, which chooses the runner image of the library from
    // it, unless the generator wrote one of its own.
    const tools = toolVersions(artifact.toolchain);
    if (tools && !files.has('.tool-versions')) files.set('.tool-versions', tools);

    libraries.push({
      target: resolved,
      kind: generator.kind,
      generator: { id: generator.id, module, moduleVersion },
      files: new Map([...files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
      artifact,
      warnings,
      surface: {
        target: config.id,
        generator: generator.id,
        profile: resolved.profile.id,
        module: { name: module, version: moduleVersion },
        artifact: { ecosystem: artifact.ecosystem, coordinates: artifact.coordinates },
        symbols: Object.fromEntries([...symbols.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
      },
    });
  }
  return libraries;
}
