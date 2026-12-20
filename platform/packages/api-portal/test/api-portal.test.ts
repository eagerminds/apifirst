import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { main } from '@api-first/core';
import { SAMPLE_CONTRACT, generateForTest, publishedContractForTest } from '@api-first/core/testing';
import { parse } from 'yaml';
import pack from '../src/index.js';

type Target = Parameters<typeof generateForTest>[0]['target'];
type Input = Omit<Parameters<typeof generateForTest>[0], 'pack' | 'target'> & { target?: Partial<Target> };

const portal = (input: Input = {}) => {
  const { target, ...rest } = input;
  return generateForTest({ pack, target: { generator: 'api-portal', ...target }, ...rest });
};
type Library = Awaited<ReturnType<typeof portal>>;

const file = (library: Library, name: string): string => {
  const content = library.files.get(name);
  assert.ok(content !== undefined, `${name} was not generated; files: ${[...library.files.keys()].join(', ')}`);
  return content;
};
const json = (library: Library, name: string) => JSON.parse(file(library, name));
const catalogOf = (library: Library) => json(library, 'public/catalog.json');
const versionsOf = (library: Library) => catalogOf(library).apis[0].versions.map((entry: { name: string; version: string }) => `${entry.name}=${entry.version}`);
/** The sample contract with another info.version and title. */
const contract = (version: string, title = 'Library API') => SAMPLE_CONTRACT.replace('  title: Library API\n  version: 1.0.0', `  title: ${title}\n  version: ${version}`);
const contractFile = (library: Library, version: string) => parse(file(library, `public/contracts/library-api/${version}/openapi.yaml`)) as { openapi: string; info: { title: string; version: string } };

test('the portal is a private Node.js project whose build script assembles dist/', async () => {
  const library = await portal({ version: '1.2.0' });
  assert.deepEqual([...library.files.keys()], [
    '.gitignore',
    '.npmrc',
    '.tool-versions',
    'README.md',
    'package-lock.json',
    'package.json',
    'public/catalog.json',
    'public/contracts/library-api/1.2.0/openapi.yaml',
    'public/contracts/library-api/latest/openapi.yaml',
    'public/index.html',
    'public/portal.css',
    'public/swagger-initializer.js',
    'scripts/build.mjs',
    'test/site.test.mjs',
  ]);
  assert.equal(library.kind, 'docs');
  assert.deepEqual(library.target.language, { name: 'nodejs', version: '26' }, 'the target leaves out the language: the Node.js of the platform');
  assert.equal(library.target.profile.id, 'swagger-ui5');
  assert.deepEqual(library.surface.symbols, {}, 'a site has no code API to compare between releases');

  const manifest = json(library, 'package.json');
  assert.equal(manifest.name, 'library-api-library', 'by default <project>-<target id>');
  assert.equal(manifest.version, '1.2.0', 'the artifact version of the run');
  assert.equal(manifest.private, true);
  assert.equal(manifest.license, undefined, 'the project gives no license');
  assert.deepEqual(manifest.scripts, { build: 'node scripts/build.mjs', test: 'node --test test/site.test.mjs' });
  assert.deepEqual(manifest.dependencies, { 'swagger-ui-dist': '5.36.0' });
  assert.equal(manifest.devDependencies, undefined, 'no bundler or any other tool');
  assert.deepEqual(manifest.scarfSettings, { enabled: false });
  assert.equal(file(library, '.npmrc').split('\n').filter((line) => line && !line.startsWith('#')).join('\n'), 'ignore-scripts=true');
  assert.equal(file(library, '.tool-versions'), 'nodejs 26.15.0\n', 'the Node.js of the platform, exact for asdf; CI/CD takes its major');
  assert.equal(file(library, '.gitignore'), 'node_modules/\ndist/\n');

  // npm ci installs exactly swagger-ui-dist and its dependency, checked against their hashes.
  const lock = json(library, 'package-lock.json');
  assert.equal(lock.lockfileVersion, 3);
  assert.deepEqual(lock.packages[''], { name: 'library-api-library', version: '1.2.0', dependencies: { 'swagger-ui-dist': '5.36.0' } });
  assert.deepEqual(Object.keys(lock.packages), ['', 'node_modules/@scarf/scarf', 'node_modules/swagger-ui-dist']);
  assert.equal(lock.packages['node_modules/swagger-ui-dist'].version, manifest.dependencies['swagger-ui-dist']);
  assert.match(lock.packages['node_modules/swagger-ui-dist'].integrity, /^sha512-/);
  assert.equal(lock.packages['node_modules/@scarf/scarf'].version, lock.packages['node_modules/swagger-ui-dist'].dependencies['@scarf/scarf'].replace(/^=/, ''));

  const build = file(library, 'scripts/build.mjs');
  assert.match(build, /cpSync\(path\.join\(root, 'public'\), dist, \{ recursive: true \}\)/);
  assert.match(build, /resolve\('swagger-ui-dist\/package\.json'\)/, 'Swagger UI comes from the dependency, never from a CDN');
  assert.match(build, /LICENSE: 'swagger-ui-LICENSE\.txt',\n {2}NOTICE: 'swagger-ui-NOTICE\.txt',/, 'with its license');
  assert.match(build, /'swagger-ui-bundle\.js\.LICENSE\.txt': 'swagger-ui-bundle\.js\.LICENSE\.txt'/, 'and the licenses of what its bundle includes');
  assert.doesNotMatch(build, /^import .* from '(?!node:)/m, 'plain Node.js');

  assert.deepEqual(library.artifact, {
    ecosystem: 'static',
    coordinates: { name: 'library-api-library' },
    version: '1.2.0',
    toolchain: { node: '26' },
  });
});

test('the name of the project, its license and the version of a development run', async () => {
  const library = await portal({ target: { artifact: { name: 'library-docs' } }, prerelease: 'dev.7', license: 'MIT' });
  const manifest = json(library, 'package.json');
  assert.equal(manifest.name, 'library-docs');
  assert.equal(manifest.version, '1.0.0-dev.7');
  assert.equal(manifest.license, 'MIT');
  assert.equal(json(library, 'package-lock.json').packages[''].license, 'MIT');
  assert.deepEqual(library.artifact.coordinates, { name: 'library-docs' });
  assert.equal(library.artifact.version, '1.0.0-dev.7');
});

test('the page: title, selectors, local assets and the policy of "Try it out"', async () => {
  const closed = await portal({ target: { options: { title: 'Library <API> & "docs"' } } });
  const page = file(closed, 'public/index.html');
  assert.match(page, /<title>Library &lt;API&gt; &amp; &quot;docs&quot;<\/title>/, 'escaped');
  assert.match(page, /<label id="api-field" class="portal-field" hidden>API/);
  assert.match(page, /<label id="version-field" class="portal-field">Version/);
  assert.match(page, /connect-src 'self';/, 'the page only reads its own catalog and contracts');
  assert.deepEqual([...page.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]), ['favicon-32x32.png', 'favicon-16x16.png', 'swagger-ui.css', 'portal.css', 'catalog.json', 'swagger-ui-bundle.js', 'swagger-initializer.js']);
  assert.equal(catalogOf(closed).tryItOut, false);
  assert.equal(catalogOf(closed).title, 'Library <API> & "docs"');

  const open = await portal({ target: { options: { tryItOut: true } } });
  assert.match(file(open, 'public/index.html'), /connect-src 'self' https:;/, '"Try it out" calls the servers of the contract');
  assert.match(file(open, 'public/index.html'), /<title>Library API<\/title>/, 'by default, the title of the contract');
  assert.equal(catalogOf(open).tryItOut, true);

  const script = file(open, 'public/swagger-initializer.js');
  assert.match(script, /byId\('api-field'\)\.hidden = catalog\.apis\.length < 2;/, 'one API: no API selector');
  assert.match(script, /byId\('version-field'\)\.hidden = versions\.length < 2;/, 'one version: no version selector');
  assert.match(script, /supportedSubmitMethods: catalog\.tryItOut === true \? ALL_METHODS : \[\]/);
  assert.match(script, /params\.set\('version', version\.name\);/, 'direct links: ?api=…&version=…');
  assert.match(file(open, 'public/portal.css'), /\.portal-bar \{/);
});

test('without published versions: a release run shows its version as latest, a development run as dev', async () => {
  const release = await portal({ version: '1.2.0' });
  assert.deepEqual(catalogOf(release), {
    title: 'Library API',
    tryItOut: false,
    apis: [
      {
        name: 'library-api',
        title: 'Library API',
        default: 'latest',
        versions: [
          { name: 'latest', version: '1.2.0', url: 'contracts/library-api/latest/openapi.yaml' },
          { name: '1.2.0', version: '1.2.0', url: 'contracts/library-api/1.2.0/openapi.yaml' },
        ],
      },
    ],
  });
  assert.equal(file(release, 'public/contracts/library-api/latest/openapi.yaml'), file(release, 'public/contracts/library-api/1.2.0/openapi.yaml'));

  const development = await portal({ version: '1.2.0', prerelease: 'dev.3' });
  assert.deepEqual(versionsOf(development), ['dev=1.2.0-dev.3']);
  assert.equal(catalogOf(development).apis[0].default, 'dev');
  assert.ok(!development.files.has('public/contracts/library-api/latest/openapi.yaml'), 'no final release yet');
});

test('the contracts are the bundled contract of each version, as YAML', async () => {
  const library = await portal({ version: '1.2.0', prerelease: 'dev.3' });
  const text = file(library, 'public/contracts/library-api/dev/openapi.yaml');
  assert.deepEqual(parse(text), JSON.parse(publishedContractForTest({ version: '1.2.0', prerelease: 'dev.3' })), 'the contract generate publishes, info.version included');
  assert.match(text, /^openapi: 3\.1\.0$/m);
  assert.match(text, /^ {2}version: 1\.2\.0-dev\.3$/m);
});

test('published versions: SemVer order, latest is the highest final release, dev is this run', async () => {
  const releases = ['1.0.0', '1.10.0', '1.2.0', '2.0.0-rc.1', '1.2.0-rc.1', '2.0.0-rc.10', '2.0.0-rc.2'].map((version) => ({ version, contract: contract(version, `Library API ${version}`) }));
  const library = await portal({ releases, version: '2.0.0', prerelease: 'dev.5' });
  assert.deepEqual(versionsOf(library), [
    'latest=1.10.0',
    'dev=2.0.0-dev.5',
    '2.0.0-rc.10=2.0.0-rc.10',
    '2.0.0-rc.2=2.0.0-rc.2',
    '2.0.0-rc.1=2.0.0-rc.1',
    '1.10.0=1.10.0',
    '1.2.0=1.2.0',
    '1.2.0-rc.1=1.2.0-rc.1',
    '1.0.0=1.0.0',
  ]);
  assert.equal(catalogOf(library).apis[0].default, 'latest');
  for (const version of ['1.0.0', '1.2.0-rc.1', '2.0.0-rc.10']) {
    assert.equal(contractFile(library, version).info.version, version);
    assert.equal(contractFile(library, version).info.title, `Library API ${version}`, 'the contract of that release');
  }
  assert.deepEqual(contractFile(library, 'latest'), contractFile(library, '1.10.0'));
  assert.equal(contractFile(library, 'dev').info.version, '2.0.0-dev.5');
  assert.equal(contractFile(library, 'dev').info.title, 'Library API', 'the contract of this run');
  assert.match(file(library, 'README.md'), /\| `latest` \| 1\.10\.0 \| `contracts\/library-api\/latest\/openapi\.yaml` \| `\?version=latest` \|/);
});

test('a release run is one of the published versions: it replaces a tag of the same version', async () => {
  const releases = [{ version: '1.0.0', contract: contract('1.0.0', 'Tagged 1.0.0') }, { version: '1.1.0', contract: contract('1.1.0', 'Tagged 1.1.0') }];
  const latest = await portal({ releases, version: '1.1.0' });
  assert.deepEqual(versionsOf(latest), ['latest=1.1.0', '1.1.0=1.1.0', '1.0.0=1.0.0'], 'no dev in a release');
  assert.equal(contractFile(latest, '1.1.0').info.title, 'Library API', 'the contract of this run');

  const hotfix = await portal({ releases, version: '1.0.1' });
  assert.deepEqual(versionsOf(hotfix), ['latest=1.1.0', '1.1.0=1.1.0', '1.0.1=1.0.1', '1.0.0=1.0.0'], 'a fix of an older line is not the latest');
});

test('the options and the language are validated', async () => {
  await assert.rejects(portal({ target: { options: { theme: 'dark' } } }), /options is invalid:\n {2}- \/ must NOT have additional properties/);
  await assert.rejects(portal({ target: { options: { tryItOut: 'yes' } } }), /\/tryItOut must be boolean/);
  await assert.rejects(portal({ target: { artifact: { name: 'Library Docs' } } }), /artifact is invalid/);
  await assert.rejects(portal({ target: { language: { name: 'nodejs', version: '24' } } }), /no profile for nodejs 24/);
  assert.equal((await portal({ target: { language: { name: 'nodejs', version: '26' } } })).target.profile.id, 'swagger-ui5');
});

// ------------------------------------------------------------------------------- git tags (CLI)

const hasGit = spawnSync('git', ['--version']).status === 0;
const packEntry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/index.js');

function git(dir: string, ...args: string[]): void {
  const result = spawnSync('git', ['-c', 'user.name=apifirst', '-c', 'user.email=apifirst@eagerminds.tech', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
}

function write(dir: string, files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
}

test('apifirst.yaml: the target needs no language or artifact, and its options follow the schema', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'api-portal-'));
  const configure = (options: string) =>
    write(dir, {
      'openapi.yaml': SAMPLE_CONTRACT,
      'apifirst.yaml': `apiVersion: apifirst/v1\nproject:\n  name: library-api\n  contract: openapi.yaml\nmodules:\n  - ${JSON.stringify(packEntry)}\ntargets:\n  - id: docs\n    generator: api-portal\n    options: ${options}\n`,
    });
  const run = async (...args: string[]) => {
    const out: string[] = [];
    const code = await main([...args, '--project', dir], { out: (text) => out.push(text), err: (text) => out.push(text) });
    return { code, out: out.join('\n') };
  };
  configure('{ title: "Library API docs" }');
  const described = await run('describe', '--format', 'json');
  assert.equal(described.code, 0, described.out);
  assert.deepEqual(JSON.parse(described.out).targets, [{ id: 'docs', generator: 'api-portal', kind: 'docs', language: { name: 'nodejs', version: '26' }, profile: 'swagger-ui5' }]);
  configure('{ tryItOut: "yes", theme: dark }');
  const invalid = await run('describe');
  assert.equal(invalid.code, 2);
  assert.match(invalid.out, /apifirst\.yaml is invalid:/);
  assert.match(invalid.out, /\/targets\/0\/options\/tryItOut must be boolean/);
  assert.match(invalid.out, /\/targets\/0\/options must NOT have additional properties/);
});

test('generate: the git tags of the repository are the published versions of the portal', { skip: hasGit ? false : 'git is not installed' }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'api-portal-'));
  const release = (version: string, title: string) => {
    write(dir, { 'openapi.yaml': contract(version, title) });
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', `Library API ${version}`);
    git(dir, 'tag', '-a', `v${version}`, '-m', `Release ${version}`);
  };
  write(dir, {
    'apifirst.yaml': `apiVersion: apifirst/v1
project:
  name: library-api
  contract: openapi.yaml
modules:
  - ${JSON.stringify(packEntry)}
targets:
  - id: docs
    generator: api-portal
    options: { title: "Library API docs", tryItOut: true }
`,
  });
  git(dir, 'init', '-q');
  release('1.0.0', 'Library API');
  release('1.10.0', 'Library API');
  release('1.9.0', 'Library API'); // tags in any order: SemVer decides
  git(dir, 'tag', 'v2.0'); // not a version
  write(dir, { 'openapi.yaml': contract('1.10.0', 'Library API next') });

  const out: string[] = [];
  const code = await main(['generate', '--project', dir, '--version', '2.0.0', '--prerelease', 'dev.1'], { out: (text) => out.push(text), err: (text) => out.push(text) });
  assert.equal(code, 0, out.join('\n'));
  const site = path.join(dir, 'build/generated/docs/public');
  const catalog = JSON.parse(readFileSync(path.join(site, 'catalog.json'), 'utf8'));
  assert.equal(catalog.title, 'Library API docs');
  assert.deepEqual(catalog.apis[0].versions.map((entry: { name: string }) => entry.name), ['latest', 'dev', '1.10.0', '1.9.0', '1.0.0']);
  const read = (version: string) => parse(readFileSync(path.join(site, `contracts/library-api/${version}/openapi.yaml`), 'utf8')) as { info: { title: string; version: string } };
  assert.deepEqual(read('latest'), read('1.10.0'));
  assert.equal(read('1.10.0').info.title, 'Library API', 'the contract of the tag, not of the working tree');
  assert.deepEqual(read('dev').info, { ...read('dev').info, title: 'Library API next', version: '2.0.0-dev.1' });

  const artifacts = JSON.parse(readFileSync(path.join(dir, 'build/apifirst/artifacts.json'), 'utf8'));
  assert.deepEqual(artifacts.artifacts.map((artifact: { target: string; kind: string; ecosystem: string; path: string }) => [artifact.target, artifact.kind, artifact.ecosystem, artifact.path]), [['docs', 'docs', 'static', 'build/generated/docs']]);
});

// ------------------------------------------------------------------- the corporate portal (CLI)

const runPortal = async (root: string, ...args: string[]) => {
  const { portalMain } = await import('../src/portal.js');
  const out: string[] = [];
  const err: string[] = [];
  const code = await portalMain(['--config', path.join(root, 'portal.yaml'), '--out', path.join(root, 'build/portal'), ...args], { out: (text) => out.push(text), err: (text) => err.push(text) });
  return { code, out: out.join('\n'), err: err.join('\n') };
};

test('api-portal (command): the corporate portal lists the published portals, and reads no contract', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'api-portal-corporate-'));
  write(root, {
    'portal.yaml': `title: Shop APIs
name: shop-portal
portals:
  - https://docs.example.com/orders
  - ../products
  - http://localhost:8081/inventory/
`,
  });
  const result = await runPortal(root, '--version', '1.0.0-dev.3');
  assert.equal(result.code, 0, result.err);
  assert.equal(result.err, '');
  assert.match(result.out, /Portal "Shop APIs" in .*: 3 portals \(https:\/\/docs\.example\.com\/orders\/, \.\.\/products\/, http:\/\/localhost:8081\/inventory\/\)\./);

  const out = path.join(root, 'build/portal');
  const read = (name: string) => readFileSync(path.join(out, name), 'utf8');
  const portals = ['https://docs.example.com/orders/', '../products/', 'http://localhost:8081/inventory/'];
  assert.deepEqual(JSON.parse(read('public/catalog.json')), { title: 'Shop APIs', tryItOut: false, apis: [], portals }, 'addresses end in "/": the page reads catalog.json next to them');
  assert.equal(existsSync(path.join(out, 'public/contracts')), false, 'no contract of its own');

  const page = read('public/index.html');
  assert.match(page, /connect-src 'self' http:\/\/localhost:8081 https:\/\/docs\.example\.com;/, 'the page reads the catalogs and contracts of the portals of other sites');
  assert.match(page, /<p id="portal-warning" class="portal-warning" role="status" hidden><\/p>/);

  const manifest = JSON.parse(read('package.json'));
  assert.equal(manifest.name, 'shop-portal');
  assert.equal(manifest.version, '1.0.0-dev.3');
  assert.deepEqual(manifest.dependencies, { 'swagger-ui-dist': '5.36.0' }, 'the site depends on nothing of apifirst');
  assert.deepEqual(manifest.apifirst, { portals, generator: '@api-first/api-portal api-portal/swagger-ui5' });
  assert.match(read('README.md'), /- https:\/\/docs\.example\.com\/orders\/\n- \.\.\/products\/\n/);
  assert.match(read('scripts/build.mjs'), /portals: \$\{catalog\.portals\.join\(', '\) \|\| 'none'\}/);

  // Written again in each build; a directory that is not a portal is never replaced.
  assert.equal((await runPortal(root)).code, 0);
  rmSync(out, { recursive: true });
  write(out, { 'package.json': '{"name":"app"}' });
  const refused = await runPortal(root);
  assert.equal(refused.code, 2);
  assert.match(refused.err, /is not a portal written by api-portal: refusing to replace it/);
});

test('api-portal (command): portal.yaml is checked', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'api-portal-corporate-'));
  const failure = async (yaml: string, message: RegExp) => {
    write(root, { 'portal.yaml': yaml });
    const result = await runPortal(root);
    assert.equal(result.code, 2, `${yaml}: ${result.err}`);
    assert.match(result.err, message);
  };
  await failure('portals: []\n', /title must be a non-empty string/);
  await failure('title: APIs\ncontracts: contracts\napis: []\n', /unknown property "contracts"\n {2}- unknown property "apis"/);
  await failure('title: APIs\nportals: https://docs.example.com/orders/\n', /portals must be a list of the addresses of the published portals/);
  await failure('title: APIs\nportals: [ftp://docs.example.com/orders/]\n', /portals\[0\] must be https \(http only for localhost\)/);
  await failure('title: APIs\nportals: [http://docs.example.com/orders/]\n', /portals\[0\] must be https \(http only for localhost\)/);
  await failure('title: APIs\nportals: [//docs.example.com/orders/]\n', /portals\[0\] must say its protocol/);
  await failure('title: APIs\nportals: ["https://docs.example.com/orders/?v=1"]\n', /portals\[0\] must have no query, fragment/);
  await failure('title: APIs\nportals: ["https://user:secret@docs.example.com/orders/"]\n', /portals\[0\] must have no credentials/);
  await failure('title: APIs\nportals: [42, ""]\n', /portals\[0\] must be the address of a portal\n {2}- portals\[1\] must be the address of a portal/);
  await failure('title: APIs\nportals: [https://docs.example.com/orders, https://docs.example.com/orders/]\n', /portals\[1\]: https:\/\/docs\.example\.com\/orders\/ is listed twice/);
  await failure('title: APIs\ntryItOut: yes please\nname: Shop\n', /tryItOut must be a boolean\n {2}- name must be an npm package name/);
  await failure(': [\n', /Invalid YAML/);
});

test('api-portal (command): a portal without portals is written all the same, with a warning', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'api-portal-corporate-'));
  write(root, { 'portal.yaml': 'title: Our APIs\nportals: []\n' });
  const result = await runPortal(root);
  assert.equal(result.code, 0, result.err);
  assert.match(result.err, /warning: The portal lists no portal: add the addresses of the published portals of the APIs to portals in portal\.yaml\./);
  assert.match(result.out, /Portal "Our APIs" in .*: no portal\./);
  const read = (name: string) => readFileSync(path.join(root, 'build/portal', name), 'utf8');
  assert.deepEqual(JSON.parse(read('public/catalog.json')), { title: 'Our APIs', tryItOut: false, apis: [], portals: [] });
  assert.match(read('public/index.html'), /connect-src 'self';/);
  assert.match(read('README.md'), /todavía sin portales/);
});

// --------------------------------------------------------------------------- the page (browser)

interface FakeElement {
  id: string;
  hidden: boolean;
  value: string;
  href: string;
  textContent: string;
  children: Array<{ value: string; textContent: string }>;
  listeners: Record<string, (event: { target: FakeElement }) => void>;
}

/**
 * Runs swagger-initializer.js as a browser would, at `address`, with `responses` as the files of
 * the web (by absolute URL; anything else is a 404). Returns the elements of the page, the
 * contracts Swagger UI was given and the document.
 */
async function openPage(address: string, responses: Record<string, unknown>) {
  const { SWAGGER_INITIALIZER } = await import('../src/site.js');
  const elements = new Map<string, FakeElement>();
  const element = (id: string): FakeElement => {
    if (!elements.has(id)) {
      let text = '';
      const el: FakeElement = {
        id,
        hidden: ['api-field', 'portal-error', 'portal-warning'].includes(id),
        value: '',
        href: '',
        get textContent() {
          return text;
        },
        set textContent(value: string) {
          text = value;
          el.children = [];
        },
        children: [],
        listeners: {},
      };
      Object.assign(el, {
        appendChild: (child: { value: string; textContent: string }) => el.children.push(child),
        addEventListener: (type: string, listener: (event: { target: FakeElement }) => void) => (el.listeners[type] = listener),
      });
      elements.set(id, el);
    }
    return elements.get(id)!;
  };
  const location = new URL(address);
  const rendered: string[] = [];
  const document = { title: '', getElementById: element, createElement: () => ({ value: '', textContent: '' }) };
  const window = {
    location,
    history: {
      replaceState: (_state: unknown, _title: string, to: string) => (location.href = new URL(to, location).href),
      pushState: (_state: unknown, _title: string, to: string) => (location.href = new URL(to, location).href),
    },
    addEventListener: () => undefined,
    fetch: async (url: string) => {
      const absolute = new URL(url, location).href;
      return absolute in responses ? { ok: true, status: 200, json: async () => responses[absolute] } : { ok: false, status: 404, json: async () => ({}) };
    },
    SwaggerUIBundle: Object.assign(
      (config: { url: string }) => {
        rendered.push(config.url);
        return { specActions: { updateUrl: (url: string) => rendered.push(url), download: () => undefined } };
      },
      { presets: { apis: {} } },
    ),
  };
  runInNewContext(SWAGGER_INITIALIZER, { window, document, URL, URLSearchParams });
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  return { element, rendered, document, location };
}

const portalCatalog = (api: string, title: string, versions: string[]) => ({
  title,
  tryItOut: true,
  apis: [{ name: api, title, default: 'latest', versions: [{ name: 'latest', version: versions[0], url: `contracts/${api}/latest/openapi.yaml` }, ...versions.map((version) => ({ name: version, version, url: `contracts/${api}/${version}/openapi.yaml` }))] }],
});

test('the page of a corporate portal gathers the APIs of the portals it lists, in the browser', async () => {
  const page = await openPage('https://docs.example.com/?api=products-api&version=2.0.0', {
    'https://docs.example.com/catalog.json': { title: 'Shop APIs', tryItOut: false, apis: [], portals: ['https://docs.example.com/orders/', 'products/', 'https://down.example.com/', 'https://docs.example.com/orders-copy/'] },
    'https://docs.example.com/orders/catalog.json': portalCatalog('orders-api', 'Orders API', ['1.1.0', '1.0.0']),
    'https://docs.example.com/products/catalog.json': portalCatalog('products-api', 'Products API', ['2.0.0']),
    'https://docs.example.com/orders-copy/catalog.json': portalCatalog('orders-api', 'Orders API (copy)', ['1.1.0']),
  });
  assert.equal(page.element('portal-error').hidden, true, page.element('portal-error').textContent);
  assert.deepEqual(page.element('api-select').children.map((option) => option.value), ['orders-api', 'products-api'], 'the APIs of the portals, in the order of the list');
  assert.equal(page.element('api-field').hidden, false);
  assert.deepEqual(page.rendered, ['https://docs.example.com/products/contracts/products-api/2.0.0/openapi.yaml'], 'the contract, relative to the catalog.json of its portal');
  assert.equal(page.element('download-link').href, 'https://docs.example.com/products/contracts/products-api/2.0.0/openapi.yaml');
  assert.equal(page.element('portal-title').textContent, 'Shop APIs');
  assert.equal(page.document.title, 'Products API · Shop APIs');
  assert.equal(page.element('portal-warning').hidden, false);
  assert.equal(
    page.element('portal-warning').textContent,
    'Could not load the portal https://down.example.com/ (HTTP 404).\nThe API orders-api of https://docs.example.com/orders-copy/ is already in an earlier portal: left out.',
  );

  // Choosing another API: its default version, from its own portal.
  page.element('api-select').value = 'orders-api';
  page.element('api-select').listeners.change!({ target: page.element('api-select') });
  assert.equal(page.rendered.at(-1), 'https://docs.example.com/orders/contracts/orders-api/latest/openapi.yaml');
  assert.equal(page.location.search, '?api=orders-api&version=latest');
});

test('the page of a corporate portal: no portal can be read, and the portal of one API', async () => {
  const none = await openPage('https://docs.example.com/', { 'https://docs.example.com/catalog.json': { title: 'Shop APIs', tryItOut: false, apis: [], portals: ['https://down.example.com/'] } });
  assert.equal(none.element('portal-error').textContent, 'This portal has no APIs yet.');
  assert.equal(none.element('portal-warning').textContent, 'Could not load the portal https://down.example.com/ (HTTP 404).');
  assert.deepEqual(none.rendered, []);

  // The portal of an API reads its own catalog and contracts, relative to the page.
  const library = await portal({ version: '1.2.0' });
  const single = await openPage('https://docs.example.com/library/', { 'https://docs.example.com/library/catalog.json': catalogOf(library) });
  assert.deepEqual(single.rendered, ['contracts/library-api/latest/openapi.yaml']);
  assert.equal(single.element('api-field').hidden, true, 'one API: no API selector');
  assert.equal(single.element('portal-warning').hidden, true);

  const missing = await openPage('https://docs.example.com/library/', {});
  assert.equal(missing.element('portal-error').textContent, 'Could not load catalog.json (HTTP 404).');
});
