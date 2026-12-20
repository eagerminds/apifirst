import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TargetConfig } from '../src/config/project.js';
import { loadModules } from '../src/modules/loader.js';
import { resolveTarget } from '../src/modules/profiles.js';
import { sampleObject } from '../src/sdk/samples.js';
import { camelCase, kebabCase, pascalCase, snakeCase, upperSnakeCase } from '../src/sdk/naming.js';
import { apiGroups } from '../src/sdk/codegen.js';
import { generateForTest } from '../src/testing.js';
import type { ModulePack } from '../src/modules/types.js';
import { libraryModel, tempDir } from './support/fixture.js';
import { TEXT_MODULE, fixtureProject } from './support/project.js';

const target = (overrides: Partial<TargetConfig> = {}): TargetConfig => ({
  id: 'summary',
  generator: 'text-summary',
  language: { name: 'text', version: '2' },
  artifact: { name: 'library-summary' },
  ...overrides,
});

test('module packs are loaded from the project and report name and version', async () => {
  const dir = fixtureProject();
  const modules = await loadModules(['./modules/text'], dir);
  assert.deepEqual(modules.packs, { 'fixture-text-module': '0.3.0' });
  assert.deepEqual([...modules.generators.keys()], ['text-summary']);
  assert.deepEqual(modules.rules.map((rule) => rule.id), ['fixture-title-suffix']);
});

test('the profile is selected from the language and framework versions of the target', async () => {
  const modules = await loadModules(['./modules/text'], fixtureProject());
  const profileOf = (config: TargetConfig) => resolveTarget(config, modules).resolved.profile.id;

  assert.equal(profileOf(target({ language: { name: 'text', version: '1.4' } })), 'legacy');
  assert.equal(profileOf(target({ language: { name: 'text', version: '2' } })), 'modern');
  assert.equal(profileOf(target({ language: { name: 'text', version: '3.1' } })), 'modern');
  assert.equal(profileOf(target({ framework: { name: 'frame', version: '3.2' } })), 'framed');
});

test('incompatible language or framework versions are rejected with the supported combinations', async () => {
  const modules = await loadModules(['./modules/text'], fixtureProject());
  assert.throws(
    () => resolveTarget(target({ framework: { name: 'frame', version: '4' } }), modules),
    /no profile for text 2 with frame 4\.\nAvailable profiles:\n {2}- legacy \(language >=1 <2\)\n {2}- framed \(language >=2, frame >=3 <4\)\n {2}- modern/,
  );
  assert.throws(() => resolveTarget(target({ language: { name: 'text', version: '1' }, framework: { name: 'frame', version: '3' } }), modules), /no profile for text 1 with frame 3/);
  assert.throws(() => resolveTarget(target({ language: { name: 'java', version: '17' } }), modules), /produces text, not java/);
  assert.throws(() => resolveTarget(target({ generator: 'nope' }), modules), /unknown generator "nope".*text-summary/s);
});

test('a target leaves out the language only when its generator sets it', async () => {
  const modules = await loadModules(['./modules/text'], fixtureProject());
  const { language: _language, ...rest } = target();
  assert.throws(() => resolveTarget(rest, modules), /^PlatformError: Target "summary": generator "text-summary" needs the language of the library: language: \{ name: text, version: "…" \} \(its profiles cover text >=1 <2, >=2, >=2\)\.$/);
  const text = modules.generators.get('text-summary')!;
  modules.generators.set('text-summary', { ...text, generator: { ...text.generator, languageVersion: '2.1' } });
  const resolved = resolveTarget(rest, modules).resolved;
  assert.deepEqual(resolved.language, { name: 'text', version: '2.1' });
  assert.equal(resolved.profile.id, 'modern');
  assert.deepEqual(resolveTarget(target({ language: { name: 'text', version: '1' } }), modules).resolved.language, { name: 'text', version: '1' }, 'a target that gives it keeps it');
});

test('artifact and options are validated against the schemas of the generator', async () => {
  const modules = await loadModules(['./modules/text'], fixtureProject());
  assert.throws(() => resolveTarget(target({ artifact: {} }), modules), /artifact is invalid:\n {2}- \/ must have required property 'name'/);
  assert.throws(() => resolveTarget(target({ options: { colour: 'red' } }), modules), /options is invalid/);
  assert.equal(resolveTarget(target(), modules).resolved.options.title, 'API summary', 'defaults declared by the schema are applied');
});

test('modules written for another module API version are rejected', async () => {
  const dir = tempDir({ 'old/package.json': '{"name":"old-module","version":"9.0.0","type":"module","main":"index.js"}', 'old/index.js': 'export default { apiVersion: 0, generators: [] };' });
  await assert.rejects(loadModules(['./old'], dir), /"old-module@9\.0\.0" targets module API v0, but this platform provides v1/);
});

test('two modules cannot provide the same generator id, and missing modules are explained', async () => {
  const dir = fixtureProject({ 'copy/package.json': '{"name":"copy-module","version":"1.0.0","type":"module","main":"index.js"}', 'copy/index.js': TEXT_MODULE });
  await assert.rejects(loadModules(['./modules/text', './copy'], dir), /Generator id "text-summary" is provided by both "fixture-text-module" and "copy-module"/);
  await assert.rejects(loadModules(['@eagerminds/not-installed'], dir), /Module package "@eagerminds\/not-installed" is not installed/);
});

test('naming helpers convert between identifier styles', () => {
  for (const input of ['orderLineItem', 'OrderLineItem', 'order_line_item', 'order-line-item', 'ORDER_LINE_ITEM']) {
    assert.equal(camelCase(input), 'orderLineItem');
    assert.equal(pascalCase(input), 'OrderLineItem');
    assert.equal(snakeCase(input), 'order_line_item');
    assert.equal(upperSnakeCase(input), 'ORDER_LINE_ITEM');
    assert.equal(kebabCase(input), 'order-line-item');
  }
  assert.equal(camelCase('Idempotency-Key'), 'idempotencyKey');
  assert.equal(pascalCase('HTTPServerError'), 'HttpServerError');
});

test('samples follow the contract: required, nullable, constraints, examples and discriminators', () => {
  const model = libraryModel();
  assert.deepEqual(sampleObject(model, 'Book', 'full'), {
    id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
    title: 'title',
    subtitle: 'subtitle',
    isbn: '9780306406157',
    pages: 1,
    status: 'DRAFT',
    availability: 'IN_STOCK',
    cover: { kind: 'HARD', dustJacket: true },
  });
  assert.deepEqual(sampleObject(model, 'Book', 'minimal'), {
    id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
    title: 'title',
    isbn: '9780306406157',
    status: 'DRAFT',
    availability: 'IN_STOCK',
  });
  assert.deepEqual(sampleObject(model, 'BookPatch', 'nulls'), { title: 'title', subtitle: null });
  assert.deepEqual(sampleObject(model, 'BookPatch', 'minimal'), {});
  assert.deepEqual(sampleObject(model, 'Paperback', 'full'), { kind: 'SOFT', flaps: true });
});

test('operations are grouped by tag with a uniform shape for every generator', () => {
  const [group] = apiGroups(libraryModel());
  assert.equal(group!.name, 'Books');
  const [list, create, get, update] = group!.operations;
  assert.equal(list!.paramsName, 'ListBooksParams');
  assert.deepEqual(list!.optionParams.map((parameter) => parameter.name), ['status', 'sort', 'page', 'size']);
  assert.equal(list!.paramsRequired, false);
  assert.equal(create!.paramsName, undefined);
  assert.equal(create!.successStatus, 201);
  assert.equal(create!.body?.kind, 'json');
  assert.deepEqual(get!.pathParams.map((parameter) => parameter.name), ['bookId']);
  assert.equal(update!.body?.mediaType, 'application/merge-patch+json');
  assert.deepEqual(update!.errors.map((response) => response.status), ['400', '401', '404', '500']);
});

test('a generator that does not declare events refuses a contract that has them', async () => {
  const pack: ModulePack = {
    apiVersion: 1,
    generators: [
      {
        id: 'operations-only',
        kind: 'client',
        language: 'text',
        description: 'Knows operations and schemas, not events.',
        profiles: [{ id: 'any', description: 'Any version', language: '>=1', settings: {} }],
        artifactSchema: { type: 'object' },
        generate(context) {
          context.artifact({ ecosystem: 'text', coordinates: {}, version: '1', toolchain: {} });
        },
      },
    ],
  };
  const target = { generator: 'operations-only', language: { name: 'text', version: '1' }, artifact: {} };
  await assert.rejects(generateForTest({ pack, target }), /generator "operations-only" \(pack-under-test\) does not generate events, and the contract declares 2 \(webhooks\)/);
  const withoutEvents = (await import('../src/testing.js')).SAMPLE_CONTRACT.replace(/\nwebhooks:[\s\S]*?\ncomponents:/, '\ncomponents:');
  assert.ok(await generateForTest({ pack, target, contract: withoutEvents }));
});
