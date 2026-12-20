import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateStructure } from '../src/contract/structure.js';
import { buildModel } from '../src/model/build.js';
import { isTriState, schemaUsage } from '../src/model/helpers.js';
import type { ObjectSchema, UnionSchema } from '../src/model/types.js';
import { libraryDocument, libraryModel, type Doc } from './support/fixture.js';

function schemaOf(properties: Doc, extra: Doc = {}): ObjectSchema {
  const { model } = buildModel(
    libraryDocument((doc) => {
      doc.components.schemas.Sample = { type: 'object', properties, ...extra };
    }),
  );
  return model.schemas.Sample as ObjectSchema;
}

test('the fixture is a structurally valid contract without unsupported constructs', async () => {
  assert.deepEqual(await validateStructure(libraryDocument()), []);
  assert.deepEqual(buildModel(libraryDocument()).findings, []);
});

test('operations keep contract order and merge path-level parameters', () => {
  const model = libraryModel();
  assert.deepEqual(
    model.operations.map((operation) => `${operation.method} ${operation.path} ${operation.id}`),
    ['get /books listBooks', 'post /books createBook', 'get /books/{bookId} getBook', 'patch /books/{bookId} updateBook'],
  );
  const getBook = model.operations[2]!;
  assert.deepEqual(getBook.parameters.map((parameter) => [parameter.name, parameter.in, parameter.required]), [['bookId', 'path', true]]);
  assert.deepEqual(getBook.security, [{ bearerAuth: [] }]);
});

test('nullable is normalized from OpenAPI 3.0 and 3.1 syntax', () => {
  const schema = schemaOf({
    a: { type: 'string', nullable: true },
    b: { type: ['string', 'null'] },
    c: { oneOf: [{ $ref: '#/components/schemas/Book' }, { type: 'null' }] },
    d: { allOf: [{ $ref: '#/components/schemas/Book' }], nullable: true },
    e: { type: 'string' },
  });
  assert.deepEqual(schema.properties.map((property) => property.type.nullable), [true, true, true, true, false]);
  assert.deepEqual(schema.properties[2]!.type.type, { kind: 'ref', name: 'Book' });
  assert.deepEqual(schema.properties[3]!.type.type, { kind: 'ref', name: 'Book' });
});

test('exclusive bounds are normalized from OpenAPI 3.0 and 3.1 syntax', () => {
  const schema = schemaOf({
    v30: { type: 'number', minimum: 0, exclusiveMinimum: true },
    v31: { type: 'number', exclusiveMinimum: 0 },
  });
  const expected = { minimum: 0, exclusiveMinimum: true };
  assert.deepEqual(schema.properties[0]!.type.constraints, expected);
  assert.deepEqual(schema.properties[1]!.type.constraints, expected);
});

test('optional, nullable and tri-state properties are distinguished', () => {
  const patch = libraryModel().schemas.BookPatch as ObjectSchema;
  const [title, subtitle] = patch.properties;
  assert.equal(isTriState(title!), false, 'optional but not nullable: absent or value');
  assert.equal(isTriState(subtitle!), true, 'optional and nullable: absent, null or value');
  const book = libraryModel().schemas.Book as ObjectSchema;
  assert.equal(isTriState(book.properties.find((property) => property.name === 'title')!), false);
});

test('named primitive schemas are inlined and maps are recognized', () => {
  const { model, findings } = buildModel(
    libraryDocument((doc) => {
      doc.components.schemas.Isbn = { type: 'string', pattern: '^[0-9]{13}$', example: '9780306406157' };
      doc.components.schemas.Labels = { type: 'object', additionalProperties: { type: 'string' } };
      doc.components.schemas.Sample = {
        type: 'object',
        properties: { isbn: { $ref: '#/components/schemas/Isbn' }, labels: { $ref: '#/components/schemas/Labels' } },
      };
    }),
  );
  assert.deepEqual(findings, []);
  assert.equal(model.schemas.Isbn, undefined);
  const sample = model.schemas.Sample as ObjectSchema;
  assert.deepEqual(sample.properties[0]!.type.type, { kind: 'string' });
  assert.equal(sample.properties[0]!.type.constraints.pattern, '^[0-9]{13}$');
  assert.equal(sample.properties[1]!.type.type.kind, 'map');
});

test('allOf is merged into one object', () => {
  const { model, findings } = buildModel(
    libraryDocument((doc) => {
      doc.components.schemas.Audited = { type: 'object', required: ['createdAt'], properties: { createdAt: { type: 'string', format: 'date-time' } } };
      doc.components.schemas.Sample = {
        allOf: [{ $ref: '#/components/schemas/Audited' }, { type: 'object', required: ['name'], properties: { name: { type: 'string' } } }],
      };
    }),
  );
  assert.deepEqual(findings, []);
  const sample = model.schemas.Sample as ObjectSchema;
  assert.deepEqual(sample.properties.map((property) => [property.name, property.required]), [['createdAt', true], ['name', true]]);
});

test('union variants know their discriminator value', () => {
  const model = libraryModel();
  assert.deepEqual((model.schemas.Hardcover as ObjectSchema).discriminator, { propertyName: 'kind', value: 'HARD', union: 'Cover' });
  assert.deepEqual(model.schemas.Cover, {
    kind: 'union',
    name: 'Cover',
    pointer: '/components/schemas/Cover',
    origin: 'components',
    variants: ['Hardcover', 'Paperback'],
    discriminator: { propertyName: 'kind', mapping: { HARD: 'Hardcover', SOFT: 'Paperback' } },
    description: 'Cover of the book.',
  });
});

test('schema usage tells requests from responses', () => {
  const usage = schemaUsage(libraryModel());
  assert.deepEqual(usage.get('SortOrder'), { request: true, response: false, event: false });
  assert.deepEqual(usage.get('Availability'), { request: false, response: true, event: true });
  assert.deepEqual(usage.get('BookStatus'), { request: true, response: true, event: true });
  assert.deepEqual(usage.get('Hardcover'), { request: true, response: true, event: true });
});

test('constructs generators cannot represent are reported, not silently dropped', () => {
  const cases: Array<[string, (doc: Doc) => void]> = [
    ['model/union-discriminator', (doc) => {
      delete doc.components.schemas.Cover.discriminator;
      doc.components.schemas.Paperback.properties.kind = { type: 'string' };
    }],
    ['model/union-variant', (doc) => doc.components.schemas.Cover.oneOf.push({ type: 'string' })],
    ['model/schema-name', (doc) => (doc.components.schemas.Book.properties.author = { title: 'Book', type: 'object', properties: { name: { type: 'string' } } })],
    ['model/union-discriminator', (doc) => (doc.components.schemas.Paperback.required = [])],
    ['model/unsupported-anyof', (doc) => {
      doc.components.schemas.Cover.anyOf = doc.components.schemas.Cover.oneOf;
      delete doc.components.schemas.Cover.oneOf;
    }],
    ['model/operation-id', (doc) => delete doc.paths['/books'].get.operationId],
    ['model/operation-id', (doc) => (doc.paths['/books'].post.operationId = 'listBooks')],
    ['model/path-parameter', (doc) => (doc.paths['/books/{bookId}'].parameters = [])],
    ['model/unsupported-parameter', (doc) => doc.paths['/books'].get.parameters.push({ name: 'session', in: 'cookie', schema: { type: 'string' } })],
    ['model/unresolved-ref', (doc) => (doc.components.schemas.Book.properties.cover = { $ref: '#/components/schemas/Nope' })],
    ['model/required-property', (doc) => doc.components.schemas.Book.required.push('ghost')],
    ['model/additional-properties', (doc) => (doc.components.schemas.Book.additionalProperties = { type: 'string' })],
    ['model/multiple-types', (doc) => (doc.components.schemas.Book.properties.title = { type: ['string', 'integer'] })],
  ];
  for (const [rule, mutate] of cases) {
    const { findings } = buildModel(libraryDocument(mutate));
    assert.ok(findings.some((finding) => finding.rule === rule && finding.severity === 'error'), `expected ${rule}, got ${JSON.stringify(findings)}`);
  }
});

test('structural validation rejects documents that are not valid OpenAPI', async () => {
  const unsupported = await validateStructure(libraryDocument((doc) => (doc.openapi = '2.0')));
  assert.equal(unsupported[0]?.rule, 'structure/openapi-version');

  const invalid = await validateStructure(libraryDocument((doc) => (doc.paths['/books'].get.respones = {})));
  assert.ok(invalid.length > 0);
  assert.ok(invalid.every((finding) => finding.rule === 'structure/schema' && finding.pointer.startsWith('/paths/~1books/get')), JSON.stringify(invalid));
});

test('OpenAPI 3.0 documents are supported', async () => {
  const doc = libraryDocument((document) => {
    document.openapi = '3.0.3';
    delete document.webhooks; // OpenAPI 3.1 only
    document.components.schemas.Book.properties.subtitle = { type: 'string', nullable: true, maxLength: 200 };
    document.components.schemas.Book.properties.isbn = { type: 'string', pattern: '^[0-9]{13}$', example: '9780306406157' };
    document.components.schemas.BookCreate.properties.isbn = { type: 'string', pattern: '^[0-9]{13}$', example: '9780306406157' };
    document.components.schemas.BookPatch.properties.subtitle = { type: 'string', nullable: true, maxLength: 200 };
  });
  assert.deepEqual(await validateStructure(doc), []);
  const { model, findings } = buildModel(doc);
  assert.deepEqual(findings, []);
  assert.equal((model.schemas.BookPatch as ObjectSchema).properties[1]!.type.nullable, true);
});

test('operations with several success responses or response headers return a typed result', async () => {
  const { viewOf } = await import('../src/sdk/codegen.js');
  const model = libraryModel((doc) => {
    const get = doc.paths['/books/{bookId}'].get;
    get.responses['200'].headers = { ETag: { required: true, schema: { type: 'string' } }, 'Content-Type': { schema: { type: 'string' } }, 'Cache-Control': { schema: { type: 'string' } } };
    get.responses['304'] = { description: 'Not modified.', headers: { ETag: { required: true, schema: { type: 'string' } } } };
  });
  const view = viewOf(model.operations.find((operation) => operation.id === 'getBook')!);
  assert.equal(view.resultForm, true);
  assert.deepEqual(view.outcomes.map((outcome) => outcome.status), [200, 304]);
  assert.deepEqual(view.outcomes[0]!.headers.map((header) => [header.name, header.key, header.required]), [['ETag', 'etag', true], ['Cache-Control', 'cacheControl', false]], 'Content-Type is ignored, as OpenAPI says');

  const simple = viewOf(model.operations.find((operation) => operation.id === 'listBooks')!);
  assert.equal(simple.resultForm, false, 'one success status and no headers: the body alone, as before');
});

// ---------------------------------------------------------------- events (webhooks)

const findingsOf = (mutate: (doc: Doc) => void): string[] => buildModel(libraryDocument(mutate)).findings.map((finding) => `${finding.rule} ${finding.pointer}`);

test('webhooks become events: name, operationId, JSON payload and example', () => {
  const model = libraryModel();
  assert.deepEqual(
    model.events.map((event) => [event.name, event.id, event.payload.mediaType, event.payload.type.type]),
    [
      ['book.published', 'bookPublished', 'application/json', { kind: 'ref', name: 'Book' }],
      ['book.withdrawn', 'bookWithdrawn', 'application/json', { kind: 'ref', name: 'BookWithdrawal' }],
    ],
  );
  assert.equal(model.events[0]!.summary, 'A book was published');
  assert.equal(model.events[0]!.example, undefined);
  assert.deepEqual(model.events[1]!.example, { bookId: '9b2f6a1e-4c3d-4e5f-8a7b-1c2d3e4f5a6b', reason: 'Damaged copy', withdrawnAt: '2026-03-01T09:00:00Z' });
  assert.equal(model.events[1]!.pointer, '/webhooks/book.withdrawn/post');
  const usage = schemaUsage(model);
  assert.deepEqual(usage.get('BookWithdrawal'), { request: false, response: false, event: true });
  assert.equal(usage.get('Hardcover')!.event, true, 'schemas reachable from a payload travel in events');
});

test('an event declared in components.pathItems is resolved', () => {
  const model = libraryModel((doc) => {
    doc.components.pathItems = { Withdrawn: doc.webhooks['book.withdrawn'] };
    doc.webhooks['book.withdrawn'] = { $ref: '#/components/pathItems/Withdrawn' };
  });
  assert.equal(model.events[1]!.id, 'bookWithdrawn');
  assert.equal(model.events[1]!.pointer, '/components/pathItems/Withdrawn/post');
});

test('what an event cannot be generated with is rejected, not ignored', () => {
  const withdrawn = (doc: Doc) => doc.webhooks['book.withdrawn'].post;
  const at = '/webhooks/book.withdrawn/post';
  assert.deepEqual(findingsOf((doc) => (doc.webhooks['book.withdrawn'].get = withdrawn(doc))), ['model/event-operation /webhooks/book.withdrawn']);
  assert.deepEqual(findingsOf((doc) => (withdrawn(doc).parameters = [{ name: 'X-Signature', in: 'header', schema: { type: 'string' } }])), [`model/event-parameters ${at}`]);
  assert.deepEqual(findingsOf((doc) => (withdrawn(doc).security = [{ bearerAuth: [] }])), [`model/event-security ${at}/security`]);
  assert.deepEqual(findingsOf((doc) => (withdrawn(doc).responses = { '200': { description: 'Ack.', content: { 'application/json': { schema: { type: 'object' } } } } })), [`model/event-reply ${at}/responses/200`]);
  assert.deepEqual(findingsOf((doc) => delete withdrawn(doc).requestBody), [`model/event-payload ${at}`]);
  assert.deepEqual(findingsOf((doc) => (withdrawn(doc).requestBody.content = { 'text/plain': { schema: { type: 'string' } } })), [`model/event-payload ${at}/requestBody/content`]);
  assert.deepEqual(findingsOf((doc) => (withdrawn(doc).requestBody.content['application/json'].schema = { $ref: '#/components/schemas/BookStatus' })), [`model/event-payload ${at}/requestBody/content/application~1json/schema`]);
  assert.deepEqual(findingsOf((doc) => delete withdrawn(doc).operationId), [`model/operation-id ${at}`]);
  assert.deepEqual(findingsOf((doc) => (withdrawn(doc).operationId = 'getBook')), [`model/operation-id ${at}`], 'operations and events share the operationIds');
  assert.deepEqual(findingsOf((doc) => (doc.webhooks['book-withdrawn'] = doc.webhooks['book.withdrawn'])).filter((finding) => finding.startsWith('model/identifier-collision')), ['model/identifier-collision /webhooks/book-withdrawn']);
});

test('callbacks are rejected: the messages an API emits are described as events', () => {
  const callbacks = { onPublished: { '{$request.body#/callback}': { post: { responses: { '200': { description: 'Ack.' } } } } } };
  assert.deepEqual(findingsOf((doc) => (doc.paths['/books'].post.callbacks = callbacks)), ['model/unsupported-callbacks /paths/~1books/post/callbacks']);
});

test('inline objects, enumerations and unions get a name: their title, or one composed from where they are used', () => {
  const { model, findings } = buildModel(
    libraryDocument((doc) => {
      doc.components.schemas.Book.properties.author = { type: 'object', properties: { name: { type: 'string' } } };
      doc.components.schemas.Book.properties.genre = { type: 'string', enum: ['NOVEL', 'ESSAY'] };
      doc.components.schemas.Book.properties.tags = { type: 'array', items: { type: 'object', properties: { label: { type: 'string' } } } };
      doc.components.schemas.Book.properties.ratings = { type: 'object', additionalProperties: { type: 'object', properties: { stars: { type: 'integer' } } } };
      doc.components.schemas.BookCreate.properties.genre = { title: 'Genre', type: 'string', enum: ['NOVEL', 'ESSAY'] };
      doc.paths['/books'].post.requestBody.content['application/json'].schema = { type: 'object', properties: { title: { type: 'string' } } };
      doc.paths['/books'].post.responses['201'].content['application/json'].schema = { type: 'object', properties: { id: { type: 'string' } } };
      doc.paths['/books'].get.parameters.push({ name: 'format', in: 'query', schema: { type: 'string', enum: ['EBOOK', 'PRINT'] } });
      // A composed name that is taken gets a number.
      doc.components.schemas.BookCreate.properties.author = { type: 'object', properties: { name: { type: 'string' } } };
      doc.components.schemas.BookCreateAuthor = { type: 'object', properties: {} };
    }),
  );
  assert.deepEqual(findings, []);
  const origin = (name: string) => [model.schemas[name]?.kind, model.schemas[name]?.origin, model.schemas[name]?.pointer];
  assert.deepEqual(origin('BookAuthor'), ['object', 'generated', '/components/schemas/Book/properties/author']);
  assert.deepEqual(origin('BookGenre'), ['enum', 'generated', '/components/schemas/Book/properties/genre']);
  assert.deepEqual(origin('BookTagsInner'), ['object', 'generated', '/components/schemas/Book/properties/tags/items']);
  assert.deepEqual(origin('BookRatingsValue'), ['object', 'generated', '/components/schemas/Book/properties/ratings/additionalProperties']);
  assert.deepEqual(origin('Genre'), ['enum', 'title', '/components/schemas/BookCreate/properties/genre']);
  assert.deepEqual(origin('CreateBookRequest'), ['object', 'generated', '/paths/~1books/post/requestBody/content/application~1json/schema']);
  assert.deepEqual(origin('CreateBook201Response'), ['object', 'generated', '/paths/~1books/post/responses/201/content/application~1json/schema']);
  assert.deepEqual(origin('ListBooksFormatParameter'), ['enum', 'generated', '/paths/~1books/get/parameters/4/schema']);
  assert.deepEqual(origin('BookCreateAuthor2'), ['object', 'generated', '/components/schemas/BookCreate/properties/author']);
  assert.equal(model.schemas.Book?.origin, 'components');
  const author = (model.schemas.Book as ObjectSchema).properties.find((property) => property.name === 'author');
  assert.deepEqual(author?.type.type, { kind: 'ref', name: 'BookAuthor' });
});

test('a union without a discriminator is told apart by a required property each variant fixes to a constant', () => {
  const { model, findings } = buildModel(
    libraryDocument((doc) => {
      delete doc.components.schemas.Cover.discriminator;
      // An inline variant takes its name from the constant.
      doc.components.schemas.Cover.oneOf.push({ type: 'object', required: ['kind'], properties: { kind: { const: 'DIGITAL' }, format: { type: 'string' } } });
    }),
  );
  assert.deepEqual(findings, []);
  assert.deepEqual((model.schemas.Cover as UnionSchema).discriminator, { propertyName: 'kind', mapping: { HARD: 'Hardcover', SOFT: 'Paperback', DIGITAL: 'CoverDigital' } });
  assert.deepEqual((model.schemas.CoverDigital as ObjectSchema).discriminator, { propertyName: 'kind', value: 'DIGITAL', union: 'Cover' });

  const ambiguous = buildModel(
    libraryDocument((doc) => {
      delete doc.components.schemas.Cover.discriminator;
      doc.components.schemas.Paperback.properties.kind = { type: 'string', enum: ['HARD'] };
    }),
  );
  assert.match(ambiguous.findings.map((finding) => finding.message).join('\n'), /Union "Cover" needs a discriminator to tell its variants apart/);
  assert.ok(!ambiguous.findings.some((finding) => finding.message.includes('""')), 'no message names an empty property');
});

test('a schema can be a variant of several unions when it carries the same discriminator in all', () => {
  const { model, findings } = buildModel(
    libraryDocument((doc) => {
      doc.components.schemas.PrintedCover = { oneOf: [{ $ref: '#/components/schemas/Hardcover' }, { $ref: '#/components/schemas/Paperback' }] };
    }),
  );
  assert.deepEqual(findings, []);
  assert.deepEqual(Object.keys((model.schemas.PrintedCover as UnionSchema).discriminator.mapping), ['HARD', 'SOFT']);
});
