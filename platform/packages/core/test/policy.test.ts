import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { evaluate, pendingDeclaration } from '../src/compat/analyze.js';
import type { Change, ChangeLevel } from '../src/compat/changes.js';
import { declarationTemplate, isApproved, isPlaceholder, loadDeclarations, matchesPattern, type Declaration } from '../src/compat/declarations.js';
import { diffSurfaces, type Surface } from '../src/compat/surface.js';
import { artifactVersion, nextVersion } from '../src/compat/versioning.js';
import { composerVersion, mavenVersion, npmVersion } from '../src/sdk/versions.js';
import { tempDir } from './support/fixture.js';

const change = (id: string, level: ChangeLevel): Change => ({ id, layer: 'http', rule: id.split(':')[1]!, level, subject: id, message: id });
const baseline = (version: string) => ({ info: { schemaVersion: 1 as const, project: 'p', version, contractDigest: 'sha256:old', platform: '1.0.0', modules: {} } });
const declaration = (overrides: Partial<Declaration>): Declaration => ({ file: 'changes/a.yaml', summary: 's', impact: 'major', changes: [], ...overrides });
const run = (changes: Change[], declarations: Declaration[] = [], version = '1.4.0') => evaluate('p', 'sha256:new', baseline(version), changes, declarations);

test('the bump is the highest impact since the last release, not the sum of the merged changes', () => {
  // Three pull requests merged before the release: a fix, a new endpoint and another new endpoint.
  const merged = [change('http:documentation-changed:a', 'patch'), change('http:operation-added:b', 'non-breaking'), change('http:operation-added:c', 'non-breaking')];
  assert.equal(run(merged.slice(0, 1)).version.next, '1.4.1');
  assert.equal(run(merged.slice(0, 2)).version.next, '1.5.0');
  assert.equal(run(merged).version.next, '1.5.0', 'a second compatible change does not bump again');
  assert.deepEqual(run(merged).version, { previous: '1.4.0', next: '1.5.0', bump: 'minor', detected: 'minor', declared: null });
});

test('no changes means no new version', () => {
  const report = run([]);
  assert.equal(report.version.bump, 'none');
  assert.equal(report.version.next, '1.4.0');
  assert.equal(report.policy.status, 'pass');
  assert.equal(report.policy.approval.required, false);
});

test('before the first release the version is the initial one', () => {
  const report = evaluate('p', 'sha256:new', undefined, [], [], '0.1.0');
  assert.deepEqual(report.version, { previous: null, next: '0.1.0', bump: 'initial', detected: null, declared: null });
  assert.equal(report.baseline, null);
});

test('breaking changes must be declared as major', () => {
  const breaking = change('http:operation-removed:DELETE /books/{bookId}', 'breaking');
  const undeclared = run([breaking]);
  assert.equal(undeclared.policy.status, 'fail');
  assert.deepEqual(undeclared.policy.violations.map((violation) => violation.code), ['undeclared-breaking-change']);
  assert.equal(undeclared.version.next, '2.0.0');
  assert.equal(undeclared.policy.approval.required, true);

  const tooLow = run([breaking], [declaration({ impact: 'minor', changes: [breaking.id] })]);
  assert.deepEqual(tooLow.policy.violations.map((violation) => violation.code), ['declaration-impact-too-low']);
});

test('breaking changes must record their approval', () => {
  const breaking = change('http:operation-removed:DELETE /books/{bookId}', 'breaking');
  const unapproved = run([breaking], [declaration({ changes: [breaking.id] })]);
  assert.deepEqual(unapproved.policy.violations.map((violation) => violation.code), ['breaking-change-not-approved']);

  const approved = run([breaking], [declaration({ changes: [breaking.id], approval: { ticket: 'ARCH-7', approvedBy: ['ana', 'luis'] } })]);
  assert.equal(approved.policy.status, 'pass');
  assert.deepEqual(approved.policy.approval, { required: true, reasons: [breaking.id], approvedBy: ['ana', 'luis'], tickets: ['ARCH-7'] });
  assert.deepEqual(approved.changes[0]!.declaredBy, ['changes/a.yaml']);
  assert.equal(approved.version.next, '2.0.0');
});

test('unclassified changes take their impact from a declaration', () => {
  const unknown = change('http:pattern-changed:schema Book.isbn', 'unclassified');
  const undeclared = run([unknown]);
  assert.deepEqual(undeclared.policy.violations.map((violation) => violation.code), ['unclassified-change']);
  assert.equal(undeclared.changes[0]!.impact, null);
  assert.equal(undeclared.version.next, '2.0.0', 'assume the worst until it is declared');

  const declared = run([unknown], [declaration({ impact: 'patch', changes: ['http:pattern-changed:*'] })]);
  assert.equal(declared.policy.status, 'pass');
  assert.equal(declared.changes[0]!.impact, 'patch');
  assert.equal(declared.version.next, '1.4.1');
  assert.equal(declared.policy.approval.required, false);
});

test('a declaration can raise the impact of changes the contract does not show', () => {
  const report = run([change('http:documentation-changed:a', 'patch')], [declaration({ impact: 'major', summary: 'Rounding rules changed', approval: { ticket: 'ARCH-9', approvedBy: [] } })]);
  assert.equal(report.policy.status, 'pass');
  assert.deepEqual(report.version, { previous: '1.4.0', next: '2.0.0', bump: 'major', detected: 'patch', declared: 'major' });
  assert.equal(report.policy.approval.required, true);
  assert.deepEqual(report.policy.approval.reasons, ['changes/a.yaml']);
});

test('patterns that match nothing are reported as warnings', () => {
  const report = run([change('http:x:1', 'patch')], [declaration({ impact: 'patch', changes: ['http:x:1', 'http:gone:*'] })]);
  assert.equal(report.policy.status, 'pass');
  assert.deepEqual(report.policy.warnings, ['changes/a.yaml: "http:gone:*" does not match any detected change.']);
});

test('obsolete declarations do not raise the version nor require an approval', () => {
  // A breaking change was declared and later reverted: only a compatible change remains.
  const stale = declaration({ impact: 'major', summary: 'TODO describe the change', changes: ['http:operation-removed:GET /customers'] });
  const report = run([change('http:operation-added:b', 'non-breaking')], [stale]);
  assert.equal(report.policy.status, 'pass', 'an obsolete declaration is not checked');
  assert.deepEqual(report.version, { previous: '1.4.0', next: '1.5.0', bump: 'minor', detected: 'minor', declared: null });
  assert.equal(report.policy.approval.required, false);
  assert.equal(report.declarations[0]!.applies, false);
  assert.match(report.policy.warnings[0]!, /none of its changes is detected; it is ignored/);

  // A declaration without changes states a behaviour change: it always applies.
  const behaviour = run([], [declaration({ impact: 'minor', summary: 'Rounding rules changed' })]);
  assert.equal(behaviour.declarations[0]!.applies, true);
  assert.equal(behaviour.version.next, '1.5.0');
});

test('the placeholders of the skeleton are not a summary nor an approval', () => {
  const breaking = change('http:operation-removed:DELETE /books/{bookId}', 'breaking');
  const skeleton = declaration({ summary: 'TODO describe the change and its motivation', changes: [breaking.id], approval: { approvedBy: [] } });
  assert.deepEqual(run([breaking], [skeleton]).policy.violations.map((violation) => violation.code), ['incomplete-declaration', 'breaking-change-not-approved']);
  for (const placeholder of ['', '  ', 'TODO', 'todo: fill in', 'TBD', 'FIXME later']) assert.ok(isPlaceholder(placeholder), placeholder);
  for (const value of ['ARCH-12', 'Todos los listados paginan', 'Remove TODO endpoint']) assert.ok(!isPlaceholder(value), value);

  // Placeholders in the file are dropped when it is read, so they never count as an approval.
  const dir = tempDir({ 'changes/x.yaml': 'summary: TODO\nimpact: major\napproval:\n  ticket: TODO\n  approvedBy: [TBD, ana]\n' });
  const [loaded] = loadDeclarations(path.join(dir, 'changes'), dir);
  assert.deepEqual(loaded!.approval, { approvedBy: ['ana'] });
  const onlyPlaceholders = tempDir({ 'changes/x.yaml': 'summary: s\nimpact: major\napproval:\n  ticket: TODO\n  approvedBy: [TODO]\n' });
  const [unapproved] = loadDeclarations(path.join(onlyPlaceholders, 'changes'), onlyPlaceholders);
  assert.equal(isApproved(unapproved!), false);
});

test('pendingDeclaration lists what still has to be declared', () => {
  const report = run([change('http:x:1', 'breaking'), change('http:y:2', 'unclassified'), change('http:z:3', 'non-breaking')]);
  assert.deepEqual(pendingDeclaration(report), { ids: ['http:x:1', 'http:y:2'], impact: 'major', needsApproval: true });
  const template = declarationTemplate(['http:x:1'], 'major', true);
  assert.match(template, /impact: major/);
  assert.match(template, /- "http:x:1"/);
  assert.match(template, /approval:/);
  assert.equal(pendingDeclaration(run([change('http:z:3', 'non-breaking')])), undefined);
});

test('versions: SemVer bumps, initial development and ecosystem spellings', () => {
  assert.equal(nextVersion('1.4.2', 'major'), '2.0.0');
  assert.equal(nextVersion('1.4.2', 'minor'), '1.5.0');
  assert.equal(nextVersion('1.4.2', 'patch'), '1.4.3');
  assert.equal(nextVersion('1.4.2', undefined), '1.4.2');
  assert.equal(nextVersion('0.3.1', 'major'), '0.4.0', 'while in 0.x a breaking change bumps the minor');
  assert.equal(nextVersion('0.3.1', 'minor'), '0.3.2');

  const dev = artifactVersion('1.5.0', 'dev.42');
  assert.deepEqual(dev, { semver: '1.5.0-dev.42', base: '1.5.0', prerelease: 'dev.42' });
  assert.deepEqual([mavenVersion(dev), composerVersion(dev), npmVersion(dev)], ['1.5.0-SNAPSHOT', '1.5.0-dev', '1.5.0-dev.42']);
  const rc = artifactVersion('1.5.0', 'rc.1');
  assert.deepEqual([mavenVersion(rc), composerVersion(rc), npmVersion(rc)], ['1.5.0-rc.1', '1.5.0-RC1', '1.5.0-rc.1']);
  const release = artifactVersion('1.5.0');
  assert.deepEqual([mavenVersion(release), composerVersion(release), npmVersion(release)], ['1.5.0', '1.5.0', '1.5.0']);
  assert.throws(() => artifactVersion('1.5', undefined), /not a valid SemVer/);
});

test('declaration files are read and validated', () => {
  const dir = tempDir({
    'changes/2026-remove.yaml': 'summary: Remove endpoint\nimpact: major\nchanges:\n  - "http:operation-removed:*"\napproval:\n  ticket: ARCH-1\n  approvedBy: [ana]\n',
    'changes/README.md': 'not a declaration',
  });
  assert.deepEqual(loadDeclarations(path.join(dir, 'changes'), dir), [
    { file: 'changes/2026-remove.yaml', summary: 'Remove endpoint', impact: 'major', changes: ['http:operation-removed:*'], approval: { ticket: 'ARCH-1', approvedBy: ['ana'] } },
  ]);
  assert.deepEqual(loadDeclarations(path.join(dir, 'missing'), dir), []);

  const bad = tempDir({ 'changes/x.yaml': 'summary: x\nimpact: huge\n' });
  assert.throws(() => loadDeclarations(path.join(bad, 'changes'), bad), /"impact" must be major, minor or patch/);
});

test('change patterns support wildcards and nothing else', () => {
  assert.ok(matchesPattern('http:property-removed:schema Book.pages', 'http:property-removed:schema Book.pages'));
  assert.ok(matchesPattern('http:*:schema Book.*', 'http:property-removed:schema Book.pages'));
  assert.ok(!matchesPattern('http:*:schema Book', 'http:property-removed:schema Book.pages'));
  assert.ok(matchesPattern('http:x:GET /a/{id} (b)', 'http:x:GET /a/{id} (b)'), 'regex metacharacters are literal');
  assert.ok(!matchesPattern('http:x:GET /a.b', 'http:x:GET /aXb'));
});

// ------------------------------------------------------------------ code surface

const surface = (target: string, symbols: Record<string, string>, overrides: Partial<Surface> = {}): Surface => ({
  target,
  generator: 'java-client',
  profile: 'java11',
  module: { name: '@api-first/java', version: '1.0.0' },
  artifact: { ecosystem: 'maven', coordinates: { groupId: 'tech.eagerminds', artifactId: target } },
  symbols,
  ...overrides,
});

test('code surface: removed and changed symbols are breaking, added ones are compatible', () => {
  const before = { a: surface('a', { 'api:Books.listBooks': 'BookPage listBooks()', 'model:Book.pages': 'Integer', 'model:Book.title': 'String' }) };
  const after = { a: surface('a', { 'api:Books.searchBooks': 'BookPage searchBooks()', 'model:Book.pages': 'Long', 'model:Book.title': 'String' }) };
  assert.deepEqual(
    diffSurfaces(before, after).map((item) => `${item.level} ${item.id}`).sort(),
    ['breaking code:symbol-changed:model:Book.pages', 'breaking code:symbol-removed:api:Books.listBooks', 'non-breaking code:symbol-added:api:Books.searchBooks'],
  );
});

test('code surface: the same symbol change in several libraries is one change listing its targets', () => {
  const symbols = { 'api:Books.listBooks': 'x' };
  const changes = diffSurfaces({ a: surface('a', symbols), b: surface('b', symbols) }, { a: surface('a', {}), b: surface('b', {}) });
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0]!.targets, ['a', 'b']);
});

test('code surface: library lifecycle and generator upgrades', () => {
  const symbols = { 'api:Books.listBooks': 'x' };
  const levels = (before: Record<string, Surface>, after: Record<string, Surface>) => diffSurfaces(before, after).map((item) => `${item.level} ${item.id}`);

  assert.deepEqual(levels({}, { a: surface('a', symbols) }), ['patch code:target-added:a']);
  assert.deepEqual(levels({ a: surface('a', symbols) }, {}), ['unclassified code:target-removed:a']);
  assert.deepEqual(
    levels({ a: surface('a', symbols) }, { a: surface('a', symbols, { module: { name: '@api-first/java', version: '1.1.0' } }) }),
    ['patch code:generator-updated:a'],
    'a new generator build with the same surface still needs a new artifact version',
  );
  assert.deepEqual(
    levels({ a: surface('a', symbols) }, { a: surface('a', symbols, { artifact: { ecosystem: 'maven', coordinates: { groupId: 'com.other', artifactId: 'a' } } }) }),
    ['breaking code:artifact-coordinates-changed:a'],
  );
  assert.deepEqual(levels({ a: surface('a', symbols) }, { a: surface('a', symbols) }), []);
});
