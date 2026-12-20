import { appendFileSync, chownSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { RUNNER_CACHES, cicdVersion, runnerImage } from '../cicd/cicd.js';
import type { Project } from '../config/project.js';
import type { ArtifactEntry, ArtifactsReport } from '../generate/output.js';
import type { ArtifactVersion } from '../modules/types.js';
import { PlatformError, fail } from '../util/errors.js';
import { toJsonFile } from '../util/stable.js';
import { listFiles } from './files.js';
import { Docker, type Container } from './docker.js';

/** Where the library is copied in its runner container, and where `cicd install` leaves it. */
const LIBRARY_DIR = '/workspace';
const REPOSITORY_DIR = '/apifirst/repository';
const MAVEN_REPOSITORY_DIR = '/root/.m2/repository';

export const artifactsFile = (project: Project) => path.join(project.buildDir, 'apifirst', 'artifacts.json');

/** The index written by `apifirst generate`; build and install work on it. */
export function readArtifacts(project: Project): ArtifactsReport {
  const file = artifactsFile(project);
  if (!existsSync(file)) fail(`No generated libraries in ${project.dir}: run "apifirst generate" first.`);
  return JSON.parse(readFileSync(file, 'utf8')) as ArtifactsReport;
}

/** The artifacts of the given targets (all when none is given), optionally only servers or clients. */
export function selectArtifacts(report: ArtifactsReport, { targets = [], kind }: { targets?: string[]; kind?: 'server' | 'client' }): ArtifactEntry[] {
  const known = new Set(report.artifacts.map((artifact) => artifact.target));
  const unknown = targets.filter((target) => !known.has(target));
  if (unknown.length > 0) fail(`Not among the generated libraries: ${unknown.join(', ')} (generated: ${[...known].join(', ') || 'none'}). Run "apifirst generate" for them first.`);
  return report.artifacts.filter((artifact) => (targets.length === 0 || targets.includes(artifact.target)) && (!kind || artifact.kind === kind));
}

export interface LibraryBuild {
  target: string;
  ecosystem: string;
  version: string;
  status: 'passed' | 'failed';
  seconds: number;
  /** The ci-cd runner image the library was built in. */
  image: string;
  /** Log of the build, relative to the project. */
  log: string;
  /** Packaged files (build) or installed files (install), relative to the project or absolute. */
  packages: string[];
  detail?: string;
}

export interface BuildReport {
  schemaVersion: 1;
  project: string;
  version: ArtifactVersion;
  results: LibraryBuild[];
}

const quote = (text: string) => `'${text.replace(/'/g, "'\\''")}'`;

/** Runs `worker` over the items, at most `size` at a time, keeping the order of the results. */
async function pool<T, R>(items: T[], size: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(size, items.length)) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index]!);
    }
  });
  await Promise.all(lanes);
  return results;
}

/**
 * What runs in the runner container: the cicd operations, as CI/CD runs them, with the version
 * apifirst generated (CICD_VERSION) and the variables of the library. `install` installs into the
 * repositories of the container (REPOSITORY_DIR, and the Maven repository of its cache volume).
 */
export function cicdScript(artifact: Pick<ArtifactEntry, 'version' | 'env'>, mode: 'build' | 'install', build?: ArtifactVersion): { script: string; env: Record<string, string> } {
  const operations = mode === 'build' ? ['test', 'package'] : ['test', `install --repository ${REPOSITORY_DIR} --maven-repository ${MAVEN_REPOSITORY_DIR}`];
  const lines = ['set -e', ...operations.flatMap((operation) => [`echo ${quote(`== ${operation.split(' ')[0]}: cicd ${operation}`)}`, `cicd ${operation}`])];
  return { script: lines.join('\n'), env: { CICD_VERSION: build ? cicdVersion(artifact.version, build) : artifact.version, CICD_LOCAL_REPOSITORY: REPOSITORY_DIR, ...artifact.env } };
}

export interface BuildOptions {
  targets?: string[];
  kind?: 'server' | 'client';
  /** Libraries built at the same time (default 1). */
  jobs?: number;
  docker?: Docker;
  /** Called as each library finishes. */
  onResult?: (result: LibraryBuild) => void;
  /**
   * build (default): `cicd test` and `cicd package`, whose packages are copied next to the library
   * (.cicd/artifacts). install: `cicd test` and `cicd install`; what it installs is copied to
   * `installed` (repository: the files of the local repository; maven: those of the Maven one).
   */
  mode?: 'build' | 'install';
  installed?: { repository: string; maven: string };
  env?: NodeJS.ProcessEnv;
}

/**
 * Tests and packages (or installs) the generated libraries with ci-cd, each in the runner image of
 * its toolchain (ghcr.io/eagerminds/cicd-<tech>:<toolchain>-1), the same as CI/CD. Writes a log per
 * library and build/apifirst/build-report.json.
 */
export async function buildLibraries(project: Project, options: BuildOptions = {}): Promise<BuildReport> {
  const report = readArtifacts(project);
  // A documentation site is deployed, never installed.
  const artifacts = selectArtifacts(report, options).filter((artifact) => options.mode !== 'install' || artifact.kind !== 'docs');
  if (artifacts.length === 0) fail('No library to build: no generated library matches the targets and kind given.');
  const docker = options.docker ?? new Docker();
  const unavailable = await docker.unavailable();
  if (unavailable) fail(`Docker is not available: apifirst builds every library in the ci-cd image of its toolchain, so Docker is the only requirement; ${unavailable}.`);

  const logDir = path.join(project.buildDir, 'apifirst', 'build');
  mkdirSync(logDir, { recursive: true });
  const results = await pool(artifacts, options.jobs ?? 1, async (artifact) => {
    const result = await buildLibrary(project, artifact, report.version, docker, path.join(logDir, `${artifact.target}.log`), options);
    options.onResult?.(result);
    return result;
  });
  const buildReport: BuildReport = { schemaVersion: 1, project: report.project, version: report.version, results };
  writeFileSync(path.join(project.buildDir, 'apifirst', 'build-report.json'), toJsonFile(buildReport));
  return buildReport;
}

/** The directory of a Maven artifact in a Maven repository. */
export function mavenPath(coordinates: Record<string, string>, version: string): string {
  return [...(coordinates.groupId ?? '').split('.'), coordinates.artifactId ?? '', version].join('/');
}

/** Creates `dir` and its missing parents; returns the directories it created, outermost first. */
function createDirectories(dir: string): string[] {
  const missing: string[] = [];
  for (let current = dir; !existsSync(current); current = path.dirname(current)) missing.unshift(current);
  mkdirSync(dir, { recursive: true });
  return missing;
}

/**
 * Files apifirst writes to the repositories of the machine take the owner of the repository: when
 * apifirst runs as root in the container of the project, with the repositories of the machine
 * mounted, nothing becomes owned by root. The owner is that of the nearest directory not owned by
 * root, or that of the project (mounted from the same machine).
 */
function ownLike(paths: string[], dir: string, reference: string): void {
  if (process.getuid?.() !== 0 || paths.length === 0) return;
  let owner: { uid: number; gid: number } | undefined;
  for (let current = dir; !owner; current = path.dirname(current)) {
    const stats = statSync(current, { throwIfNoEntry: false });
    if (stats && stats.uid !== 0) owner = stats;
    if (path.dirname(current) === current) break;
  }
  owner ??= statSync(reference, { throwIfNoEntry: false });
  if (!owner || owner.uid === 0) return;
  for (const file of paths) {
    chownSync(file, owner.uid, owner.gid);
    // The directories of the files that copyOut created.
    for (let parent = path.dirname(file); parent.startsWith(dir) && statSync(parent).uid === 0; parent = path.dirname(parent)) chownSync(parent, owner.uid, owner.gid);
  }
}

async function buildLibrary(project: Project, artifact: ArtifactEntry, version: ArtifactVersion, docker: Docker, logFile: string, options: BuildOptions): Promise<LibraryBuild> {
  const started = Date.now();
  const mode = options.mode ?? 'build';
  const dir = path.join(project.dir, artifact.path);
  const image = runnerImage(artifact.toolchain, options.env);
  const relative = (file: string) => path.relative(project.dir, file).split(path.sep).join('/');
  writeFileSync(logFile, '');
  const log = (text: string) => appendFileSync(logFile, text);
  const result = (status: LibraryBuild['status'], packages: string[], detail?: string): LibraryBuild => ({
    target: artifact.target,
    ecosystem: artifact.ecosystem,
    version: artifact.version,
    status,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    image,
    log: relative(logFile),
    packages,
    ...(detail ? { detail } : {}),
  });

  let container: Container | undefined;
  try {
    log(`$ ${image}\n`);
    container = await docker.start(image, { caches: RUNNER_CACHES });
    await container.copyIn(dir, LIBRARY_DIR, { contents: true });
    let step = 'test';
    const { script, env } = cicdScript(artifact, mode, version);
    const run = await container.run(script, {
      workdir: LIBRARY_DIR,
      env,
      onOutput: (chunk) => {
        const text = chunk.toString('utf8');
        log(text);
        for (const match of text.matchAll(/^== (\w+): /gm)) step = match[1]!;
      },
    });
    if (run.status !== 0) return result('failed', [], `"cicd ${step}" failed (log: ${relative(logFile)})`);
    if (mode === 'build') {
      const outputs = path.join(dir, '.cicd', 'artifacts');
      rmSync(outputs, { recursive: true, force: true });
      mkdirSync(path.dirname(outputs), { recursive: true });
      await container.copyOut(`${LIBRARY_DIR}/.cicd/artifacts`, outputs);
      return result('passed', listFiles(outputs).map((file) => relative(path.join(outputs, file))));
    }
    // install: what cicd installed, copied to the repositories of this machine.
    const installed = options.installed!;
    const [from, to] =
      artifact.ecosystem === 'maven'
        ? [`${MAVEN_REPOSITORY_DIR}/${mavenPath(artifact.coordinates, artifact.version)}`, path.join(installed.maven, mavenPath(artifact.coordinates, artifact.version))]
        : [REPOSITORY_DIR, installed.repository];
    const listing = await container.run(`cd ${quote(from)} && find . -type f`);
    if (listing.status !== 0) return result('failed', [], `cicd install left nothing in ${from} (log: ${relative(logFile)})`);
    const files = listing.stdout.split('\n').map((line) => line.trim().replace(/^\.\//, '')).filter(Boolean).sort().map((file) => path.join(to, file));
    const created = createDirectories(to);
    await container.copyOut(from, to, { contents: true });
    ownLike([...created, ...files], to, project.dir);
    return result('passed', files);
  } catch (error) {
    if (!(error instanceof PlatformError)) throw error;
    log(`\napifirst: ${error.message}\n`);
    return result('failed', [], `${error.message} (log: ${relative(logFile)})`);
  } finally {
    await container?.remove();
  }
}
