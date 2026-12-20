import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffHttp } from '../src/compat/http-diff.js';
import { libraryModel, type Doc } from './support/fixture.js';

/** Changes produced by applying `mutate` to the fixture, as "level id" strings. */
function changesAfter(mutate: (doc: Doc) => void): string[] {
  return diffHttp(libraryModel(), libraryModel(mutate))
    .map((change) => `${change.level} ${change.id}`)
    .sort();
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

test('identical contracts have no changes', () => {
  assert.deepEqual(changesAfter(() => {}), []);
});

const CASES: Array<[title: string, mutate: (doc: Doc) => void, expected: string[]]> = [
  // ---------------------------------------------------------------- operations
  ['removing an operation is breaking', (doc) => delete doc.paths['/books/{bookId}'].patch, ['breaking http:operation-removed:PATCH /books/{bookId}']],
  [
    'adding an operation is compatible',
    (doc) => (doc.paths['/books/{bookId}'].delete = { operationId: 'deleteBook', tags: ['Books'], responses: { '204': { description: 'Deleted.' } } }),
    ['non-breaking http:operation-added:DELETE /books/{bookId}'],
  ],
  [
    'renaming an operationId does not change HTTP but breaks generated code',
    (doc) => (doc.paths['/books'].get.operationId = 'searchBooks'),
    ['breaking code:operation-id-changed:GET /books'],
  ],
  [
    'moving an operation to another tag breaks generated code',
    (doc) => {
      doc.tags.push({ name: 'Catalogue', description: 'Catalogue.' });
      doc.paths['/books'].get.tags = ['Catalogue'];
    },
    ['breaking code:operation-tag-changed:GET /books', 'patch http:tags-changed:tags'],
  ],
  [
    'renaming a path parameter is not a wire change',
    (doc) => {
      doc.paths['/books/{id}'] = doc.paths['/books/{bookId}'];
      delete doc.paths['/books/{bookId}'];
      doc.paths['/books/{id}'].parameters[0].name = 'id';
    },
    ['patch http:parameter-renamed:GET /books/{id} path.bookId', 'patch http:parameter-renamed:PATCH /books/{id} path.bookId'],
  ],
  ['deprecating an operation is a compatible change', (doc) => (doc.paths['/books'].get.deprecated = true), ['non-breaking http:operation-deprecated:GET /books']],
  ['documentation changes are patches', (doc) => (doc.paths['/books'].get.summary = 'Search books'), ['patch http:documentation-changed:GET /books']],

  // ---------------------------------------------------------------- parameters
  [
    'adding an optional parameter is compatible',
    (doc) => doc.paths['/books'].get.parameters.push({ name: 'author', in: 'query', schema: { type: 'string' } }),
    ['non-breaking http:parameter-added:GET /books query.author'],
  ],
  [
    'adding a required parameter is breaking',
    (doc) => doc.paths['/books'].get.parameters.push({ name: 'tenant', in: 'query', required: true, schema: { type: 'string' } }),
    ['breaking http:required-parameter-added:GET /books query.tenant'],
  ],
  ['removing a parameter is breaking', (doc) => doc.paths['/books'].get.parameters.splice(1, 1), ['breaking http:parameter-removed:GET /books query.sort']],
  ['making a parameter required is breaking', (doc) => (doc.paths['/books'].get.parameters[0].required = true), ['breaking http:parameter-became-required:GET /books query.status']],
  [
    'tightening a parameter is breaking, relaxing it is compatible',
    (doc) => {
      doc.paths['/books'].get.parameters[3].schema.maximum = 50;
      doc.paths['/books'].get.parameters[2].schema = { type: 'integer', default: 0 };
    },
    ['breaking http:constraint-tightened:GET /books query.size#maximum', 'non-breaking http:constraint-relaxed:GET /books query.page#minimum'],
  ],
  [
    'changing a default value cannot be classified automatically',
    (doc) => (doc.paths['/books'].get.parameters[3].schema.default = 50),
    ['unclassified http:default-changed:GET /books query.size'],
  ],

  // ---------------------------------------------------------------- bodies and responses
  [
    'removing a response or a media type is breaking; adding them is compatible',
    (doc) => {
      delete doc.paths['/books/{bookId}'].get.responses['404'];
      doc.paths['/books/{bookId}'].get.responses['410'] = { $ref: '#/components/responses/Error' };
      doc.paths['/books'].post.requestBody.content['application/xml'] = { schema: ref('BookCreate') };
    },
    [
      'breaking http:response-removed:GET /books/{bookId} response 404',
      'non-breaking http:request-media-type-added:POST /books requestBody application/xml',
      'non-breaking http:response-added:GET /books/{bookId} response 410',
    ],
  ],
  ['making a request body optional is compatible', (doc) => (doc.paths['/books'].post.requestBody.required = false), ['non-breaking http:request-body-became-optional:POST /books requestBody']],
  [
    'adding a success status is breaking, except 304; adding an error stays compatible',
    (doc) => {
      doc.paths['/books'].post.responses['200'] = { description: 'Already there.', content: { 'application/json': { schema: ref('Book') } } };
      doc.paths['/books/{bookId}'].get.responses['304'] = { description: 'Not modified.' };
      doc.paths['/books/{bookId}'].get.responses['410'] = { $ref: '#/components/responses/Error' };
    },
    [
      'breaking http:success-response-added:POST /books response 200',
      'non-breaking http:response-added:GET /books/{bookId} response 304',
      'non-breaking http:response-added:GET /books/{bookId} response 410',
    ],
  ],
  [
    'response headers: adding is compatible',
    (doc) => (doc.paths['/books'].post.responses['201'].headers = { Location: { schema: { type: 'string' } } }),
    ['non-breaking http:response-header-added:POST /books response 201 header Location'],
  ],

  // ---------------------------------------------------------------- schemas by direction
  [
    'request schema: optional property added is compatible, required one is breaking',
    (doc) => {
      doc.components.schemas.BookCreate.properties.edition = { type: 'integer' };
      doc.components.schemas.BookCreate.properties.language = { type: 'string' };
      doc.components.schemas.BookCreate.required.push('language');
    },
    ['breaking http:required-property-added:schema BookCreate.language', 'non-breaking http:property-added:schema BookCreate.edition'],
  ],
  [
    'response schema: adding properties is compatible, even required ones',
    (doc) => {
      doc.components.schemas.Problem.properties.code = { type: 'string' };
      doc.components.schemas.Problem.required.push('code');
    },
    ['non-breaking http:required-property-added:schema Problem.code'],
  ],
  ['removing a property is breaking', (doc) => delete doc.components.schemas.Problem.properties.title && (doc.components.schemas.Problem.required = ['status']), ['breaking http:property-removed:schema Problem.title']],
  [
    'required to optional: compatible in requests, breaking in responses',
    (doc) => {
      doc.components.schemas.BookCreate.required = ['title'];
      doc.components.schemas.Problem.required = ['status'];
    },
    ['breaking http:property-became-optional:schema Problem.title', 'non-breaking http:property-became-optional:schema BookCreate.isbn'],
  ],
  [
    'optional to required: breaking in requests, compatible in responses',
    (doc) => {
      doc.components.schemas.BookCreate.required.push('pages');
      doc.components.schemas.Problem.properties.detail = { type: 'string' };
    },
    ['breaking http:property-became-required:schema BookCreate.pages', 'non-breaking http:property-added:schema Problem.detail'],
  ],
  [
    'nullable: allowing null is compatible in requests and breaking in responses',
    (doc) => {
      doc.components.schemas.BookCreate.properties.subtitle.type = ['string', 'null'];
      doc.components.schemas.Problem.properties.title.type = ['string', 'null'];
    },
    ['breaking http:nullable-added:schema Problem.title', 'non-breaking http:nullable-added:schema BookCreate.subtitle'],
  ],
  [
    'enum values: adding is compatible in requests and breaking in responses',
    (doc) => {
      doc.components.schemas.SortOrder.enum.push('NEWEST');
      doc.components.schemas.Availability.enum.push('LOST');
    },
    ['breaking http:enum-value-added:schema Availability.LOST', 'non-breaking http:enum-value-added:schema SortOrder.NEWEST'],
  ],
  [
    'enum values: removing is breaking in requests and compatible in responses',
    (doc) => {
      doc.components.schemas.SortOrder.enum.pop();
      doc.components.schemas.Availability.enum.pop();
    },
    ['breaking http:enum-value-removed:schema SortOrder.TITLE_DESC', 'non-breaking http:enum-value-removed:schema Availability.ON_LOAN'],
  ],
  [
    'a schema used in both directions takes the worst classification',
    (doc) => doc.components.schemas.BookStatus.enum.push('ARCHIVED'),
    ['breaking http:enum-value-added:schema BookStatus.ARCHIVED'],
  ],
  [
    'type and format changes',
    (doc) => {
      doc.components.schemas.BookCreate.properties.pages = { type: 'integer', format: 'int64', minimum: 1 };
      doc.components.schemas.Problem.properties.status = { type: 'string' };
    },
    ['breaking http:type-changed:schema Problem.status', 'non-breaking http:format-widened:schema BookCreate.pages'],
  ],
  [
    'a changed pattern cannot be classified automatically',
    (doc) => (doc.components.schemas.BookCreate.properties.isbn.pattern = '^[0-9]{10,13}$'),
    ['unclassified http:pattern-changed:schema BookCreate.isbn'],
  ],
  [
    'union variants: adding is breaking where the union is returned',
    (doc) => {
      doc.components.schemas.Spiral = { type: 'object', required: ['kind'], properties: { kind: { type: 'string', enum: ['SPIRAL'] } } };
      doc.components.schemas.Cover.oneOf.push(ref('Spiral'));
      doc.components.schemas.Cover.discriminator.mapping.SPIRAL = '#/components/schemas/Spiral';
    },
    ['breaking http:union-variant-added:schema Cover.SPIRAL'],
  ],
  [
    'changes inside a union variant are found through the union',
    (doc) => (doc.components.schemas.Paperback.properties.flaps = { type: 'string' }),
    ['breaking http:type-changed:schema Paperback.flaps'],
  ],
  [
    'renaming a schema is not an HTTP change',
    (doc) => {
      doc.components.schemas.Volume = doc.components.schemas.Book;
      delete doc.components.schemas.Book;
      doc.components.schemas.BookPage.properties.items.items = ref('Volume');
      for (const [route, method, status] of [['/books', 'post', '201'], ['/books/{bookId}', 'get', '200'], ['/books/{bookId}', 'patch', '200']] as const) {
        doc.paths[route][method].responses[status].content['application/json'].schema = ref('Volume');
      }
      doc.webhooks['book.published'].post.requestBody.content['application/json'].schema = ref('Volume');
    },
    [],
  ],

  // ---------------------------------------------------------------- events
  ['removing an event is breaking', (doc) => delete doc.webhooks['book.withdrawn'], ['breaking http:event-removed:event book.withdrawn']],
  [
    'adding an event is compatible: consumers ignore the events they do not know',
    (doc) => {
      doc.webhooks['book.reprinted'] = structuredClone(doc.webhooks['book.published']);
      doc.webhooks['book.reprinted'].post.operationId = 'bookReprinted';
    },
    ['non-breaking http:event-added:event book.reprinted'],
  ],
  [
    'renaming the operationId of an event breaks generated code',
    (doc) => (doc.webhooks['book.withdrawn'].post.operationId = 'bookRemoved'),
    ['breaking code:event-id-changed:event book.withdrawn'],
  ],
  [
    'a payload is compared like a response: an optional field added is compatible',
    (doc) => (doc.components.schemas.BookWithdrawal.properties.note = { type: 'string' }),
    ['non-breaking http:property-added:schema BookWithdrawal.note'],
  ],
  [
    'a payload field removed or retyped is breaking',
    (doc) => {
      delete doc.components.schemas.BookWithdrawal.properties.reason;
      doc.components.schemas.BookWithdrawal.properties.withdrawnAt = { type: 'integer' };
    },
    ['breaking http:property-removed:schema BookWithdrawal.reason', 'breaking http:type-changed:schema BookWithdrawal.withdrawnAt'],
  ],
  [
    'a field of the payload that becomes optional is breaking, as in a response',
    (doc) => (doc.components.schemas.BookWithdrawal.required = ['bookId']),
    ['breaking http:property-became-optional:schema BookWithdrawal.withdrawnAt'],
  ],
  [
    'another payload schema of the same shape is invisible on the wire',
    (doc) => {
      doc.components.schemas.Withdrawal = doc.components.schemas.BookWithdrawal;
      doc.webhooks['book.withdrawn'].post.requestBody.content['application/json'].schema.$ref = '#/components/schemas/Withdrawal';
    },
    [],
  ],
  [
    'another media type of the payload is breaking',
    (doc) => {
      const content = doc.webhooks['book.withdrawn'].post.requestBody.content;
      content['application/cloudevents+json'] = content['application/json'];
      delete content['application/json'];
    },
    ['breaking http:event-media-type-removed:event book.withdrawn payload application/json', 'non-breaking http:event-media-type-added:event book.withdrawn payload application/cloudevents+json'],
  ],
  [
    'deprecating an event is compatible and documenting it is a patch',
    (doc) => {
      doc.webhooks['book.withdrawn'].post.deprecated = true;
      doc.webhooks['book.published'].post.description = 'Sent once per edition.';
    },
    ['non-breaking http:event-deprecated:event book.withdrawn', 'patch http:documentation-changed:event book.published'],
  ],

  // ---------------------------------------------------------------- security
  ['removing security is compatible', (doc) => (doc.paths['/books'].get.security = []), ['non-breaking http:security-relaxed:GET /books security']],
  [
    'requiring new scopes or schemes is breaking',
    (doc) => {
      doc.components.securitySchemes.apiKey = { type: 'apiKey', in: 'header', name: 'X-Api-Key' };
      doc.paths['/books'].get.security = [{ bearerAuth: [], apiKey: [] }];
    },
    ['breaking http:security-tightened:GET /books security'],
  ],
  [
    'offering an alternative scheme is compatible',
    (doc) => {
      doc.components.securitySchemes.apiKey = { type: 'apiKey', in: 'header', name: 'X-Api-Key' };
      doc.paths['/books'].get.security = [{ bearerAuth: [] }, { apiKey: [] }];
    },
    ['non-breaking http:security-relaxed:GET /books security'],
  ],
  [
    'a changed security scheme definition needs a declaration',
    (doc) => (doc.components.securitySchemes.bearerAuth = { type: 'http', scheme: 'basic' }),
    ['unclassified http:security-scheme-changed:security scheme bearerAuth'],
  ],
];

for (const [title, mutate, expected] of CASES) {
  test(title, () => {
    assert.deepEqual(changesAfter(mutate), [...expected].sort());
  });
}

test('the same change reached from several operations is reported once', () => {
  const changes = diffHttp(libraryModel(), libraryModel((doc) => delete doc.components.schemas.Book.properties.pages));
  assert.equal(changes.length, 1);
  assert.equal(changes[0]!.id, 'http:property-removed:schema Book.pages');
  assert.match(changes[0]!.message, /used in events and responses/);
});

test('a schema that only travels in events reports it', () => {
  const [change] = diffHttp(libraryModel(), libraryModel((doc) => delete doc.components.schemas.BookWithdrawal.properties.reason));
  assert.match(change!.message, /\(used in events\)$/);
});
