import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Ajv } from 'ajv';
import { buildModel } from '../src/model/build.js';
import { corporateRules } from '../src/standards/corporate.js';
import { scanExceptions, unusedExceptions, type ExceptionDeclaration, type StandardsSettings } from '../src/standards/exceptions.js';
import { runRules, type Rule } from '../src/standards/rule.js';
import { libraryDocument, type Doc } from './support/fixture.js';

const OAUTH = { rules: ['property-name-camel-case'], reason: 'Format set by OAuth 2.0 (RFC 6749, section 5.1)' };

/** Lints a variant of the fixture applying the exceptions of the project settings. */
function lint(mutate: (doc: Doc) => void, settings: StandardsSettings = {}, rules: Rule[] = corporateRules) {
  const document = libraryDocument(mutate);
  const { model, findings: modelFindings } = buildModel(document);
  const scan = scanExceptions(settings.exceptions ?? [], model, document, rules);
  const findings = runRules(rules, settings.rules ?? {}, { document, model }, scan.exempts);
  return { findings, modelFindings, errors: scan.findings, exceptions: scan.exceptions, unused: unusedExceptions(scan.exceptions, settings) };
}

const snakeCaseBook = (doc: Doc) => (doc.components.schemas.Book.properties.page_count = { type: 'integer' });

test('an exception for a schema silences the rule in its properties and not in other schemas', () => {
  const result = lint(
    (doc) => {
      snakeCaseBook(doc);
      doc.components.schemas.BookCreate.properties.page_count = { type: 'integer' };
    },
    { exceptions: [{ ...OAUTH, schema: 'Book' }] },
  );
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.findings.map((finding) => [finding.rule, finding.pointer]), [['property-name-camel-case', '/components/schemas/BookCreate/properties/page_count']]);
  assert.equal(result.exceptions.length, 1);
  assert.deepEqual(result.exceptions[0]!.target, { kind: 'schema', name: 'Book' });
  assert.deepEqual(result.exceptions[0]!.silenced.map((finding) => finding.pointer), ['/components/schemas/Book/properties/page_count']);
  assert.deepEqual(result.unused, []);
});

test('an exception for an operation silences the rule only in that operation, and a path covers its operations', () => {
  const plainErrors = (doc: Doc) => {
    doc.paths['/books'].get.responses['500'] = { description: 'Error.', content: { 'application/json': { schema: { type: 'object' } } } };
    doc.paths['/books'].post.responses['500'] = { description: 'Error.', content: { 'application/json': { schema: { type: 'object' } } } };
  };
  const exception = { rules: ['error-response-problem-json'], reason: 'Errors in the format of the legacy system' };
  const operation = lint(plainErrors, { exceptions: [{ ...exception, operation: 'listBooks' }] });
  assert.deepEqual(operation.findings.map((finding) => [finding.rule, finding.pointer]), [['error-response-problem-json', '/paths/~1books/post']]);

  const path = lint(plainErrors, { exceptions: [{ ...exception, path: '/books' }] });
  assert.deepEqual(path.findings, []);
  assert.equal(path.exceptions[0]!.silenced.length, 2);
});

test('an operation covers the schemas it declares inline, and an inline schema can be named by its generated name', () => {
  const inlineBody = (doc: Doc) => {
    doc.paths['/books'].post.requestBody.content['application/json'].schema = { type: 'object', properties: { page_count: { type: 'integer' } } };
  };
  const byOperation = lint(inlineBody, { exceptions: [{ rules: ['inline-schema-name', 'property-name-camel-case'], reason: 'Legacy body', operation: 'createBook' }] });
  assert.deepEqual(byOperation.findings, []);
  assert.deepEqual(byOperation.exceptions[0]!.silenced.map((finding) => finding.rule).sort(), ['inline-schema-name', 'property-name-camel-case']);

  const bySchema = lint(inlineBody, { exceptions: [{ rules: ['inline-schema-name'], reason: 'The generated name is fine', schema: 'CreateBookRequest' }] });
  assert.deepEqual(bySchema.findings.map((finding) => finding.rule), ['property-name-camel-case']);
});

test('an exception is not inherited through $ref', () => {
  // The operation returning books is exempted, but Book is a shared schema: it needs its own exception.
  const result = lint(snakeCaseBook, { exceptions: [{ ...OAUTH, operation: 'listBooks' }] });
  assert.deepEqual(result.findings.map((finding) => finding.rule), ['property-name-camel-case']);
  assert.deepEqual(result.unused.map((finding) => [finding.rule, finding.pointer]), [['unused-standards-exception', '/standards/exceptions/0']]);
});

test('an exception for an event covers its webhooks entry', () => {
  const result = lint((doc) => delete doc.webhooks['book.published'].post.summary, { exceptions: [{ rules: ['event-summary'], reason: 'Described by the provider', event: 'book.published' }] });
  assert.deepEqual(result.errors, []);
  assert.equal(result.exceptions[0]!.silenced.length, 1);
});

test('declarations that name unknown rules or elements, or rules that cannot be exempted, are errors and silence nothing', () => {
  const cases: Array<[declaration: ExceptionDeclaration, message: RegExp]> = [
    [{ rules: ['no-such-rule'], reason: 'x', schema: 'Book' }, /"no-such-rule" is not a rule/],
    [{ rules: ['model/union-discriminator'], reason: 'x', schema: 'Book' }, /cannot be exempted: it checks what the contract needs/],
    [{ rules: ['structure/openapi'], reason: 'x', schema: 'Book' }, /cannot be exempted/],
    [{ rules: ['target/java-client'], reason: 'x', schema: 'Book' }, /cannot be exempted/],
    [{ ...OAUTH, schema: 'Novel' }, /The contract has no schema "Novel"/],
    [{ ...OAUTH, operation: 'deleteBook' }, /no operation with operationId "deleteBook"/],
    [{ ...OAUTH, path: '/novels' }, /no path "\/novels"/],
    [{ ...OAUTH, event: 'book.burnt' }, /no event "book.burnt"/],
  ];
  for (const [declaration, message] of cases) {
    const result = lint(snakeCaseBook, { exceptions: [declaration] });
    assert.ok(result.errors.some((finding) => finding.rule === 'config/standards-exception' && message.test(finding.message)), `${JSON.stringify(declaration)}: ${message}`);
    assert.ok(result.errors.every((finding) => finding.severity === 'error' && finding.pointer === '/standards/exceptions/0'));
    assert.deepEqual(result.exceptions, []);
    assert.ok(result.findings.some((finding) => finding.rule === 'property-name-camel-case'), 'the finding is still reported');
  }
});

test('the configuration schema requires rules, a reason and exactly one element', () => {
  const schema = JSON.parse(readFileSync(new URL('../../schemas/apifirst.schema.json', import.meta.url), 'utf8')) as object;
  const validate = new Ajv({ allErrors: true }).compile(schema);
  const config = (exception: unknown) => ({
    apiVersion: 'apifirst/v1',
    project: { name: 'library-api', contract: 'openapi.yaml' },
    standards: { exceptions: [exception] },
    modules: [],
    targets: [],
  });
  assert.ok(validate(config({ ...OAUTH, schema: 'Book' })), JSON.stringify(validate.errors));
  for (const invalid of [
    { ...OAUTH },
    { ...OAUTH, schema: 'Book', operation: 'listBooks' },
    { rules: [], reason: 'x', schema: 'Book' },
    { rules: ['property-name-camel-case'], reason: '  ', schema: 'Book' },
    { rules: ['property-name-camel-case'], schema: 'Book' },
    { ...OAUTH, schema: 'Book', scope: 'all' },
  ]) {
    assert.equal(validate(config(invalid)), false, JSON.stringify(invalid));
  }
});

test('rules contributed by modules admit exceptions unless they say otherwise', () => {
  const custom = (exceptions?: boolean): Rule => ({
    id: 'no-books',
    description: 'A rule contributed by a module pack.',
    severity: 'error',
    ...(exceptions !== undefined ? { exceptions } : {}),
    check: ({ report }) => report('/paths/~1books/get', 'Books are not allowed.'),
  });
  const settings = { exceptions: [{ rules: ['no-books'], reason: 'Legacy endpoint', operation: 'listBooks' }] };
  assert.deepEqual(lint(() => {}, settings, [custom()]).findings, []);
  assert.match(lint(() => {}, settings, [custom(false)]).errors[0]!.message, /admits no exceptions/);
});

test('every corporate standard admits exceptions, operation-security included', () => {
  for (const rule of corporateRules) assert.notEqual(rule.exceptions, false, rule.id);
  const result = lint((doc) => delete doc.security, { exceptions: [{ rules: ['operation-security'], reason: 'Protected by the gateway', operation: 'listBooks' }] });
  assert.deepEqual(result.errors, []);
  assert.equal(result.exceptions[0]!.silenced.length, 1);
});

test('the warning for an exception that silences nothing can be configured', () => {
  const exceptions = [{ ...OAUTH, schema: 'Book' }];
  assert.equal(lint(() => {}, { exceptions }).unused[0]!.severity, 'warning');
  assert.equal(lint(() => {}, { exceptions, rules: { 'unused-standards-exception': 'error' } }).unused[0]!.severity, 'error');
  assert.deepEqual(lint(() => {}, { exceptions, rules: { 'unused-standards-exception': 'off' } }).unused, []);
});

test('names that become the same identifier in generated code are a model error', () => {
  const { modelFindings } = lint((doc) => {
    doc.components.schemas.Book.properties.page_count = { type: 'integer' };
    doc.components.schemas.Book.properties.pageCount = { type: 'integer' };
    doc.components.schemas.BookStatus.enum.push('draft');
    doc.paths['/books'].get.parameters.push({ name: 'Page', in: 'query', schema: { type: 'integer' } });
  });
  const collisions = modelFindings.filter((finding) => finding.rule === 'model/identifier-collision');
  assert.deepEqual(
    collisions.map((finding) => finding.message),
    [
      'Properties "page_count" and "pageCount" of "Book" become the same identifier in generated code.',
      'Values "DRAFT" and "draft" of enum "BookStatus" become the same identifier in generated code.',
      'Parameters "page" and "Page" of listBooks become the same identifier in generated code.',
    ],
  );
});
