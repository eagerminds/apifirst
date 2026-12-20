import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { buildLibraries, cicdScript, mavenPath } from '../src/build/build.js';
import { Docker, cacheVolume, type Exec, type ExecOptions } from '../src/build/docker.js';
import { matchFiles } from '../src/build/files.js';
import { cicdManifest, cicdVersion, runnerImage, runnerToolchain, toolVersions } from '../src/cicd/cicd.js';
import { loadProject } from '../src/config/project.js';
import type { ArtifactsReport } from '../src/generate/output.js';
import { installedLibrary } from '../src/install/install.js';
import { cli, fixtureProject } from './support/project.js';
import { tempDir } from './support/fixture.js';

const IMAGE = 'ghcr.io/eagerminds/cicd-node:26-1';

/**
 * A docker CLI that records its calls; `script` answers the cicd script that runs in the container
 * (its output goes to onOutput, the way docker exec streams it).
 */
function fakeDocker(script: (options: ExecOptions) => { status: number; output: string } = () => ({ status: 0, output: '== test: cicd test\n== package: cicd package\n' })) {
  const calls: string[][] = [];
  const envs: Array<NodeJS.ProcessEnv | undefined> = [];
  const exec: Exec = async (command, args, options = {}) => {
    calls.push([command, ...args]);
    envs.push(options.env);
    const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
    if (args[0] === 'create') return ok('container-7\n');
    if (args[0] === 'exec' && args.at(-1)?.startsWith('set -e')) {
      const { status, output } = script(options);
      options.onOutput?.(Buffer.from(output));
      return { status, stdout: output, stderr: '' };
    }
    if (args[0] === 'exec' && args.at(-1)?.includes('find . -type f')) return ok('./npm/library-summary-1.0.0.tgz\n');
    return ok();
  };
  return { calls, envs, docker: new Docker(exec, {}) };
}

async function generated(): Promise<string> {
  const dir = fixtureProject();
  const result = await cli(dir, 'generate');
  assert.equal(result.code, 0, result.err);
  return dir;
}

test('each library is tested and packaged with ci-cd in the runner image of its toolchain, copied in and out without bind mounts', async () => {
  const dir = await generated();
  const { calls, envs, docker } = fakeDocker();
  const report = await buildLibraries(loadProject(dir), { docker, env: {} });
  assert.deepEqual(report.results.map((result) => [result.target, result.status, result.image]), [['summary', 'passed', IMAGE]]);
  assert.deepEqual(calls.slice(0, 2).map((call) => call.slice(1, 3).join(' ')), ['version --format', 'create --add-host']);
  const create = calls[1]!;
  assert.ok(create.includes(IMAGE));
  assert.ok(create.includes(`${cacheVolume('/root/.m2')}:/root/.m2`) && create.includes(`${cacheVolume('/root/.npm')}:/root/.npm`), 'the dependency caches of the cicd action, in volumes');
  assert.ok(calls.some((call) => call[1] === 'cp' && call[2] === `${path.join(dir, 'build/generated/summary')}/.` && call[3] === 'container-7:/workspace'));
  const run = calls.findIndex((call) => call[1] === 'exec' && call.at(-1)?.startsWith('set -e'));
  assert.ok(calls[run]!.includes('/workspace'));
  assert.equal(calls[run]!.at(-1), "set -e\necho '== test: cicd test'\ncicd test\necho '== package: cicd package'\ncicd package");
  assert.deepEqual(['CICD_VERSION', 'CICD_NODE_PUBLISH_DIR'].map((name) => [calls[run]!.includes(name), envs[run]?.[name]]), [[true, '1.0.0'], [true, 'out']], 'the version of apifirst and the variables of the library, by name');
  assert.ok(calls.some((call) => call[1] === 'cp' && call[2] === 'container-7:/workspace/.cicd/artifacts' && call[3] === path.join(dir, 'build/generated/summary/.cicd/artifacts')), 'the packages of cicd come back');
  assert.deepEqual(calls.at(-1), ['docker', 'rm', '-f', 'container-7'], 'the container is always removed');
  assert.match(readFileSync(path.join(dir, 'build/apifirst/build/summary.log'), 'utf8'), /== test: cicd test/);
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'build/apifirst/build-report.json'), 'utf8')).results[0].status, 'passed');
});

test('install runs cicd install and copies what it installed to the local repositories', async () => {
  const dir = await generated();
  const { calls, docker } = fakeDocker(() => ({ status: 0, output: '== test: cicd test\n== install: cicd install\n' }));
  const repository = path.join(dir, 'local');
  const [result] = (await buildLibraries(loadProject(dir), { docker, env: {}, mode: 'install', installed: { repository, maven: path.join(dir, 'm2') } })).results;
  assert.equal(result!.status, 'passed', result!.detail);
  assert.deepEqual(result!.packages, [path.join(repository, 'npm/library-summary-1.0.0.tgz')]);
  assert.match(calls.find((call) => call.at(-1)?.startsWith('set -e'))!.at(-1)!, /\ncicd install --repository \/apifirst\/repository --maven-repository \/root\/.m2\/repository$/);
  assert.ok(calls.some((call) => call[1] === 'cp' && call[2] === 'container-7:/apifirst/repository/.' && call[3] === repository));
});

test('a failing operation fails its library, with the operation and the log', async () => {
  const dir = await generated();
  const { calls, docker } = fakeDocker(() => ({ status: 1, output: '== test: cicd test\n1 test failed\n' }));
  const [result] = (await buildLibraries(loadProject(dir), { docker, env: {} })).results;
  assert.equal(result!.status, 'failed');
  assert.equal(result!.detail, '"cicd test" failed (log: build/apifirst/build/summary.log)');
  assert.deepEqual(result!.packages, []);
  assert.deepEqual(calls.at(-1), ['docker', 'rm', '-f', 'container-7']);
});

test('without Docker or generated libraries there is nothing to build, and apifirst says why', async () => {
  const docker = new Docker(async () => ({ status: 1, stdout: '', stderr: 'Client: Docker Engine\nCannot connect to the Docker daemon at unix:///var/run/docker.sock\n' }), {});
  await assert.rejects(
    buildLibraries(loadProject(await generated()), { docker }),
    /Docker is not available: apifirst builds every library in the ci-cd image of its toolchain, so Docker is the only requirement; the Docker engine does not answer \(Cannot connect to the Docker daemon at unix:\/\/\/var\/run\/docker.sock\)\. Start Docker/,
  );
  await assert.rejects(buildLibraries(loadProject(fixtureProject()), { docker: fakeDocker().docker }), /run "?apifirst generate"? first/);
  await assert.rejects(buildLibraries(loadProject(await generated()), { docker: fakeDocker().docker, targets: ['missing'] }), /Not among the generated libraries: missing \(generated: summary\)/);
  const denied = new Docker(async (_command, args) => (args[0] === 'create' ? { status: 1, stdout: '', stderr: 'Error response from daemon: denied' } : { status: 0, stdout: '', stderr: '' }), {});
  const [result] = (await buildLibraries(loadProject(await generated()), { docker: denied, env: {} })).results;
  assert.match(result!.detail!, /docker login ghcr\.io/);
});

test('the toolchain of a library gives its .tool-versions and its ci-cd image, as image auto of ci-cd', () => {
  assert.equal(toolVersions({ java: '25', maven: '>=3.9' }), 'java 25\n');
  assert.equal(toolVersions({ node: '26.15.0', typescript: '7.0' }), 'nodejs 26.15.0\n');
  assert.equal(toolVersions({ php: '8.5', composer: '>=2' }), 'php 8.5\n');
  assert.equal(toolVersions({ maven: '3.9' }), undefined);
  assert.equal(runnerToolchain({ java: '8' }), 'java:8');
  assert.equal(runnerToolchain({ node: '>=26' }), 'node:26');
  assert.equal(runnerToolchain({ swift: '6.4' }), 'swift:6.4');
  assert.equal(runnerToolchain({}), 'base');
  assert.throws(() => runnerToolchain({ php: '8' }), /needs 2 numbers/);
  assert.equal(runnerImage({ php: '8.5' }, {}), 'ghcr.io/eagerminds/cicd-php:8.5-1');
  assert.equal(runnerImage({ php: '8.5' }, { APIFIRST_CICD_VERSION: '1.1.0', APIFIRST_CICD_REGISTRY: 'registry.local/ci' }), 'registry.local/ci/cicd-php:8.5-1.1.0');
  assert.equal(runnerImage({}, {}), 'ghcr.io/eagerminds/cicd-base:1');
  assert.equal(cicdScript({ version: '2.0.0-SNAPSHOT', env: {} }, 'build').env.CICD_VERSION, '2.0.0-SNAPSHOT');
  const build = { semver: '2.0.0-dev.local', base: '2.0.0', prerelease: 'dev.local' };
  assert.equal(cicdScript({ version: '2.0.0.dev0', env: {} }, 'install', build).env.CICD_VERSION, '2.0.0-dev.local', 'PEP 440: the SemVer of the build');
  assert.deepEqual(['2.0.0-SNAPSHOT', '2.0.0-dev', '2.0.0', '2.0.0.dev0', '2.0.0rc1'].map((version) => cicdVersion(version, build)), ['2.0.0-SNAPSHOT', '2.0.0-dev', '2.0.0', '2.0.0-dev.local', '2.0.0-dev.local']);
  assert.equal(mavenPath({ groupId: 'tech.eagerminds.orders', artifactId: 'orders-api-client' }, '1.0.0'), 'tech/eagerminds/orders/orders-api-client/1.0.0');
});

test('the manifest of projects.yml has the directories relative to the git repository; documentation is never published', async () => {
  // The contract project in the directory "contract" of a git repository.
  const repository = tempDir();
  execFileSync('git', ['init', '-q', repository]);
  const dir = path.join(repository, 'contract');
  renameSync(await generated(), dir);
  const report = JSON.parse(readFileSync(path.join(dir, 'build/apifirst/artifacts.json'), 'utf8')) as ArtifactsReport;
  const docs = { ...report.artifacts[0]!, target: 'docs', kind: 'docs' as const, path: 'build/generated/docs', env: {} };
  assert.deepEqual(cicdManifest(loadProject(dir), { ...report, artifacts: [...report.artifacts, docs] }), {
    projects: [
      { name: 'summary', dir: 'contract/build/generated/summary', version: '1.0.0', env: { CICD_NODE_PUBLISH_DIR: 'out' } },
      { name: 'docs', dir: 'contract/build/generated/docs', version: '1.0.0', publish: false },
    ],
  });
});

test('installed libraries say how an application uses them', () => {
  const repositories = { maven: '/m2', local: '/local' };
  const base = { target: 't', kind: 'client' as const, path: 'x', language: { name: 'x', version: '1' }, generator: { id: 'g', module: 'm', moduleVersion: '1', profile: 'p', platformVersion: '3' }, toolchain: {}, env: {}, digest: 'd' };
  const maven = installedLibrary({ ...base, ecosystem: 'maven', coordinates: { groupId: 'tech.eagerminds', artifactId: 'a' }, version: '1.0.0-SNAPSHOT' }, [], repositories);
  assert.deepEqual([maven.location, maven.usage], ['/m2/tech/eagerminds/a/1.0.0-SNAPSHOT', ['Maven/Gradle: tech.eagerminds:a:1.0.0-SNAPSHOT (no repository to add: it is in the local Maven repository)']]);
  const npm = installedLibrary({ ...base, ecosystem: 'npm', coordinates: { name: '@eagerminds/a' }, version: '1.0.0-dev.local' }, ['/local/npm/eagerminds-a-1.0.0-dev.local.tgz'], repositories, (file) => file.replace('/local', '~/.apifirst/repository'));
  assert.deepEqual(npm.usage, ['npm install ~/.apifirst/repository/npm/eagerminds-a-1.0.0-dev.local.tgz']);
  const swift = installedLibrary({ ...base, ecosystem: 'swift', coordinates: { scope: 'eagerminds', name: 'a' }, version: '1.0.0' }, ['/local/swift/a/1.0.0/a/Package.swift', '/local/swift/a/1.0.0/a/Sources/A/A.swift'], repositories);
  assert.deepEqual([swift.location, swift.usage], ['/local/swift/a/1.0.0/a', ['Package.swift: .package(path: "/local/swift/a/1.0.0/a")']]);
  const python = installedLibrary({ ...base, ecosystem: 'pypi', coordinates: { name: 'a' }, version: '1.0.0' }, ['/local/python/a-1.0.0-py3-none-any.whl', '/local/python/a-1.0.0.tar.gz'], repositories);
  assert.deepEqual([python.location, python.usage], ['/local/python', ['a-1.0.0-py3-none-any.whl, a-1.0.0.tar.gz in /local/python']], 'where cicd install left them');
});

test('package outputs are glob patterns relative to the library', () => {
  const dir = tempDir({ 'pom.xml': '', 'target/a.jar': '', 'target/classes/A.class': '', 'dist/x/y.zip': '', 'b.tgz': '' });
  assert.deepEqual(matchFiles(dir, ['pom.xml', 'target/*.jar']).map((file) => path.relative(dir, file)), ['pom.xml', path.join('target', 'a.jar')]);
  assert.deepEqual(matchFiles(dir, ['dist/**/*.zip', '*.tgz']).map((file) => path.relative(dir, file)), ['b.tgz', path.join('dist', 'x', 'y.zip')]);
  assert.deepEqual(matchFiles(path.join(dir, 'missing'), ['*.tgz']), []);
});
