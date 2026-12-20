import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadProject } from '../src/config/project.js';
import { contractHistory } from '../src/contract/history.js';
import { LIBRARY_API, tempDir, writeFiles } from './support/fixture.js';

const hasGit = spawnSync('git', ['--version']).status === 0;
const needsGit = { skip: hasGit ? false : 'git is not installed' };

/** git in a test repository, isolated from the configuration of the machine (no signing, no hooks). */
function git(dir: string, ...args: string[]): void {
  const result = spawnSync('git', ['-c', 'user.name=apifirst', '-c', 'user.email=apifirst@eagerminds.tech', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
}

function commit(dir: string, message: string): void {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', message);
}

const CONFIG = `apiVersion: apifirst/v1
project:
  name: library-api
  contract: openapi/openapi.yaml
modules: []
targets: []
`;

/** The sample contract split in two files: the root and the Book schema, referenced from it. */
function contractFiles(version: string, bookTitleLength = 200): Record<string, string> {
  const root = LIBRARY_API.replace('  version: 1.0.0', `  version: ${version}`)
    .replace(/\n {4}Book:\n {6}type: object\n(?: {6}.*\n)+/, "\n    Book:\n      $ref: './schemas/Book.yaml'\n")
    .replace(/\n {4}BookStatus:\n(?: {6}.*\n)+/, "\n    BookStatus:\n      $ref: './schemas/BookStatus.yaml'\n");
  assert.ok(root.includes("$ref: './schemas/Book.yaml'") && root.includes("$ref: './schemas/BookStatus.yaml'"));
  const book = `type: object
description: A book.
required: [id, title, status, availability, isbn]
properties:
  id: { type: string, format: uuid }
  title: { type: string, maxLength: ${bookTitleLength} }
  subtitle: { type: [string, 'null'], maxLength: 200 }
  isbn: { type: string, pattern: '^[0-9]{13}$', examples: ['9780306406157'] }
  pages: { type: integer, format: int32, minimum: 1 }
  status: { $ref: './BookStatus.yaml' }
  availability: { $ref: '../openapi.yaml#/components/schemas/Availability' }
  cover: { $ref: '../openapi.yaml#/components/schemas/Cover' }
`;
  return { 'openapi/openapi.yaml': root, 'openapi/schemas/Book.yaml': book, 'openapi/schemas/BookStatus.yaml': 'type: string\ndescription: Used in requests and responses.\nenum: [DRAFT, PUBLISHED]\n' };
}

test('the release tags of the repository are the published versions, read from the tree of each tag', needsGit, () => {
  // A repository with two projects: the contract of this one is in apis/library.
  const repo = tempDir({ 'README.md': 'Contracts of eagerminds.\n' });
  git(repo, 'init', '-q');
  commit(repo, 'Repository');
  git(repo, 'tag', 'v0.9.0'); // older than the contract: nothing to read
  const project = path.join(repo, 'apis/library');
  writeFiles(project, { 'apifirst.yaml': CONFIG, ...contractFiles('1.0.0') });
  commit(repo, 'Library API 1.0.0');
  git(repo, 'tag', 'v1.0.0');
  git(repo, 'tag', 'release-1.0.0'); // not a version tag
  writeFiles(project, contractFiles('1.1.0', 300));
  commit(repo, 'Library API 1.1.0');
  git(repo, 'tag', '-a', 'v1.1.0', '-m', 'Release 1.1.0'); // annotated
  git(repo, 'tag', 'v1.1'); // not SemVer
  git(repo, 'tag', 'v3.0.0'); // a release of something else: the contract says 1.1.0
  writeFiles(project, contractFiles('1.1.0', 400)); // the working tree is never read
  commit(repo, 'Work in progress');

  const history = contractHistory(loadProject(project));
  assert.deepEqual(history.releases.map((release) => [release.tag, release.version]), [['v1.0.0', '1.0.0'], ['v1.1.0', '1.1.0']]);
  const [first, second] = history.releases.map((release) => release.document as Record<string, any>);
  assert.equal(first!.info.version, '1.0.0');
  assert.equal(first!.components.schemas.Book.properties.title.maxLength, 200);
  assert.equal(second!.components.schemas.Book.properties.title.maxLength, 300);
  assert.deepEqual(second!.components.schemas.Book.properties.status, { $ref: '#/components/schemas/BookStatus' }, 'bundled: every reference is internal');
  assert.deepEqual(history.warnings, ['Tags left out because their contract declares another version (not releases of this contract): v3.0.0 (info.version 1.1.0).']);
});

test('the versions are in SemVer order, prereleases included', needsGit, () => {
  const project = tempDir({ 'apifirst.yaml': CONFIG });
  git(project, 'init', '-q');
  for (const version of ['1.10.0', '1.2.0', '2.0.0-rc.1', '1.2.0-rc.1', '2.0.0-rc.10', '2.0.0-rc.2']) {
    writeFiles(project, contractFiles(version));
    commit(project, version);
    git(project, 'tag', `v${version}`);
  }
  assert.deepEqual(
    contractHistory(loadProject(project)).releases.map((release) => release.version),
    ['1.2.0-rc.1', '1.2.0', '1.10.0', '2.0.0-rc.1', '2.0.0-rc.2', '2.0.0-rc.10'],
  );
});

test('a tag whose contract cannot be bundled is left out with a warning', needsGit, () => {
  const project = tempDir({ 'apifirst.yaml': CONFIG, ...contractFiles('1.0.0') });
  git(project, 'init', '-q');
  rmSync(path.join(project, 'openapi/schemas/BookStatus.yaml'));
  commit(project, 'Broken reference');
  git(project, 'tag', 'v1.0.0');
  const history = contractHistory(loadProject(project));
  assert.deepEqual(history.releases, []);
  assert.equal(history.warnings.length, 1);
  // The reason is the bundler's (a file it cannot read; behind a symbolic link, a path it cannot place).
  assert.match(history.warnings[0]!, /^The contract of the tag v1\.0\.0 cannot be bundled, so its version is left out: .*BookStatus\.yaml/);
});

test('without a repository or without git there are no published versions', () => {
  const project = tempDir({ 'apifirst.yaml': CONFIG, ...contractFiles('1.0.0') });
  if (hasGit) assert.deepEqual(contractHistory(loadProject(project)), { releases: [], warnings: [] }, 'not a git repository: nothing to say');
  const path_ = process.env.PATH;
  process.env.PATH = mkdtempSync(path.join(tmpdir(), 'apifirst-no-git-'));
  try {
    assert.deepEqual(contractHistory(loadProject(project)), { releases: [], warnings: ['git is not installed: the published versions of the contract (its git tags) cannot be read.'] });
  } finally {
    process.env.PATH = path_;
  }
});
