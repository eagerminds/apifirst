// The projects the archetype creates work with the platform as they come out.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main } from '@api-first/core';
import { NODE_VERSION, PLATFORM_VERSION, create } from '../bin/create.mjs';

const archetypeDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** Creates a project in a temporary directory; returns its directory, the exit code and the output. */
function createProject(name, ...args) {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), 'api-archetype-')), name);
  const out = [];
  const code = create([dir, ...args], { out: (text) => out.push(text), err: (text) => out.push(text) });
  // The platform packages of this repository stand in for "npm install" in the new project.
  if (code === 0) symlinkSync(path.join(archetypeDir, '..', 'node_modules'), path.join(dir, 'node_modules'));
  return { dir, code, out: out.join('\n') };
}

async function apifirst(dir, ...args) {
  const out = [];
  const code = await main([...args, '--project', dir], { out: (text) => out.push(text), err: (text) => out.push(text) });
  return { code, out: out.join('\n') };
}

test('a new project meets the corporate standards without warnings', async () => {
  const { dir, code } = createProject('orders-api-contracts');
  assert.equal(code, 0);
  const report = JSON.parse((await apifirst(dir, 'validate', '--format', 'json')).out);
  assert.equal(report.valid, true);
  assert.deepEqual(report.findings, []);
  assert.equal(report.project, 'orders-api');
  assert.equal(report.contract.title, 'Orders API');
});

test('every default target resolves to a profile and generates its library', async () => {
  const { dir } = createProject('orders-api-contracts');
  const description = JSON.parse((await apifirst(dir, 'describe', '--format', 'json')).out);
  assert.deepEqual(
    description.targets.map((target) => `${target.id}:${target.profile}`),
    ['java-server:spring-boot-4', 'java-client:java11-jdk-httpclient', 'php-server:php81-native', 'php-client:php81-psr18', 'hono-server:hono4', 'typescript-client:fetch', 'angular-client:angular22', 'react-client:react19', 'javascript-client:es2017', 'swift-client:swift6', 'docs:swagger-ui5'],
  );
  assert.equal((await apifirst(dir, 'generate')).code, 0);
  const { artifacts, version } = JSON.parse(readFileSync(path.join(dir, 'build/apifirst/artifacts.json'), 'utf8'));
  assert.equal(version.semver, '0.1.0');
  assert.deepEqual(
    artifacts.map((artifact) => Object.values(artifact.coordinates).join(':')),
    ['tech.eagerminds.orders:orders-api-server', 'tech.eagerminds.orders:orders-api-client', 'eagerminds/orders-api-server', 'eagerminds/orders-api-client', '@eagerminds/orders-api-hono-server', '@eagerminds/orders-api-client', '@eagerminds/orders-api-angular', '@eagerminds/orders-api-react', '@eagerminds/orders-api-js', 'eagerminds:orders-api-client', 'orders-api-docs'],
  );
});

test('the first release creates the baseline, and nothing is pending after it', async () => {
  const { dir } = createProject('orders-api-contracts');
  assert.match((await apifirst(dir, 'analyze')).out, /No release yet\. First release will be 0\.1\.0\./);
  assert.equal((await apifirst(dir, 'release')).code, 0);
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'release/release.json'), 'utf8')).version, '0.1.0');
  assert.equal((await apifirst(dir, 'validate')).code, 0);
  assert.equal(JSON.parse((await apifirst(dir, 'analyze', '--format', 'json')).out).version.bump, 'none');
});

test('name, title, organization, targets, versions and license can be chosen', async () => {
  const { dir, code, out } = createProject('repo', '--name', 'stock-movements-api', '--title', 'Stock', '--organization', 'eagerminds', '--targets', 'java-server,react-client', '--initial-version', '1.0.0', '--platform', '2.3.4', '--license', 'MIT OR Apache-2.0');
  assert.equal(code, 0, out);
  const manifest = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  assert.deepEqual(manifest.devDependencies, { '@api-first/core': '2.3.4', '@api-first/java': '2.3.4', '@api-first/typescript': '2.3.4' });
  assert.equal((await apifirst(dir, 'generate')).code, 0);
  const { artifacts, version } = JSON.parse(readFileSync(path.join(dir, 'build/apifirst/artifacts.json'), 'utf8'));
  assert.equal(version.semver, '1.0.0');
  assert.deepEqual(artifacts.map((artifact) => Object.values(artifact.coordinates).join(':')), ['tech.eagerminds.stockmovements:stock-movements-api-server', '@eagerminds/stock-movements-api-react']);
  assert.match(readFileSync(path.join(dir, 'openapi/openapi.yaml'), 'utf8'), /url: https:\/\/api\.eagerminds\.example\/stockmovements\/v1/);
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'build/generated/react-client/package.json'), 'utf8')).license, 'MIT OR Apache-2.0');
  assert.match(readFileSync(path.join(dir, 'build/generated/java-server/pom.xml'), 'utf8'), /<name>MIT OR Apache-2\.0<\/name>/);
});

test('--domain sets the prefix of the Java coordinates and packages', () => {
  const { dir, code, out } = createProject('stock-api-contracts', '--organization', 'eagerminds', '--domain', 'eagerminds.tech', '--targets', 'java-server');
  assert.equal(code, 0, out);
  const config = readFileSync(path.join(dir, 'apifirst.yaml'), 'utf8');
  assert.match(config, /groupId: tech\.eagerminds\.stock$/m);
  assert.match(config, /package: tech\.eagerminds\.stock\.server$/m);
});

test('without --license the libraries are proprietary', async () => {
  const { dir } = createProject('orders-api-contracts', '--targets', 'react-client');
  assert.doesNotMatch(readFileSync(path.join(dir, 'apifirst.yaml'), 'utf8'), /license:/);
  assert.equal((await apifirst(dir, 'generate')).code, 0);
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'build/generated/react-client/package.json'), 'utf8')).license, 'UNLICENSED');
});

test('by default a project uses the platform of the same version as the archetype', () => {
  const { dir } = createProject('orders-api-contracts');
  const manifest = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  assert.equal(manifest.devDependencies['@api-first/core'], PLATFORM_VERSION);
  // One version for the platform packages and the archetype (scripts/release.mjs keeps them in step).
  for (const pack of ['core', 'java', 'php', 'swift', 'typescript']) {
    const platformManifest = JSON.parse(readFileSync(path.join(archetypeDir, '../platform/packages', pack, 'package.json'), 'utf8'));
    assert.equal(platformManifest.version, PLATFORM_VERSION, pack);
  }
});

test('a platform checkout is linked instead of a version', () => {
  const { dir } = createProject('orders-api-contracts', '--platform', path.join(archetypeDir, '../platform'));
  const manifest = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const core = manifest.devDependencies['@api-first/core'];
  assert.match(core, /^file:.*platform\/packages\/core$/);
  assert.ok(existsSync(path.resolve(dir, core.slice('file:'.length), 'package.json')));
  // Its container mounts project and checkout at their own paths, so the relative links resolve.
  const compose = readFileSync(path.join(dir, 'compose.yaml'), 'utf8');
  const checkout = path.resolve(archetypeDir, '../platform');
  assert.match(compose, new RegExp(`working_dir: ${JSON.stringify(dir)}`));
  assert.ok(compose.includes(`- ${JSON.stringify(`.:${dir}`)}`), compose);
  assert.ok(compose.includes(`- ${JSON.stringify(`${checkout}:${checkout}`)}`), compose);
});

test('a new project brings its Node.js container, with the LTS of the platform', () => {
  const { dir, out } = createProject('orders-api-contracts');
  const workspace = path.resolve(archetypeDir, '..');
  assert.equal(NODE_VERSION, /^nodejs (\S+)$/m.exec(readFileSync(path.join(workspace, '.tool-versions'), 'utf8'))[1]);
  const from = `FROM node:${NODE_VERSION}-bookworm-slim`;
  assert.match(readFileSync(path.join(dir, 'Dockerfile'), 'utf8'), new RegExp(`^${from}$`, 'm'));
  assert.match(readFileSync(path.join(dir, 'Dockerfile'), 'utf8'), /apt-get install -y --no-install-recommends git/, 'git: the portal reads the tags');
  // The image of the pipeline (projects.yml, image auto) is the one of the .tool-versions of the project.
  assert.equal(readFileSync(path.join(dir, '.tool-versions'), 'utf8'), `nodejs ${NODE_VERSION}\n`);
  // apifirst and its contract projects use the same Node.js.
  assert.match(readFileSync(path.join(workspace, 'Dockerfile'), 'utf8'), new RegExp(`^${from}$`, 'm'));
  assert.equal(readFileSync(path.join(dir, '.dockerignore'), 'utf8').trim().split('\n').at(-1), '*');
  const compose = readFileSync(path.join(dir, 'compose.yaml'), 'utf8');
  assert.match(compose, /working_dir: "\/workspace"/);
  assert.match(compose, /- "\.:\/workspace"/);
  assert.match(compose, /- docker-config:\/root\/\.docker/, 'the login to ghcr.io is kept');
  assert.match(out, /docker compose run --rm node npm install/);
});

test('the container of a project builds the libraries with the Docker of the machine and installs them in its local repositories', () => {
  const { dir } = createProject('orders-api-contracts');
  assert.match(readFileSync(path.join(dir, 'Dockerfile'), 'utf8'), /^COPY --from=docker \/usr\/local\/bin\/docker \/usr\/local\/bin\/docker$/m);
  const compose = readFileSync(path.join(dir, 'compose.yaml'), 'utf8');
  for (const volume of ['/var/run/docker.sock:/var/run/docker.sock', '${HOME}/.m2:/root/.m2', '${HOME}/.apifirst:/root/.apifirst']) assert.ok(compose.includes(`      - ${volume}\n`), volume);
  assert.match(compose, /APIFIRST_HOST_HOME: \$\{HOME\}/);
  const { scripts } = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  assert.equal(scripts.build, 'apifirst build');
  assert.equal(scripts['install:local'], 'apifirst install');
  assert.equal(scripts.check, 'apifirst analyze', 'the check of CI/CD');
  assert.equal(scripts.bundle, 'apifirst bundle');
  assert.ok(!('install' in scripts) && !('publish' in scripts) && !('publish:libraries' in scripts), 'CI/CD publishes the libraries');
  assert.match(readFileSync(path.join(dir, 'README.md'), 'utf8'), /## Probar en local antes de publicar/);
});

test('by default a project brings a GitHub Actions pipeline: the reusable workflow projects.yml of ci-cd', async () => {
  const { dir } = createProject('orders-api-contracts');
  const workflow = readFileSync(path.join(dir, '.github/workflows/apifirst.yml'), 'utf8');
  assert.match(workflow, /uses: eagerminds\/ci-cd\/\.github\/workflows\/projects\.yml@v1/);
  assert.match(workflow, /manifest: build\/apifirst\/projects\.json/);
  assert.doesNotMatch(workflow, /docker compose|apifirst ci |matrix|actions\/cicd/, 'no logic of its own: ci-cd runs every library');
  assert.ok(workflow.split('\n').filter((line) => line.trim() && !line.trim().startsWith('#')).length <= 35, 'a short workflow');
  assert.match(readFileSync(path.join(dir, '.github/dependabot.yml'), 'utf8'), /"@api-first\/\*"/);
  assert.doesNotMatch(readFileSync(path.join(dir, 'apifirst.yaml'), 'utf8'), /publish/, 'CI/CD decides where the libraries go');
  assert.match(readFileSync(path.join(dir, '.gitignore'), 'utf8'), /^\.cicd\/$/m);
  assert.equal((await apifirst(dir, 'validate')).code, 0);
  const readme = readFileSync(path.join(dir, 'README.md'), 'utf8');
  assert.match(readme, /pipeline de GitHub Actions del proyecto/);
  assert.match(readme, /APIFIRST_DEPLOY/);
  assert.match(readme, /CICD_PUBLISH_MAVEN/);
  assert.doesNotMatch(readme, /apifirst publish|gitlab/i);
});

test('a project without a pipeline explains what CI/CD runs', async () => {
  const { dir } = createProject('orders-api-contracts', '--ci', 'none');
  assert.ok(!existsSync(path.join(dir, '.github')));
  assert.match(readFileSync(path.join(dir, 'README.md'), 'utf8'), /npm run check[\s\S]*npx apifirst generate --prerelease[\s\S]*approval\.json/);
  assert.equal((await apifirst(dir, 'validate')).code, 0);
});

test('no template placeholder is left, and the dot files are in place', () => {
  for (const ci of ['github', 'none']) {
    const { dir } = createProject('orders-api-contracts', '--ci', ci);
    const pipeline = { github: ['.github/workflows/apifirst.yml'], none: [] }[ci];
    for (const file of ['README.md', 'Dockerfile', 'apifirst.yaml', 'package.json', 'openapi/openapi.yaml', ...pipeline]) assert.doesNotMatch(readFileSync(path.join(dir, file), 'utf8'), /\{\{\w+\}\}/, `${ci}: ${file}`);
  }
  const { dir } = createProject('orders-api-contracts');
  assert.ok(existsSync(path.join(dir, '.gitignore')));
  assert.ok(!existsSync(path.join(dir, 'gitignore')));
  assert.ok(existsSync(path.join(dir, '.dockerignore')));
  assert.match(readFileSync(path.join(dir, '.gitattributes'), 'utf8'), /^\* text=auto eol=lf$/m);
});

test('wrong arguments are rejected before anything is written', () => {
  const cases = [
    [['Orders_API'], /must be kebab-case/],
    [['orders-api-contracts', '--targets', 'java-server,cobol-client'], /Unknown target\(s\): cobol-client/],
    [['orders-api-contracts', '--organization', 'Eager Minds'], /organization/],
    [['orders-api-contracts', '--domain', 'eagerminds'], /domain/],
    [['orders-api-contracts', '--initial-version', 'one'], /initial version/],
    [['orders-api-contracts', '--license', 'Apache 2.0'], /SPDX expression/],
    [['orders-api-contracts', '--ci', 'gitlab'], /Unknown --ci "gitlab": github, none/],
  ];
  for (const [[name, ...args], message] of cases) {
    const { dir, code, out } = createProject(name, ...args);
    assert.equal(code, 2, out);
    assert.match(out, message);
    assert.ok(!existsSync(dir));
  }
});

test('an existing directory with content is left alone', () => {
  const { dir } = createProject('orders-api-contracts');
  writeFileSync(path.join(dir, 'apifirst.yaml'), 'mine');
  const out = [];
  assert.equal(create([dir], { out: (text) => out.push(text), err: (text) => out.push(text) }), 2);
  assert.match(out.join('\n'), /already exists and is not empty/);
  assert.equal(readFileSync(path.join(dir, 'apifirst.yaml'), 'utf8'), 'mine');
});
