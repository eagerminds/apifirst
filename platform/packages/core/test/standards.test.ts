import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Ajv } from 'ajv';
import { buildModel } from '../src/model/build.js';
import { corporateRules } from '../src/standards/corporate.js';
import { runRules, type RuleSetting } from '../src/standards/rule.js';
import { libraryDocument, type Doc } from './support/fixture.js';

function lint(mutate?: (doc: Doc) => void, settings: Record<string, RuleSetting> = {}, releasedVersion?: string) {
  const document = libraryDocument(mutate);
  const { model } = buildModel(document);
  return runRules(corporateRules, settings, { document, model, ...(releasedVersion ? { releasedVersion } : {}) });
}

test('a contract that follows the standards produces no findings', () => {
  assert.deepEqual(lint(), []);
});

test('every rule has a unique id and a description', () => {
  const ids = corporateRules.map((rule) => rule.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(corporateRules.every((rule) => rule.description.length > 20));
});

const VIOLATIONS: Array<[rule: string, mutate: (doc: Doc) => void]> = [
  ['info-version', (doc) => (doc.info.version = 'v1')],
  ['path-kebab-case', (doc) => {
    doc.paths['/Book_Shelves/'] = doc.paths['/books'];
    delete doc.paths['/books'];
  }],
  ['operation-id-camel-case', (doc) => (doc.paths['/books'].get.operationId = 'List_Books')],
  ['schema-name-pascal-case', (doc) => {
    doc.components.schemas.book_page = doc.components.schemas.BookPage;
    doc.paths['/books'].get.responses['200'].content['application/json'].schema.$ref = '#/components/schemas/book_page';
  }],
  ['property-name-camel-case', (doc) => (doc.components.schemas.Book.properties.page_count = { type: 'integer' })],
  ['parameter-name-case', (doc) => doc.paths['/books'].get.parameters.push({ name: 'x-trace', in: 'header', schema: { type: 'string', maxLength: 10 } })],
  ['enum-value-upper-snake-case', (doc) => doc.components.schemas.BookStatus.enum.push('outOfPrint')],
  ['operation-single-tag', (doc) => (doc.paths['/books'].get.tags = ['Books', 'Other'])],
  ['operation-single-tag', (doc) => (doc.paths['/books'].get.tags = ['Undeclared'])],
  ['operation-summary', (doc) => delete doc.paths['/books'].get.summary],
  ['operation-success-response', (doc) => delete doc.paths['/books'].get.responses['200']],
  ['redirect-location', (doc) => (doc.paths['/books/{bookId}'].get.responses['302'] = { description: 'Moved.' })],
  ['redirect-location', (doc) => (doc.paths['/books/{bookId}'].get.responses['307'] = { description: 'Moved.', headers: { Location: { schema: { type: 'string' } } } })],
  ['not-modified-conditional', (doc) => (doc.paths['/books/{bookId}'].get.responses['304'] = { description: 'Not modified.' })],
  ['operation-error-responses', (doc) => delete doc.paths['/books/{bookId}'].get.responses['404']],
  ['operation-error-responses', (doc) => delete doc.paths['/books'].post.responses['400']],
  ['operation-error-responses', (doc) => delete doc.paths['/books'].post.responses['500']],
  ['error-response-problem-json', (doc) => {
    doc.components.responses.Error.content = { 'application/json': { schema: { $ref: '#/components/schemas/Problem' } } };
  }],
  ['operation-security', (doc) => delete doc.security],
  ['operation-security', (doc) => (doc.paths['/books'].get.security = [{ ghost: [] }])],
  ['pagination', (doc) => doc.paths['/books'].get.parameters.splice(2, 1)],
  ['pagination', (doc) => delete doc.paths['/books'].get.parameters[3].schema.maximum],
  ['pagination', (doc) => delete doc.components.schemas.BookPage.properties.totalItems],
  ['patch-merge-patch', (doc) => {
    const body = doc.paths['/books/{bookId}'].patch.requestBody;
    body.content = { 'application/json': body.content['application/merge-patch+json'] };
  }],
  ['patch-merge-patch', (doc) => (doc.components.schemas.BookPatch.required = ['title'])],
  ['discriminator-mapping', (doc) => {
    delete doc.components.schemas.Cover.discriminator.mapping.SOFT;
    doc.components.schemas.Paperback.properties.kind = { type: 'string' };
  }],
  ['pattern-requires-example', (doc) => delete doc.components.schemas.Book.properties.isbn.examples],
  ['request-string-max-length', (doc) => delete doc.components.schemas.BookCreate.properties.title.maxLength],
  ['schema-description', (doc) => delete doc.components.schemas.Book.description],
];

for (const [rule, mutate] of VIOLATIONS) {
  test(`rule ${rule} detects its violation (${mutate.toString().replace(/\s+/g, ' ').slice(9, 70)}...)`, () => {
    const findings = lint(mutate);
    assert.ok(findings.some((finding) => finding.rule === rule), `expected a "${rule}" finding, got ${JSON.stringify(findings.map((finding) => finding.rule))}`);
  });
}

test('an operation is public when it declares an empty security list, as OpenAPI defines', () => {
  const findings = lint((doc) => {
    doc.paths['/books'].get.security = [];
    delete doc.paths['/books'].get.responses['401'];
  });
  assert.deepEqual(findings, []);
  // Without root security, an operation that declares none is not public by declaration.
  const undeclared = lint((doc) => {
    delete doc.security;
    doc.paths['/books'].get.security = [];
  });
  assert.deepEqual([...new Set(undeclared.filter((finding) => finding.rule === 'operation-security').map((finding) => finding.message.split(' ')[0]))], ['createBook', 'getBook', 'updateBook']);
});

test('inline schemas without a title are reported with the name they are generated with', () => {
  const findings = lint((doc) => {
    doc.components.schemas.Book.properties.genre = { type: 'string', enum: ['NOVEL', 'ESSAY'] };
    doc.components.schemas.BookCreate.properties.genre = { title: 'Genre', type: 'string', enum: ['NOVEL', 'ESSAY'] };
  });
  assert.deepEqual(
    findings.filter((finding) => finding.rule === 'inline-schema-name').map((finding) => [finding.pointer, finding.message]),
    [['/components/schemas/Book/properties/genre', 'Inline enumeration without a name, generated as "BookGenre"; name it with a title or declare it in components.schemas.']],
  );
});

test('error responses share one problem schema, whatever its name', () => {
  const renamed = (doc: Doc) => {
    doc.components.schemas.ProblemDetails = doc.components.schemas.Problem;
    delete doc.components.schemas.Problem;
    doc.components.responses.Error.content['application/problem+json'].schema.$ref = '#/components/schemas/ProblemDetails';
  };
  assert.deepEqual(lint(renamed), []);
  const mixed = lint((doc) => {
    renamed(doc);
    doc.components.schemas.LegacyError = { type: 'object', description: 'Legacy.', properties: { code: { type: 'string' } } };
    doc.paths['/books'].get.responses['500'] = { description: 'Error.', content: { 'application/problem+json': { schema: { $ref: '#/components/schemas/LegacyError' } } } };
  });
  assert.deepEqual(mixed.map((finding) => finding.message), ['Response 500 of listBooks must use the problem schema the error responses share ("ProblemDetails"), not "LegacyError".']);
  // The option names the schema.
  const pinned = lint(renamed, { 'error-response-problem-json': { options: { schema: 'Problem' } } });
  assert.ok(pinned.length > 0 && pinned.every((finding) => /share \("Problem"\), not "ProblemDetails"/.test(finding.message)));
});

test('a discriminator value fixed by a constant in the variant needs no mapping entry', () => {
  assert.deepEqual(lint((doc) => delete doc.components.schemas.Cover.discriminator.mapping), []);
  assert.deepEqual(lint((doc) => delete doc.components.schemas.Cover.discriminator), []);
  const named = lint((doc) => {
    delete doc.components.schemas.Cover.discriminator.mapping;
    doc.components.schemas.Paperback.properties.kind = { type: 'string' };
  });
  assert.deepEqual(named.map((finding) => finding.rule), ['discriminator-mapping']);
});

test('info.version must match the last release', () => {
  assert.deepEqual(lint(undefined, {}, '1.0.0'), []);
  const findings = lint(undefined, {}, '1.2.0');
  assert.equal(findings.length, 1);
  assert.match(findings[0]!.message, /the last release is "1\.2\.0"/);
});

test('success responses: 3xx counts as success, and one schema per status is the default', () => {
  const redirectOnly = (doc: Doc) => {
    doc.paths['/books/{bookId}'].get.responses = {
      '302': { description: 'To the signed URL.', headers: { Location: { required: true, schema: { type: 'string', format: 'uri' } } } },
      '401': { $ref: '#/components/responses/Error' },
      '404': { $ref: '#/components/responses/Error' },
      '500': { $ref: '#/components/responses/Error' },
    };
  };
  assert.deepEqual(lint(redirectOnly), []);

  const twoSchemas = (doc: Doc) => (doc.paths['/books'].post.responses['200'] = { description: 'Already there.', content: { 'application/json': { schema: { $ref: '#/components/schemas/Problem' } } } });
  assert.deepEqual(lint(twoSchemas), [], 'each status may have its own schema');
  assert.ok(lint(twoSchemas, { 'success-responses-same-schema': 'error' }).some((finding) => finding.rule === 'success-responses-same-schema'), 'unless the project asks for one');

  const conditional = (doc: Doc) => {
    const get = doc.paths['/books/{bookId}'].get;
    get.parameters = [...(get.parameters ?? []), { name: 'If-None-Match', in: 'header', schema: { type: 'string', maxLength: 100 } }];
    get.responses['200'].headers = { ETag: { required: true, schema: { type: 'string' } } };
    get.responses['304'] = { description: 'Not modified.', headers: { ETag: { required: true, schema: { type: 'string' } } } };
  };
  assert.deepEqual(lint(conditional), []);
});

test('projects can switch rules off, change their severity and pass options', () => {
  const mutate = (doc: Doc) => delete doc.components.schemas.Book.description;
  assert.equal(lint(mutate)[0]?.severity, 'warning');
  assert.equal(lint(mutate, { 'schema-description': 'error' })[0]?.severity, 'error');
  assert.deepEqual(lint(mutate, { 'schema-description': 'off' }), []);
  assert.deepEqual(lint(mutate, { 'schema-description': { severity: 'off' } }), []);

  const renamed = (doc: Doc) => {
    doc.components.schemas.ApiError = doc.components.schemas.Problem;
    doc.components.responses.Error.content['application/problem+json'].schema.$ref = '#/components/schemas/ApiError';
  };
  // Without the option, the shared schema is the one the error responses use.
  assert.deepEqual(lint(renamed).filter((finding) => finding.rule === 'error-response-problem-json'), []);
  assert.ok(lint(renamed, { 'error-response-problem-json': { options: { schema: 'Problem' } } }).some((finding) => finding.rule === 'error-response-problem-json'));
  assert.deepEqual(lint(renamed, { 'error-response-problem-json': { options: { schema: 'ApiError' } } }).filter((finding) => finding.rule === 'error-response-problem-json'), []);
});

test('event names follow the corporate convention, which projects can change', () => {
  const renamed = (doc: Doc) => {
    doc.webhooks.BookPublished = doc.webhooks['book.published'];
    delete doc.webhooks['book.published'];
  };
  assert.deepEqual(lint(renamed).map((finding) => `${finding.rule} ${finding.message}`), ['event-name Event name "BookPublished" must be lowercase words separated by dots (resource.action).']);
  assert.deepEqual(lint(renamed, { 'event-name': { options: { pattern: '^[A-Z][A-Za-z]+$', convention: 'be PascalCase' } } }).filter((finding) => finding.rule === 'event-name').length, 1, 'book.withdrawn breaks the new convention');
  const findings = lint(renamed, { 'event-name': { options: { pattern: '^([A-Z][A-Za-z]+|[a-z.]+)$', convention: 'be PascalCase' } } });
  assert.deepEqual(findings, []);
  assert.deepEqual(lint((doc) => (doc.webhooks['book_published'] = doc.webhooks['book.published'])).map((finding) => finding.rule), ['event-name']);
});

test('events have a summary and a camelCase operationId', () => {
  const findings = lint((doc) => {
    delete doc.webhooks['book.published'].post.summary;
    doc.webhooks['book.withdrawn'].post.operationId = 'Book_Withdrawn';
  });
  assert.deepEqual(findings.map((finding) => `${finding.rule} ${finding.pointer}`).sort(), ['event-summary /webhooks/book.published/post', 'operation-id-camel-case /webhooks/book.withdrawn/post']);
});

const CURSOR = { name: 'cursor', in: 'query', schema: { type: 'string', maxLength: 500 } };
const pagedBy = (style: string, extra: Record<string, unknown> = {}): Record<string, RuleSetting> => ({ pagination: { options: { style, ...extra } } });
const paginationFindings = (findings: ReturnType<typeof lint>) => findings.filter((finding) => finding.rule === 'pagination').map((finding) => finding.message);

/** listBooks paginated by cursor: "cursor" instead of "page", and a page with items and nextCursor only. */
const cursorPaged = (doc: Doc) => {
  doc.paths['/books'].get.parameters.splice(2, 1, structuredClone(CURSOR));
  const page = doc.components.schemas.BookPage;
  page.required = ['items'];
  page.properties = { items: page.properties.items, nextCursor: { type: 'string' } };
};

/** Adds listArchivedBooks, paginated by cursor, next to listBooks, paginated by offset. */
const mixedStyles = (doc: Doc) => {
  const list = structuredClone(doc.paths['/books'].get);
  list.operationId = 'listArchivedBooks';
  list.summary = 'List archived books';
  list.parameters.splice(2, 1, structuredClone(CURSOR));
  list.responses['200'].content['application/json'].schema = { $ref: '#/components/schemas/BookFeed' };
  doc.paths['/archived-books'] = { get: list };
  doc.components.schemas.BookFeed = {
    type: 'object',
    description: 'Archived books, by cursor.',
    required: ['items'],
    properties: { items: { type: 'array', items: { $ref: '#/components/schemas/Book' } }, nextCursor: { type: 'string' } },
  };
};

test('pagination by offset is the default, and it rejects an operation paginated by cursor saying what it expects', () => {
  assert.deepEqual(lint(undefined, pagedBy('offset')), []);
  assert.deepEqual(paginationFindings(lint(cursorPaged)), [
    'listBooks uses cursor pagination (it accepts "cursor"), but the project uses offset pagination: integer "page" and "size" query parameters, and required "page", "size" and "totalItems" in the page. To allow it, set option "style" of the rule to cursor or any.',
  ]);
});

test('pagination by cursor needs cursor and size, and an optional nextCursor in the page instead of totals', () => {
  assert.deepEqual(lint(cursorPaged, pagedBy('cursor')), []);
  assert.deepEqual(paginationFindings(lint(undefined, pagedBy('cursor'))), [
    'listBooks uses offset pagination (it accepts "page"), but the project uses cursor pagination: a string "cursor" and an integer "size" query parameter, and an optional string "nextCursor" in the page. To allow it, set option "style" of the rule to offset or any.',
  ]);
  const cases: Array<[mutate: (doc: Doc) => void, message: string]> = [
    [(doc) => (doc.paths['/books'].get.parameters[2].schema = { type: 'integer' }), 'listBooks returns a page and must accept a string "cursor" query parameter.'],
    [(doc) => (doc.paths['/books'].get.parameters[2].required = true), 'The "cursor" parameter of listBooks must be optional: the first page is requested without it.'],
    [(doc) => delete doc.paths['/books'].get.parameters[3].schema.maximum, 'The "size" parameter of listBooks must declare a maximum.'],
    [(doc) => delete doc.components.schemas.BookPage.properties.nextCursor, 'Page schema "BookPage" must have a string "nextCursor" property.'],
    [(doc) => doc.components.schemas.BookPage.required.push('nextCursor'), 'Property "nextCursor" of page schema "BookPage" must be optional or nullable: the last page has none.'],
  ];
  for (const [mutate, message] of cases) {
    assert.deepEqual(paginationFindings(lint((doc) => (cursorPaged(doc), mutate(doc)), pagedBy('cursor'))), [message]);
  }
  // Required but nullable also says that the last page has none.
  const nullable = (doc: Doc) => {
    cursorPaged(doc);
    doc.components.schemas.BookPage.required.push('nextCursor');
    doc.components.schemas.BookPage.properties.nextCursor.type = ['string', 'null'];
  };
  assert.deepEqual(lint(nullable, pagedBy('cursor')), []);
});

test('the cursor fields can be renamed', () => {
  const renamed = (doc: Doc) => {
    cursorPaged(doc);
    doc.paths['/books'].get.parameters[2].name = 'after';
    const page = doc.components.schemas.BookPage;
    page.properties = { items: page.properties.items, next: page.properties.nextCursor };
  };
  assert.deepEqual(lint(renamed, pagedBy('cursor', { cursorParameter: 'after', nextCursorProperty: 'next' })), []);
  assert.deepEqual(paginationFindings(lint(renamed, pagedBy('cursor'))), [
    'listBooks returns a page and must accept a string "cursor" query parameter.',
    'Page schema "BookPage" must have a string "nextCursor" property.',
  ]);
});

test('with style any each operation picks its pagination, and offset or cursor reject the operations of the other style', () => {
  assert.deepEqual(lint(mixedStyles, pagedBy('any')), []);
  assert.deepEqual(lint(cursorPaged, pagedBy('any')), []);
  assert.deepEqual(
    lint(mixedStyles).filter((finding) => finding.rule === 'pagination').map((finding) => [finding.pointer, finding.message.split(':')[0]]),
    [['/paths/~1archived-books/get', 'listArchivedBooks uses cursor pagination (it accepts "cursor"), but the project uses offset pagination']],
  );
  assert.deepEqual(
    lint(mixedStyles, pagedBy('cursor')).filter((finding) => finding.rule === 'pagination').map((finding) => [finding.pointer, finding.message.split(':')[0]]),
    [['/paths/~1books/get', 'listBooks uses offset pagination (it accepts "page"), but the project uses cursor pagination']],
  );
  // Without parameters of either style, the page tells which one the operation meant.
  assert.deepEqual(paginationFindings(lint((doc) => (cursorPaged(doc), doc.paths['/books'].get.parameters.splice(2, 1)), pagedBy('any'))), [
    'listBooks returns a page and must accept a string "cursor" query parameter.',
  ]);
  assert.deepEqual(paginationFindings(lint((doc) => doc.paths['/books'].get.parameters.splice(2, 1), pagedBy('any'))), [
    'listBooks returns a page and must be paginated: by offset (integer "page" and "size" query parameters, and required "page", "size" and "totalItems" in the page) or by cursor (a string "cursor" and an integer "size" query parameter, and an optional string "nextCursor" in the page).',
  ]);
  assert.deepEqual(paginationFindings(lint((doc) => doc.paths['/books'].get.parameters.push(structuredClone(CURSOR)), pagedBy('any'))), ['listBooks accepts both "page" and "cursor"; a paginated operation uses one style.']);
});

test('a page schema shared by several operations is reported once', () => {
  const shared = (doc: Doc) => {
    mixedStyles(doc);
    doc.paths['/archived-books'].get.parameters.splice(2, 1, { name: 'page', in: 'query', schema: { type: 'integer' } });
    doc.paths['/archived-books'].get.responses['200'].content['application/json'].schema.$ref = '#/components/schemas/BookPage';
    delete doc.components.schemas.BookPage.properties.totalItems;
  };
  assert.deepEqual(paginationFindings(lint(shared)), ['Page schema "BookPage" must have a required integer "totalItems" property.']);
});

test('the options of pagination are checked in apifirst.yaml and by the rule', () => {
  const schema = JSON.parse(readFileSync(new URL('../../schemas/apifirst.schema.json', import.meta.url), 'utf8')) as object;
  const validate = new Ajv({ allErrors: true }).compile(schema);
  const config = (options: unknown) => ({
    apiVersion: 'apifirst/v1',
    project: { name: 'library-api', contract: 'openapi.yaml' },
    standards: { rules: { pagination: { options } } },
    modules: [],
    targets: [],
  });
  assert.ok(validate(config({ style: 'any', cursorParameter: 'after', nextCursorProperty: 'next' })), JSON.stringify(validate.errors));
  for (const invalid of [{ style: 'keyset' }, { cursorParameter: '' }, { pageSize: 50 }]) assert.equal(validate(config(invalid)), false, JSON.stringify(invalid));
  assert.throws(() => lint(undefined, pagedBy('keyset')), /Option "style" of rule "pagination" must be offset, cursor or any, not "keyset"/);
});
