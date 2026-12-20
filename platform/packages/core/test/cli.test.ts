import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { cli, fixtureProject, PROJECT_CONFIG, TEXT_MODULE } from './support/project.js';

const read = (dir: string, file: string) => readFileSync(path.join(dir, file), 'utf8');
const readJson = (dir: string, file: string) => JSON.parse(read(dir, file));

function edit(dir: string, file: string, from: string, to: string): void {
  const text = read(dir, file);
  assert.ok(text.includes(from), `"${from}" not found in ${file}`);
  writeFileSync(path.join(dir, file), text.replace(from, to));
}

test('validate reports findings with file and line and fails with exit code 1', async () => {
  const dir = fixtureProject();
  const ok = await cli(dir, 'validate');
  assert.equal(ok.code, 0);
  assert.match(ok.out, /Contract is valid: 0 error\(s\), 0 warning\(s\)\./);
  assert.equal(readJson(dir, 'build/apifirst/validation-report.json').valid, true);

  edit(dir, 'openapi.yaml', 'operationId: listBooks', 'operationId: List_Books');
  const bad = await cli(dir, 'validate');
  assert.equal(bad.code, 1);
  assert.match(bad.out, /openapi\.yaml:\d+ {2}error {2}operation-id-camel-case {2}operationId "List_Books" must be camelCase\./);
  assert.match(bad.out, /Findings by rule:\n {2}operation-id-camel-case {2}1 error\(s\): fix the contract, or declare an exception in apifirst\.yaml \(standards\.exceptions\)/);

  const json = await cli(dir, 'validate', '--format', 'json');
  const report = JSON.parse(json.out);
  assert.equal(report.schemaVersion, 1);
  assert.deepEqual(report.summary, { errors: 1, warnings: 0, exceptions: 0, rules: [{ rule: 'operation-id-camel-case', errors: 1, warnings: 0, admitsExceptions: true }] });
  assert.equal(report.findings[0].file, 'openapi.yaml');
});

test('the summary tells what must be fixed in the contract from what admits an exception', async () => {
  const dir = fixtureProject();
  edit(dir, 'openapi.yaml', "        - $ref: '#/components/schemas/Paperback'\n      discriminator:\n        propertyName: kind\n", "        - $ref: '#/components/schemas/Paperback'\n        - { type: string }\n      discriminator:\n        propertyName: kind\n");
  const result = await cli(dir, 'validate');
  assert.equal(result.code, 1);
  assert.match(result.out, / {2}model\/union-variant {2}1 error\(s\): fix the contract: needed to generate the libraries/);
});

test('validate lists the exceptions declared in apifirst.yaml; --ignore-exceptions reports as if there were none', async () => {
  const dir = fixtureProject({
    'apifirst.yaml': `${PROJECT_CONFIG}standards:\n  exceptions:\n    - schema: Book\n      rules: [property-name-camel-case]\n      reason: Format of the legacy catalogue\n`,
  });
  edit(dir, 'openapi.yaml', '        pages: { type: integer, format: int32, minimum: 1 }\n        status:', '        pages: { type: integer, format: int32, minimum: 1 }\n        page_count: { type: integer }\n        status:');

  const result = await cli(dir, 'validate');
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /Exceptions to the standards \(1\):\n {2}apifirst\.yaml:\d+ {2}schema Book: property-name-camel-case {2}\(1 finding\(s\) silenced\)\n {6}Format of the legacy catalogue/);
  const report = readJson(dir, 'build/apifirst/validation-report.json');
  assert.deepEqual(report.summary, { errors: 0, warnings: 0, exceptions: 1, rules: [] });
  assert.deepEqual(report.exceptions[0].target, { kind: 'schema', name: 'Book' });
  assert.equal(report.exceptions[0].file, 'apifirst.yaml');
  assert.equal(report.exceptions[0].line, 15);
  assert.equal(report.exceptions[0].silenced[0].pointer, '/components/schemas/Book/properties/page_count');
  assert.equal(report.exceptions[0].silenced[0].file, 'openapi.yaml');

  const audit = await cli(dir, 'validate', '--ignore-exceptions');
  assert.equal(audit.code, 1);
  assert.match(audit.out, /property-name-camel-case {2}Property "Book\.page_count" must be camelCase\./);
  assert.doesNotMatch(audit.out, /Exceptions to the standards/);
});

test('rules contributed by module packs are applied and can be configured', async () => {
  const dir = fixtureProject();
  edit(dir, 'openapi.yaml', 'title: Library API', 'title: Library');
  const result = await cli(dir, 'validate');
  assert.equal(result.code, 1);
  assert.match(result.out, /fixture-title-suffix/);

  writeFileSync(path.join(dir, 'apifirst.yaml'), `${PROJECT_CONFIG}standards:\n  rules:\n    fixture-title-suffix: off\n`);
  assert.equal((await cli(dir, 'validate')).code, 0);
});

test('bundle writes one self-contained document as JSON or YAML', async () => {
  const dir = fixtureProject();
  assert.equal((await cli(dir, 'bundle')).code, 0);
  assert.equal(readJson(dir, 'build/apifirst/openapi.json').info.title, 'Library API');
  assert.equal((await cli(dir, 'bundle', '--output', path.join(dir, 'out/api.yaml'))).code, 0);
  assert.match(read(dir, 'out/api.yaml'), /^openapi: 3\.1\.0/);
});

test('bundle --prerelease and --version set the version of the libraries of the run', async () => {
  const dir = fixtureProject();
  const dev = await cli(dir, 'bundle', '--prerelease', 'dev.42', '--output', path.join(dir, 'out/dev.yaml'));
  assert.equal(dev.code, 0);
  assert.match(dev.out, /version 1\.0\.0-dev\.42\)\.$/, 'no release yet: the initial version');
  assert.match(read(dir, 'out/dev.yaml'), /\n {2}version: 1\.0\.0-dev\.42\n/);
  assert.equal((await cli(dir, 'bundle', '--version', '2.3.0')).code, 0);
  assert.equal(readJson(dir, 'build/apifirst/openapi.json').info.version, '2.3.0');
  assert.equal((await cli(dir, 'bundle', '--version', '2.3.0', '--prerelease', 'rc.1')).code, 0);
  assert.equal(readJson(dir, 'build/apifirst/openapi.json').info.version, '2.3.0-rc.1');
});

test('release lifecycle: first release, compatible change, breaking change with declaration and approval', async () => {
  const dir = fixtureProject();

  // --- first release
  const initial = await cli(dir, 'analyze');
  assert.equal(initial.code, 0);
  assert.match(initial.out, /No release yet\. First release will be 1\.0\.0\./);
  assert.equal((await cli(dir, 'release')).code, 0);
  assert.deepEqual(readdirSync(path.join(dir, 'release')).sort(), ['openapi.json', 'release.json', 'surfaces']);
  const info = readJson(dir, 'release/release.json');
  assert.equal(info.version, '1.0.0');
  assert.deepEqual(info.modules, { 'fixture-text-module': '0.3.0' });
  assert.match(read(dir, 'CHANGELOG.md'), /## 1\.0\.0\n\n- Initial release\./);
  assert.deepEqual(Object.keys(readJson(dir, 'release/surfaces/summary.json').symbols), ['api:Books.createBook', 'api:Books.getBook', 'api:Books.listBooks', 'api:Books.updateBook', 'event:book.published', 'event:book.withdrawn']);

  const unchanged = await cli(dir, 'analyze', '--format', 'json');
  assert.equal(unchanged.code, 0);
  assert.equal(JSON.parse(unchanged.out).version.bump, 'none');
  assert.equal(JSON.parse(unchanged.out).contract.changed, false);
  const nothing = await cli(dir, 'release');
  assert.equal(nothing.code, 2);
  assert.match(nothing.err, /Nothing to release/);

  // --- two compatible changes merged one after the other: one MINOR, not two
  edit(dir, 'openapi.yaml', "        - name: page\n", "        - name: author\n          in: query\n          schema: { type: string, maxLength: 80 }\n        - name: page\n");
  assert.equal(JSON.parse((await cli(dir, 'analyze', '--format', 'json')).out).version.next, '1.1.0');
  edit(dir, 'openapi.yaml', "        - name: page\n", "        - name: publisher\n          in: query\n          schema: { type: string, maxLength: 80 }\n        - name: page\n");
  const minor = JSON.parse((await cli(dir, 'analyze', '--format', 'json')).out);
  assert.equal(minor.version.next, '1.1.0');
  assert.equal(minor.policy.status, 'pass');
  assert.equal(minor.policy.approval.required, false);

  // --- renaming an operationId: invisible on the wire, breaking for generated code
  edit(dir, 'openapi.yaml', 'operationId: getBook', 'operationId: fetchBook');
  const breaking = await cli(dir, 'analyze', '--declare', 'changes/rename-get-book.yaml');
  assert.equal(breaking.code, 1);
  assert.match(breaking.out, /breaking {5}code:operation-id-changed:GET \/books\/\{bookId\}/);
  assert.match(breaking.out, /breaking {5}code:symbol-removed:api:Books\.getBook \[summary\]/);
  assert.match(breaking.out, /Policy violation \[undeclared-breaking-change\]/);
  assert.match(breaking.out, /Version: 1\.0\.0 -> 2\.0\.0 \(major\)/);
  assert.match(read(dir, 'build/apifirst/compatibility-report.md'), /\| Next version \| \*\*2\.0\.0\*\* \(major\) \|/);

  // The skeleton lists the changes; the author completes it. Without approval the policy still fails.
  const skeleton = read(dir, 'changes/rename-get-book.yaml');
  assert.match(skeleton, /- "code:operation-id-changed:GET \/books\/\{bookId\}"/);
  const untouched = await cli(dir, 'analyze');
  assert.equal(untouched.code, 1, 'the skeleton as written does not pass the policy');
  assert.match(untouched.out, /Policy violation \[incomplete-declaration\]/);
  assert.match(untouched.out, /Policy violation \[breaking-change-not-approved\]/);
  writeFileSync(path.join(dir, 'changes/rename-get-book.yaml'), skeleton.replace('TODO describe the change and its motivation', 'Rename getBook to fetchBook').replace('  ticket: TODO\n', ''));
  const unapproved = await cli(dir, 'analyze');
  assert.equal(unapproved.code, 1);
  assert.match(unapproved.out, /Policy violation \[breaking-change-not-approved\]/);

  edit(dir, 'changes/rename-get-book.yaml', 'approvedBy: []', 'approvedBy: [api-governance]');
  const approved = await cli(dir, 'analyze', '--format', 'json');
  assert.equal(approved.code, 0);
  const report = JSON.parse(approved.out);
  assert.equal(report.policy.status, 'pass');
  assert.deepEqual(report.policy.approval.approvedBy, ['api-governance']);
  assert.equal(report.policy.approval.required, true);
  assert.equal(report.version.next, '2.0.0');
  // The approvals for the pull request check of CI/CD (cicd pr approvals --require-file).
  const approval = readJson(dir, 'build/apifirst/approval.json');
  assert.deepEqual({ ...approval, reason: undefined }, { required: true, approvers: ['api-governance'], reason: undefined });
  assert.match(approval.reason, /^\d+ change\(s\) of library-api need an approval/);

  // --- generation uses the computed version; the release consumes the declarations
  assert.equal((await cli(dir, 'generate')).code, 0);
  assert.equal(read(dir, 'build/generated/summary/meta/version.txt'), '2.0.0\n');
  assert.equal(readJson(dir, 'build/apifirst/openapi.json').info.version, '2.0.0');

  assert.equal((await cli(dir, 'release')).code, 0);
  assert.equal(existsSync(path.join(dir, 'changes/rename-get-book.yaml')), false);
  assert.match(read(dir, 'openapi.yaml'), /\n {2}version: 2\.0\.0\n/);
  assert.match(read(dir, 'CHANGELOG.md'), /^# Changelog\n\n## 2\.0\.0\n\n- \*\*major\*\* — Rename getBook to fetchBook \(approval: api-governance\)\n[\s\S]*### Breaking changes[\s\S]*## 1\.0\.0/);
  const after = JSON.parse((await cli(dir, 'analyze', '--format', 'json')).out);
  assert.equal(after.version.bump, 'none');
  assert.equal(after.baseline.version, '2.0.0');
  assert.equal((await cli(dir, 'validate')).code, 0, 'info.version matches the new release');
});

test('generation is reproducible and identifies contract, generator and artifact versions', async () => {
  const dir = fixtureProject();
  const first = await cli(dir, 'generate', '--output', path.join(dir, 'out/a'));
  const second = await cli(dir, 'generate', '--output', path.join(dir, 'out/b'));
  assert.equal(first.code, 0);
  assert.equal(second.code, 0);

  const manifestA = readJson(dir, 'out/a/summary/apifirst-manifest.json');
  const manifestB = readJson(dir, 'out/b/summary/apifirst-manifest.json');
  assert.deepEqual(manifestA, manifestB);
  assert.match(manifestA.digest, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(manifestA.files), ['.tool-versions', 'meta/version.txt', 'summary.txt']);
  assert.equal(read(dir, 'out/a/summary/.tool-versions'), 'nodejs 26.15.0\n', 'the toolchain, for asdf and for the image auto of ci-cd');
  assert.equal(read(dir, 'out/a/summary/summary.txt'), read(dir, 'out/b/summary/summary.txt'));
  assert.deepEqual(manifestA.generator, { id: 'text-summary', module: 'fixture-text-module', moduleVersion: '0.3.0', profile: 'modern', platformVersion: manifestA.generator.platformVersion });
  assert.equal(manifestA.contract.version, '1.0.0');
  assert.match(manifestA.contract.digest, /^sha256:/);

  const artifacts = readJson(dir, 'build/apifirst/artifacts.json');
  assert.equal(artifacts.schemaVersion, 1);
  assert.deepEqual(artifacts.version, { semver: '1.0.0', base: '1.0.0' });
  assert.equal(artifacts.artifacts.length, 1);
  assert.deepEqual(artifacts.artifacts[0].coordinates, { name: 'library-summary' });
  assert.equal(artifacts.artifacts[0].digest, manifestB.digest);
  assert.deepEqual(artifacts.artifacts[0].env, { CICD_NODE_PUBLISH_DIR: 'out' });
});

test('generate writes the manifest of the libraries for the reusable workflow projects.yml of ci-cd', async () => {
  const dir = fixtureProject();
  assert.equal((await cli(dir, 'generate', '--version', '1.4.0', '--prerelease', 'dev.3')).code, 0);
  // Not in a git repository: the directories are relative to the project.
  assert.deepEqual(readJson(dir, 'build/apifirst/projects.json'), {
    projects: [{ name: 'summary', dir: 'build/generated/summary', version: '1.4.0-dev.3', env: { CICD_NODE_PUBLISH_DIR: 'out' } }],
  });
});

test('every generator receives the bundled contract that generate publishes, with the version of the libraries', async () => {
  const shipping = TEXT_MODULE.replace("context.write('meta/version.txt'", "context.write('openapi.json', context.contract.openapi);\n    context.write('meta/version.txt'");
  const dir = fixtureProject({ 'modules/text/index.js': shipping });
  assert.equal((await cli(dir, 'generate', '--version', '1.4.0', '--prerelease', 'dev.3')).code, 0);
  const shipped = read(dir, 'build/generated/summary/openapi.json');
  assert.equal(shipped, read(dir, 'build/apifirst/openapi.json'), 'byte for byte the published contract');

  assert.equal((await cli(dir, 'bundle', '--output', path.join(dir, 'out/bundle.json'))).code, 0);
  const bundled = readJson(dir, 'out/bundle.json');
  assert.deepEqual(JSON.parse(shipped), { ...bundled, info: { ...bundled.info, version: '1.4.0-dev.3' } }, 'the contract of apifirst bundle, with the version of the library');
});

test('generate accepts prerelease identifiers, explicit versions and target filters', async () => {
  const dir = fixtureProject();
  assert.equal((await cli(dir, 'generate', '--prerelease', 'dev.7')).code, 0);
  assert.equal(read(dir, 'build/generated/summary/meta/version.txt'), '1.0.0-dev.7\n');
  assert.equal((await cli(dir, 'generate', '--version', '3.2.1', '--target', 'summary')).code, 0);
  assert.equal(read(dir, 'build/generated/summary/meta/version.txt'), '3.2.1\n');

  const server = await cli(dir, 'generate', '--kind', 'server', '--format', 'json');
  assert.deepEqual(JSON.parse(server.out).artifacts, [], 'the fixture only has a client generator');

  const unknown = await cli(dir, 'generate', '--target', 'nope');
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /Unknown target "nope"\. Configured targets: summary\./);
});

test('generate never overwrites a directory it did not create', async () => {
  const dir = fixtureProject();
  mkdirSync(path.join(dir, 'precious/summary'), { recursive: true });
  writeFileSync(path.join(dir, 'precious/summary/notes.txt'), 'hand written');
  const result = await cli(dir, 'generate', '--output', path.join(dir, 'precious'));
  assert.equal(result.code, 2);
  assert.match(result.err, /Refusing to overwrite .*precious\/summary/);
  assert.equal(read(dir, 'precious/summary/notes.txt'), 'hand written');
});

test('generation and analysis refuse an invalid contract', async () => {
  const dir = fixtureProject();
  edit(dir, 'openapi.yaml', 'operationId: listBooks', 'operationId: List_Books');
  assert.equal((await cli(dir, 'generate')).code, 1);
  assert.equal((await cli(dir, 'analyze')).code, 1);
  assert.equal(existsSync(path.join(dir, 'build/generated')), false);
});

test('describe lists modules, generators, profiles, rules and resolved targets', async () => {
  const dir = fixtureProject();
  const text = await cli(dir, 'describe');
  assert.equal(text.code, 0);
  assert.match(text.out, /fixture-text-module@0\.3\.0/);
  assert.match(text.out, /summary: text-summary \[text 2\] -> profile modern/);
  assert.match(text.out, /pagination \(error\) — /);
  assert.match(text.out, /fixture-title-suffix \(error\) — The API title must end with "API"/);
  const json = JSON.parse((await cli(dir, 'describe', '--format', 'json')).out);
  assert.deepEqual(json.generators[0].profiles.map((profile: { id: string }) => profile.id), ['legacy', 'framed', 'modern']);
  assert.ok(json.rules.some((rule: { id: string }) => rule.id === 'pagination'));
  assert.deepEqual(json.targets, [{ id: 'summary', generator: 'text-summary', kind: 'client', language: { name: 'text', version: '2' }, profile: 'modern' }]);
});

test('usage and configuration errors exit with code 2 and a message', async () => {
  const dir = fixtureProject();
  assert.equal((await cli(dir, 'frobnicate')).code, 2);
  assert.equal((await cli(dir, 'validate', '--format', 'xml')).code, 2);
  assert.equal((await cli(dir, 'validate', '--nope')).code, 2);

  const missing = await cli(path.join(dir, 'nowhere'), 'validate');
  assert.equal(missing.code, 2);
  assert.match(missing.err, /No apifirst\.yaml found/);

  writeFileSync(path.join(dir, 'apifirst.yaml'), PROJECT_CONFIG.replace('name: library-api', 'name: Library API'));
  const invalid = await cli(dir, 'validate');
  assert.equal(invalid.code, 2);
  assert.match(invalid.err, /apifirst\.yaml is invalid:\n {2}- \/project\/name must match pattern/);

  // project.license is an SPDX expression: "Apache 2.0" is not one.
  for (const license of ['Apache-2.0', 'MIT OR Apache-2.0', 'GPL-2.0-only WITH Classpath-exception-2.0']) {
    writeFileSync(path.join(dir, 'apifirst.yaml'), PROJECT_CONFIG.replace('  contract: openapi.yaml', `  contract: openapi.yaml\n  license: ${license}`));
    assert.equal((await cli(dir, 'validate')).code, 0, license);
  }
  writeFileSync(path.join(dir, 'apifirst.yaml'), PROJECT_CONFIG.replace('  contract: openapi.yaml', '  contract: openapi.yaml\n  license: Apache 2.0'));
  assert.match((await cli(dir, 'validate')).err, /- \/project\/license must match pattern/);

  writeFileSync(path.join(dir, 'apifirst.yaml'), PROJECT_CONFIG.replace('version: "2"', 'version: "0.5"'));
  const profile = await cli(dir, 'generate');
  assert.equal(profile.code, 2);
  assert.match(profile.err, /has no profile for text 0\.5/);
});
