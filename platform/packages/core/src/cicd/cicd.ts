import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { Project } from '../config/project.js';
import type { ArtifactEntry, ArtifactsReport } from '../generate/output.js';
import type { ArtifactVersion } from '../modules/types.js';
import { fail } from '../util/errors.js';

/**
 * What apifirst needs from eagerminds/ci-cd, the CI/CD that builds, tests, packages and publishes
 * the generated libraries: the .tool-versions from which it chooses the runner image of a library
 * (image auto), that image for apifirst build and install, and the manifest of the projects of its
 * reusable workflow projects.yml.
 */

/** Runtimes of a toolchain, in the order ci-cd prefers them, with their name in .tool-versions. */
const RUNTIMES = [
  { key: 'java', tool: 'java', tech: 'java', digits: 1 },
  { key: 'dotnet', tool: 'dotnet', tech: 'dotnet', digits: 2 },
  { key: 'swift', tool: 'swift', tech: 'swift', digits: 2 },
  { key: 'node', tool: 'nodejs', tech: 'node', digits: 1 },
  { key: 'php', tool: 'php', tech: 'php', digits: 2 },
  { key: 'python', tool: 'python', tech: 'python', digits: 2 },
] as const;

/** The version of a runtime without ranges: ">=26" -> "26", "temurin-25.0.1+8" -> "25.0.1+8". */
function exactVersion(version: string): string | undefined {
  return /(\d+(?:\.\d+)*(?:[+-][0-9A-Za-z.+-]*)?)/.exec(version)?.[1];
}

/** The .tool-versions of a library (asdf/mise format) for its toolchain, or undefined without a runtime. */
export function toolVersions(toolchain: Record<string, string>): string | undefined {
  const lines = RUNTIMES.flatMap(({ key, tool }) => {
    const version = toolchain[key] === undefined ? undefined : exactVersion(toolchain[key]!);
    return version ? [`${tool} ${version}`] : [];
  });
  return lines.length > 0 ? `${lines.join('\n')}\n` : undefined;
}

/** The ci-cd image of a toolchain, as image auto chooses it: "java:25", "php:8.5", "node:26". */
export function runnerToolchain(toolchain: Record<string, string>): string {
  for (const { key, tech, digits } of RUNTIMES) {
    const version = toolchain[key] === undefined ? undefined : exactVersion(toolchain[key]!);
    if (!version) continue;
    const parts = version.split(/[.+-]/);
    if (parts.length < digits) fail(`The ${key} version "${toolchain[key]}" needs ${digits} numbers to choose the ci-cd image.`);
    return `${tech}:${parts.slice(0, digits).join('.')}`;
  }
  return 'base';
}

/**
 * The reference of a ci-cd runner image. APIFIRST_CICD_REGISTRY (default ghcr.io/eagerminds) and
 * APIFIRST_CICD_VERSION (default 1, the latest ci-cd 1.x; e.g. 1.1.0 or dev) choose it.
 */
export function runnerImage(toolchain: Record<string, string>, env: NodeJS.ProcessEnv = process.env): string {
  const registry = env.APIFIRST_CICD_REGISTRY ?? 'ghcr.io/eagerminds';
  const version = env.APIFIRST_CICD_VERSION ?? '1';
  const [tech, tag] = runnerToolchain(toolchain).split(':');
  return `${registry}/cicd-${tech}:${tag ? `${tag}-` : ''}${version}`;
}

/** Dependency caches of the runner images (those of the cicd action), kept in named volumes. */
export const RUNNER_CACHES = ['/root/.m2', '/root/.npm', '/root/.cache/composer', '/root/.cache/org.swift.swiftpm', '/root/.cache/pip', '/root/.nuget/packages'];

/** One project of the manifest of projects.yml. */
export interface CicdProject {
  name: string;
  dir: string;
  version: string;
  publish?: false;
  env?: Record<string, string>;
}

/** The top directory of the git repository of `dir`, or `dir` when it is not in one. */
function repositoryRoot(dir: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || dir;
  } catch {
    return dir;
  }
}

/**
 * The version ci-cd builds a library with (CICD_VERSION). ci-cd takes SemVer (N.N.N[-suffix], the
 * syntax of Maven, npm, Composer and Swift too); a version in another syntax, as PEP 440
 * (1.4.0.dev3), passes as the SemVer of the build, which ci-cd writes in the syntax of the ecosystem.
 */
export function cicdVersion(version: string, build: ArtifactVersion): string {
  return /^\d+(\.\d+){0,3}(-[0-9A-Za-z][0-9A-Za-z.-]*)?$/.test(version) ? version : build.semver;
}

/**
 * The manifest of the projects for the reusable workflow projects.yml of ci-cd: one project per
 * generated library, with its directory relative to the repository, its version and its variables.
 * Documentation sites are deployed, never published.
 */
export function cicdManifest(project: Project, report: ArtifactsReport): { projects: CicdProject[] } {
  const root = repositoryRoot(project.dir);
  const projects = report.artifacts.map((artifact: ArtifactEntry): CicdProject => ({
    name: artifact.target,
    dir: path.relative(root, path.join(project.dir, artifact.path)).split(path.sep).join('/') || '.',
    version: cicdVersion(artifact.version, report.version),
    ...(artifact.kind === 'docs' ? { publish: false as const } : {}),
    ...(Object.keys(artifact.env).length > 0 ? { env: artifact.env } : {}),
  }));
  return { projects };
}
