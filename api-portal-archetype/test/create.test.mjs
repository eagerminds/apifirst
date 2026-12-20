// The portals the archetype creates work with the platform as they come out.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { portalMain } from '@api-first/api-portal/portal';
import { parse } from 'yaml';
import { NODE_VERSION, PLATFORM_VERSION, create } from '../bin/create.mjs';

const archetypeDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** Creates a portal in a temporary directory; returns its directory, the exit code and the output. */
function createPortal(name, ...args) {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), 'api-portal-archetype-')), name);
  const out = [];
  const code = create([dir, ...args], { out: (text) => out.push(text), err: (text) => out.push(text) });
  // The platform packages of this repository stand in for "npm install" in the new portal.
  if (code === 0) symlinkSync(path.join(archetypeDir, '..', 'node_modules'), path.join(dir, 'node_modules'));
  return { dir, code, out: out.join('\n') };
}

/** api-portal as the script "portal" of the new portal runs it. */
async function writePortal(dir) {
  const out = [];
  const err = [];
  const previous = process.cwd();
  process.chdir(dir);
  try {
    const code = await portalMain(['--config', 'portal.yaml', '--out', 'build/portal'], { out: (text) => out.push(text), err: (text) => err.push(text) });
    return { code, out: out.join('\n'), err: err.join('\n') };
  } finally {
    process.chdir(previous);
  }
}

const read = (dir, file) => readFileSync(path.join(dir, file), 'utf8');

/** Every file of a directory, relative to it. */
const files = (dir, base = dir) =>
  readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.name !== 'node_modules')
    .flatMap((entry) => (entry.isDirectory() ? files(path.join(dir, entry.name), base) : [path.relative(base, path.join(dir, entry.name)).split(path.sep).join('/')]))
    .sort();

test('a new portal has no portal, no deployment and the platform of the archetype', async () => {
  const { dir, code, out } = createPortal('api-portal');
  assert.equal(code, 0, out);
  assert.match(out, /Created the API portal api-portal \(API Portal\), with no portal yet: add the addresses of the published portals of the APIs to portals in portal\.yaml\./);
  assert.deepEqual(files(dir), [
    '.dockerignore',
    '.gitattributes',
    '.github/dependabot.yml',
    '.github/workflows/portal.yml',
    '.gitignore',
    '.tool-versions',
    'Dockerfile',
    'README.md',
    'compose.yaml',
    'package.json',
    'portal.yaml',
    'scripts/serve.mjs',
  ]);
  const manifest = JSON.parse(read(dir, 'package.json'));
  assert.equal(manifest.name, 'api-portal');
  assert.equal(manifest.private, true);
  assert.deepEqual(manifest.devDependencies, { '@api-first/core': PLATFORM_VERSION, '@api-first/api-portal': PLATFORM_VERSION });
  assert.deepEqual(Object.keys(manifest.scripts), ['portal', 'build', 'test', 'start']);
  assert.deepEqual(parse(read(dir, 'portal.yaml')), { title: 'API Portal', tryItOut: false, portals: [] });
  assert.equal(manifest.scripts.portal, 'api-portal --config portal.yaml --out build/portal');
  assert.doesNotMatch(read(dir, 'Dockerfile'), /git/, 'the portal reads no repository');
  assert.equal(read(dir, '.tool-versions'), `nodejs ${NODE_VERSION}\n`);
  assert.match(read(dir, 'Dockerfile'), new RegExp(`^FROM node:${NODE_VERSION.replace(/\./g, '\\.')}-bookworm-slim$`, 'm'));
  for (const file of files(dir)) assert.doesNotMatch(read(dir, file), /\{\{\w+\}\}/, `${file} has a placeholder left`);

  // Nothing ties it to an API or to a place to deploy it.
  const workflow = parse(read(dir, '.github/workflows/portal.yml'));
  assert.equal(workflow.jobs.portal.uses, 'eagerminds/ci-cd/.github/workflows/project.yml@v1');
  assert.equal(workflow.jobs.portal.with.publish, false);
  assert.equal(workflow.jobs.portal.with.deploy, undefined);
  assert.deepEqual(JSON.parse(workflow.jobs.portal.with.env), { CICD_PACKAGE_KIND: 'static', CICD_STATIC_DIR: 'build/portal/dist' });
  for (const file of files(dir)) assert.doesNotMatch(read(dir, file), /s3 --bucket|github-pages|cloudfront|orders-api-contracts|inventory/i, `${file} names an API or a deployment`);

  // As it comes out, the portal is written: a page that says it has no APIs yet.
  const empty = await writePortal(dir);
  assert.equal(empty.code, 0, empty.err);
  assert.match(empty.err, /The portal lists no portal: add the addresses of the published portals of the APIs to portals in portal\.yaml\./);
  assert.deepEqual(JSON.parse(read(dir, 'build/portal/public/catalog.json')), { title: 'API Portal', tryItOut: false, apis: [], portals: [] });
});

test('the published portals listed in portal.yaml are those the page gathers', async () => {
  const { dir } = createPortal('apis', '--title', 'Our APIs');
  writeFileSync(
    path.join(dir, 'portal.yaml'),
    read(dir, 'portal.yaml').replace('portals: []', 'portals:\n  - https://docs.example.com/orders\n  - ../billing/'),
  );

  const result = await writePortal(dir);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.err, '');
  assert.deepEqual(JSON.parse(read(dir, 'build/portal/public/catalog.json')), { title: 'Our APIs', tryItOut: false, apis: [], portals: ['https://docs.example.com/orders/', '../billing/'] });
  assert.match(read(dir, 'build/portal/public/index.html'), /connect-src 'self' https:\/\/docs\.example\.com;/);
  // The project that npm run build installs and builds.
  const built = JSON.parse(read(dir, 'build/portal/package.json'));
  assert.equal(built.private, true);
  assert.equal(built.scripts.build, 'node scripts/build.mjs');
  assert.ok(existsSync(path.join(dir, 'build/portal/package-lock.json')));
});

test('without a pipeline, and linked to a platform checkout', () => {
  const { dir, code } = createPortal('portal', '--ci', 'none', '--platform', path.join(archetypeDir, '..', 'platform'));
  assert.equal(code, 0);
  assert.ok(!existsSync(path.join(dir, '.github')));
  assert.match(read(dir, 'README.md'), /El portal no trae pipeline/);
  assert.doesNotMatch(read(dir, 'README.md'), /\.github\//);
  const manifest = JSON.parse(read(dir, 'package.json'));
  assert.match(manifest.devDependencies['@api-first/api-portal'], /^file:.*platform\/packages\/api-portal$/);
  assert.match(read(dir, 'compose.yaml'), /# platform checkout linked from package\.json/);
});

test('wrong options are usage errors, and an existing directory is not touched', () => {
  const run = (...args) => {
    const err = [];
    const code = create(args, { out: () => {}, err: (text) => err.push(text) });
    return { code, err: err.join('\n') };
  };
  assert.match(run().err, /Expected exactly one directory/);
  assert.match(run(path.join(tmpdir(), 'My Portal')).err, /The directory name "My Portal" is the name of the npm project/);
  assert.match(run(path.join(tmpdir(), 'portal-x'), '--ci', 'gitlab').err, /Unknown --ci "gitlab": github, none/);
  assert.match(run(path.join(tmpdir(), 'portal-x'), '--title', ' ').err, /The title cannot be empty/);
  const dir = path.join(mkdtempSync(path.join(tmpdir(), 'api-portal-archetype-')), 'taken');
  mkdirSync(dir);
  writeFileSync(path.join(dir, 'keep.txt'), 'mine');
  const taken = run(dir);
  assert.equal(taken.code, 2);
  assert.match(taken.err, /already exists and is not empty/);
  assert.deepEqual(readdirSync(dir), ['keep.txt']);
  assert.equal(run('--help').code, 0);
});
