#!/usr/bin/env node
/**
 * Installs apifirst the way a user does, from the packages it publishes, instead of the file: links
 * of this workspace:
 *
 *   1. npm pack of the six platform packages (prepack compiles them) and of the two archetypes;
 *   2. checks what each tarball contains (README, LICENSE, NOTICE, compiled code; no tests);
 *   3. creates contract projects with the archetype tarball (one per pipeline: github, none) and
 *      installs the platform tarballs in the first one;
 *   4. validates and generates every library;
 *   5. checks what CI/CD reads of each library: the version of its descriptor (pom.xml, package.json,
 *      composer.json, VERSION) is the one of artifacts.json, its .tool-versions, the manifest of
 *      projects.yml and the bundled contract of the run;
 *   6. creates a corporate API portal with the archetype of portals, lists published portals in its
 *      portal.yaml, and builds and tests its site (npm test);
 *   7. with APIFIRST_DOCKER_TESTS=1, builds one library per ecosystem and installs them in local
 *      repositories (apifirst build and install), with the ci-cd images on the Docker of the machine
 *      (APIFIRST_CICD_VERSION chooses their version).
 *
 * Usage (npm test runs it, after npm run build): node scripts/package-test.mjs
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const work = path.join(root, 'build', 'package-test');
const packs = path.join(work, 'packs');
const project = path.join(work, 'demo-api-contracts');
rmSync(work, { recursive: true, force: true });
mkdirSync(packs, { recursive: true });

const sh = (command, args, cwd) => execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const fail = (message) => {
  console.error(`  FAILED  ${message}`);
  process.exit(1);
};

// ---------------------------------------------------------------- 1. pack

sh('npm', ['pack', '--workspaces', '--pack-destination', packs, '--silent'], root);
const tarballs = Object.fromEntries(readdirSync(packs).map((file) => [file.replace(/^api-first-/, '').replace(/-\d+\.\d+\.\d+.*\.tgz$/, ''), path.join(packs, file)]));
const expected = ['core', 'java', 'php', 'swift', 'api-portal', 'typescript', 'create-api', 'create-api-portal'];
if (expected.some((name) => !tarballs[name])) fail(`expected the tarballs ${expected.join(', ')}; got ${readdirSync(packs).join(', ')}`);

// ---------------------------------------------------------------- 2. contents

const REQUIRED = {
  all: ['package.json', 'README.md', 'LICENSE', 'NOTICE'],
  core: ['bin/apifirst.js', 'schemas/apifirst.schema.json', 'dist/src/index.js', 'dist/src/sdk.js', 'dist/src/testing.js'],
  java: ['dist/src/index.js'],
  php: ['dist/src/index.js'],
  swift: ['dist/src/index.js'],
  'api-portal': ['bin/api-portal.js', 'dist/src/index.js', 'dist/src/portal.js'],
  typescript: ['dist/src/index.js'],
  'create-api-portal': ['bin/create.mjs', 'template/Dockerfile', 'template/.dockerignore', 'template/gitignore', 'template/.github/workflows/portal.yml', 'template/.github/dependabot.yml', 'template/.gitattributes', 'template/.tool-versions', 'template/portal.yaml', 'template/scripts/serve.mjs', 'template/README.md'],
  'create-api': ['bin/create.mjs', 'template/Dockerfile', 'template/.dockerignore', 'template/gitignore', 'template/.github/workflows/apifirst.yml', 'template/.github/dependabot.yml', 'template/.gitattributes', 'template/openapi/openapi.yaml'],
};
for (const [name, file] of Object.entries(tarballs)) {
  const entries = sh('tar', ['-tzf', file]).split('\n').filter(Boolean).map((entry) => entry.replace(/^package\//, ''));
  const missing = [...REQUIRED.all, ...REQUIRED[name]].filter((required) => !entries.includes(required));
  if (missing.length > 0) fail(`${path.basename(file)} lacks ${missing.join(', ')}`);
  const unwanted = entries.filter((entry) => /^(src|test|dist\/test)\/|\.tsbuildinfo$/.test(entry));
  if (unwanted.length > 0) fail(`${path.basename(file)} ships ${unwanted.slice(0, 5).join(', ')}`);
  console.log(`  PASSED  ${path.basename(file).padEnd(36)} ${entries.length} files`);
}

// ---------------------------------------------------------------- 3. install

// npm create @api-first/api, from the archetype tarball: one project per pipeline.
const create = (dir, ...args) => sh('npm', ['exec', '--yes', `--package=${tarballs['create-api']}`, '--', 'create-api', dir, ...args], work);
create(project);
create(path.join(work, 'plain-api-contracts'), '--ci', 'none');
const pipelines = {
  'demo-api-contracts': ['.github/workflows/apifirst.yml', '.github/dependabot.yml'],
  'plain-api-contracts': [],
};
for (const [dir, files] of Object.entries(pipelines)) {
  const present = ['.github/workflows/apifirst.yml', '.github/dependabot.yml'].filter((file) => existsSync(path.join(work, dir, file)));
  if (present.join() !== files.join()) fail(`${dir} has the pipeline files ${present.join(', ') || 'none'}; expected ${files.join(', ') || 'none'}`);
}
console.log('  PASSED  projects created with each pipeline: github and none');
const manifest = JSON.parse(readFileSync(path.join(project, 'package.json'), 'utf8'));
// The project asks for the published version; here that version is in the tarballs.
for (const name of Object.keys(manifest.devDependencies)) manifest.devDependencies[name] = `file:${tarballs[name.replace('@api-first/', '')]}`;
writeFileSync(path.join(project, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
sh('npm', ['install', '--no-audit', '--no-fund', '--silent'], project);
console.log(`  PASSED  ${path.basename(project)} created with the archetype and installed from the tarballs`);

// ---------------------------------------------------------------- 4. validate, generate, build

const apifirst = path.join(project, 'node_modules/.bin/apifirst');
for (const step of ['validate', 'generate']) {
  const result = spawnSync(apifirst, [step, '--project', project], { encoding: 'utf8' });
  if (result.status !== 0) fail(`apifirst ${step}:\n${result.stdout}${result.stderr}`);
}
const { artifacts } = JSON.parse(readFileSync(path.join(project, 'build/apifirst/artifacts.json'), 'utf8'));
console.log(`  PASSED  apifirst validate and generate (${artifacts.length} libraries)`);

const run = (...args) => {
  const result = spawnSync(apifirst, [...args, '--project', project], { cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.status !== 0) fail(`apifirst ${args.join(' ')}:\n${result.stdout}${result.stderr}`);
  return result.stdout;
};

// ---------------------------------------------------------------- 5. what CI/CD reads

// ci-cd tests and publishes each library with the tools of its ecosystem, with the version of its
// descriptor (and checks it against the tag of a release): it must be the one of artifacts.json.
const descriptorVersion = {
  maven: (dir) => /<version>([^<]+)<\/version>/.exec(readFileSync(path.join(dir, 'pom.xml'), 'utf8').replace(/<parent>[\s\S]*?<\/parent>/, ''))?.[1],
  npm: (dir) => JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version,
  composer: (dir) => JSON.parse(readFileSync(path.join(dir, 'composer.json'), 'utf8')).version,
  swift: (dir) => readFileSync(path.join(dir, 'VERSION'), 'utf8').trim(),
};
for (const artifact of artifacts) {
  if (artifact.kind === 'docs') continue;
  const found = descriptorVersion[artifact.ecosystem]?.(path.join(project, artifact.path));
  if (found !== artifact.version) fail(`${artifact.target}: its descriptor says ${found}, artifacts.json ${artifact.version}`);
}
// ci-cd chooses the runner image of each library from its .tool-versions (image auto).
const runtimes = { maven: /^java \d+$/m, npm: /^nodejs \d+\.\d+\.\d+$/m, composer: /^php \d+\.\d+$/m, swift: /^swift \d+\.\d+$/m, static: /^nodejs \d+/m };
for (const artifact of artifacts) {
  const file = path.join(project, artifact.path, '.tool-versions');
  if (!existsSync(file) || !runtimes[artifact.ecosystem]?.test(readFileSync(file, 'utf8'))) fail(`${artifact.target}: no .tool-versions with its runtime`);
}
// The manifest of projects.yml: every library, with its directory and version; the portal is not published.
const { projects } = JSON.parse(readFileSync(path.join(project, 'build/apifirst/projects.json'), 'utf8'));
if (projects.length !== artifacts.length || projects.some((entry, index) => entry.version !== artifacts[index].version || !existsSync(path.join(root, entry.dir)))) fail(`build/apifirst/projects.json does not list the ${artifacts.length} libraries`);
if (projects.find((entry) => entry.name === 'docs')?.publish !== false) fail('the documentation portal must not be published');
if (projects.find((entry) => entry.name === 'angular-client')?.env?.CICD_NODE_PUBLISH_DIR !== 'dist') fail('angular-client is published from dist/');
run('bundle', '--prerelease', 'dev.7', '--output', 'build/apifirst/openapi.yaml');
if (!/\n {2}version: 0\.1\.0-dev\.7\n/.test(readFileSync(path.join(project, 'build/apifirst/openapi.yaml'), 'utf8'))) fail('apifirst bundle --prerelease does not stamp the version of the run');
console.log(`  PASSED  what CI/CD reads: the version of the ${artifacts.length} descriptors, their .tool-versions, projects.json and the contract of the run`);

// ---------------------------------------------------------------- 6. an API portal

// npm create @api-first/api-portal, from the archetype tarball, with the platform tarballs.
const portal = path.join(work, 'api-portal');
sh('npm', ['exec', '--yes', `--package=${tarballs['create-api-portal']}`, '--', 'create-api-portal', portal], work);
sh('npm', ['exec', '--yes', `--package=${tarballs['create-api-portal']}`, '--', 'create-api-portal', path.join(work, 'plain-portal'), '--ci', 'none'], work);
if (existsSync(path.join(work, 'plain-portal/.github')) || !existsSync(path.join(portal, '.github/workflows/portal.yml'))) fail('the portals are not created with their pipeline: github and none');
const portalManifest = JSON.parse(readFileSync(path.join(portal, 'package.json'), 'utf8'));
for (const name of Object.keys(portalManifest.devDependencies)) portalManifest.devDependencies[name] = `file:${tarballs[name.replace('@api-first/', '')]}`;
writeFileSync(path.join(portal, 'package.json'), `${JSON.stringify(portalManifest, null, 2)}\n`);
sh('npm', ['install', '--no-audit', '--no-fund', '--silent'], portal);
// Its portals: where the documentation portals of the APIs are published (the page reads them in the browser).
const portalConfig = path.join(portal, 'portal.yaml');
writeFileSync(portalConfig, readFileSync(portalConfig, 'utf8').replace('portals: []', 'portals:\n  - https://docs.example.com/demo-api/\n  - ../billing'));
const portalTest = spawnSync('npm', ['test'], { cwd: portal, encoding: 'utf8' });
if (portalTest.status !== 0) fail(`npm test of the API portal:\n${portalTest.stdout}${portalTest.stderr}`);
const portalCatalog = JSON.parse(readFileSync(path.join(portal, 'build/portal/dist/catalog.json'), 'utf8'));
const listed = `${portalCatalog.apis.length} ${portalCatalog.portals.join(' ')}`;
if (listed !== '0 https://docs.example.com/demo-api/ ../billing/') fail(`the API portal: unexpected catalog ${JSON.stringify(portalCatalog)}`);
// The portal of the demo API, which the corporate portal reads, has the catalog.json it expects.
const demoCatalog = JSON.parse(readFileSync(path.join(project, 'build/generated/docs/public/catalog.json'), 'utf8'));
if (!Array.isArray(demoCatalog.apis) || demoCatalog.apis[0]?.versions?.length === 0 || demoCatalog.portals !== undefined) fail(`the portal of the demo API: unexpected catalog ${JSON.stringify(demoCatalog)}`);
console.log('  PASSED  a corporate API portal created with its archetype: the published portals of portal.yaml, built and tested (npm test)');

// ---------------------------------------------------------------- 7. build and install, with Docker

if (process.env.APIFIRST_DOCKER_TESTS !== '1') {
  console.log('  SKIPPED apifirst build and install with the ci-cd images (APIFIRST_DOCKER_TESTS=1 runs them)');
  process.exit(0);
}
const libraries = ['-t', 'java-server', '-t', 'php-client', '-t', 'react-client', '-t', 'docs'];
process.stdout.write(run('build', ...libraries, '--jobs', '4'));
const packaged = ['build/generated/java-server/.cicd/artifacts', 'build/generated/php-client/.cicd/artifacts', 'build/generated/react-client/.cicd/artifacts', 'build/generated/docs/.cicd/artifacts/static/index.html'];
const notPackaged = packaged.filter((file) => !existsSync(path.join(project, file)));
if (notPackaged.length > 0) fail(`apifirst build did not package ${notPackaged.join(', ')}`);
console.log('  PASSED  apifirst build: one library per ecosystem and the portal, each with ci-cd in the image of its toolchain');

const output = run('install', ...libraries.slice(0, 6), '--jobs', '3', '--maven-repository', 'build/m2', '--local-repository', 'build/local');
const listing = (dir) => (existsSync(path.join(project, dir)) ? readdirSync(path.join(project, dir)) : []);
const installed = {
  maven: listing('build/m2/tech/eagerminds/demo/demo-api-server/0.1.0-SNAPSHOT').includes('demo-api-server-0.1.0-SNAPSHOT.jar'),
  composer: listing('build/local/composer').some((file) => file.endsWith('.zip')),
  npm: listing('build/local/npm').some((file) => /^eagerminds-demo-api-react-0\.1\.0-dev\.local\.tgz$/.test(file)),
};
const notInstalled = Object.entries(installed).filter(([, found]) => !found).map(([ecosystem]) => ecosystem);
if (notInstalled.length > 0) fail(`not installed: ${notInstalled.join(', ')}\n${output}`);
if (!output.includes('Maven/Gradle: tech.eagerminds.demo:demo-api-server:0.1.0-SNAPSHOT')) fail(`apifirst install does not say how to use the libraries:\n${output}`);
console.log('  PASSED  apifirst install in local repositories with cicd install, as prereleases (0.1.0-SNAPSHOT, -dev, -dev.local)');
