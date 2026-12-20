import type { ApiModel } from '../model/types.js';
import type { Rule } from '../standards/rule.js';

/**
 * Module contract: everything a generator module needs to know about the platform.
 *
 * A module pack is an npm package (or a local directory) whose default export is a `ModulePack`.
 * The core only depends on this file, so languages, frameworks and profiles are added by shipping
 * or changing module packs, never by changing the core.
 */
export const MODULE_API_VERSION = 1;

export interface ModulePack {
  /** Version of this contract the pack was written against. */
  apiVersion: number;
  generators?: Generator[];
  /** Additional standards rules contributed by the pack. */
  rules?: Rule[];
}

export interface Profile<Settings = unknown> {
  id: string;
  description: string;
  /** SemVer range of supported language versions, e.g. ">=8 <11". */
  language: string;
  /** Framework line the profile targets; omitted when the profile is framework-less. */
  framework?: { name: string; versions: string };
  /** Whatever the generator needs back: feature flags, pinned dependency versions... */
  settings: Settings;
}

/**
 * Parts of a contract a generator may or may not implement, besides operations and schemas.
 * - `events`: the webhooks of the contract: a type per event, the catalog, a handler interface, a
 *   dispatcher and, in server libraries, a publisher.
 */
export type GeneratorFeature = 'events';

/**
 * What a generator produces: a server library, a client library, or the documentation of the API
 * (a site that CI/CD builds and deploys like any other frontend).
 */
export type GeneratorKind = 'server' | 'client' | 'docs';

export interface Generator<Settings = any> {
  /** Unique id referenced by `targets[].generator` in the project configuration. */
  id: string;
  kind: GeneratorKind;
  language: string;
  /**
   * Language version of the targets that leave out `language`. Only for generators whose output
   * does not depend on a language version the project chooses (a documentation site built with the
   * Node.js of the platform); the targets of any other generator must give `language`.
   */
  languageVersion?: string;
  description: string;
  /**
   * Features the generator implements. Generation fails for a contract that uses one its generator
   * lacks, instead of leaving it out of the library without notice.
   */
  features?: GeneratorFeature[];
  /** Checked in order; the first profile matching the target's language and framework wins. */
  profiles: Array<Profile<Settings>>;
  /** JSON Schema of the target's `artifact` block (library name, namespace, coordinates). */
  artifactSchema: Record<string, unknown>;
  /** JSON Schema of the target's `options` block. */
  optionsSchema?: Record<string, unknown>;
  generate(context: GenerateContext<Settings>): void | Promise<void>;
}

export interface ResolvedTarget<Settings = unknown> {
  id: string;
  language: { name: string; version: string };
  framework?: { name: string; version: string };
  profile: Profile<Settings>;
  artifact: Record<string, any>;
  options: Record<string, any>;
}

export interface ArtifactVersion {
  /** SemVer of the artifacts being generated, e.g. "1.4.0" or "1.4.0-dev.12". */
  semver: string;
  /** MAJOR.MINOR.PATCH part. */
  base: string;
  /** Prerelease identifier without the dash ("dev.12", "rc.1"), when not a release. */
  prerelease?: string;
}

/** The contract of a published version of the project, as `GenerateContext.releases()` gives it. */
export interface PublishedContract {
  /** SemVer of the release, e.g. "1.4.0" (its git tag without the "v"). */
  version: string;
  /** The bundled contract of the release, in the form of `GenerateContext.contract.openapi`. */
  openapi: string;
}

/**
 * How a generated library is versioned and built. CI/CD (eagerminds/ci-cd) builds, tests, packages
 * and publishes it with the tools of its ecosystem, in the runner image of its toolchain: apifirst
 * writes the toolchain to the .tool-versions of the library, from which ci-cd chooses that image.
 */
export interface ArtifactDescriptor {
  /**
   * Package ecosystem, which decides the registry: "maven", "composer", "npm", "swift"... A
   * documentation site, which is deployed and not published, is "static".
   */
  ecosystem: string;
  coordinates: Record<string, string>;
  /** Version in the syntax of the ecosystem (e.g. 1.4.0-SNAPSHOT for Maven). */
  version: string;
  /**
   * Tools and versions required to build the library, e.g. { java: "25", maven: ">=3.9" }. The
   * language runtime (java, node, php, swift, python, dotnet) selects the runner image of ci-cd.
   */
  toolchain: Record<string, string>;
  /**
   * Variables of the ci-cd toolkit the library needs, e.g. { CICD_NODE_PUBLISH_DIR: "dist" } for a
   * package that is built into dist/.
   */
  env?: Record<string, string>;
}

export interface GenerateContext<Settings = unknown> {
  project: string;
  /**
   * License of the generated libraries: an SPDX expression ("Apache-2.0", "MIT OR Apache-2.0") from
   * project.license, or undefined when they are proprietary.
   */
  license: string | undefined;
  model: ApiModel;
  contract: {
    version: string;
    digest: string;
    /**
     * The bundled contract as JSON text: self-contained, canonical and with `info.version` set to
     * `version.semver`, byte for byte what `apifirst generate` publishes next to the libraries.
     * Server libraries ship it as `openapi.json`, so whoever deploys one (an API gateway built from
     * the routes, a documentation portal) reads the contract of the exact version it runs.
     */
    openapi: string;
  };
  version: ArtifactVersion;
  /**
   * The contracts of the published versions of the project, oldest first: one per git tag
   * `v<semver>` of the repository of the project, read from the tree of the tag and bundled like the
   * current contract. A tag whose contract declares another `info.version` is not a release of this
   * contract (another project of the same repository) and is left out. Empty when the project is
   * not in a git repository, git is not installed or there are no such tags. Read on demand: only
   * generators that document every version (a documentation portal) call it.
   */
  releases(): Promise<PublishedContract[]>;
  target: ResolvedTarget<Settings>;
  generator: { id: string; module: string; moduleVersion: string; platformVersion: string };
  /** Adds a file to the library. Paths are relative to the library root and use "/". */
  write(path: string, content: string): void;
  /**
   * Declares a public symbol of the generated library (API method, type member, requirement...).
   * Compatibility analysis compares these between releases to find code-level breaking changes.
   * `key` identifies the symbol and should be language-neutral; `signature` is how it looks in code.
   */
  symbol(key: string, signature: string): void;
  /** Describes the library for CI/CD. Must be called exactly once. */
  artifact(descriptor: ArtifactDescriptor): void;
  /** Reports something the library cannot do as the contract says (shown by apifirst generate). */
  warn(message: string): void;
}

export function definePack(pack: ModulePack): ModulePack {
  return pack;
}
