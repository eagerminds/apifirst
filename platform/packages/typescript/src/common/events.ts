import {
  compactJson,
  eventSample,
  eventSchemas,
  fail,
  objectSchema,
  payloadSchema,
  type ApiEvent,
  type ApiModel,
  type GenerateContext,
} from '@api-first/core/sdk';
import { GENERATED_NOTICE, jsdoc, tsTypeName } from './ts.js';
import { VALIDATION_SOURCE, schemasSource } from './validation.js';

/**
 * Events of the contract (webhooks) in the TypeScript libraries. Every library gets the catalog
 * (EVENTS), a handler interface with one optional method per event and a dispatcher that validates
 * what it receives; server libraries also get a publisher. None of it depends on the transport:
 * the application brings the messages in (dispatch) and sends them out (EventTransport).
 */

/** Names the events module declares; a schema with one of them would collide with it. */
const EVENT_NAMES = ['EVENTS', 'EventDescriptor', 'EventName', 'EventPayloads', 'EventHandler', 'EventDispatcher', 'EventDispatcherOptions', 'InvalidEventError', 'UnknownEventError', 'EventMessage', 'EventTransport', 'EventPublisher', 'Violation'];

function payloadType(event: ApiEvent): string {
  return tsTypeName(payloadSchema(event));
}

function eventDocs(event: ApiEvent, extra: string[] = []): string[] {
  return jsdoc([event.summary, event.description, `Event "${event.name}".`, ...extra, event.deprecated ? '@deprecated' : undefined], '  ');
}

/** Body of the events module, without imports (single-module libraries concatenate it). */
export function eventsBody(model: ApiModel, server: boolean): string {
  for (const schema of Object.keys(model.schemas)) {
    if (EVENT_NAMES.includes(tsTypeName(schema))) fail(`Schema name "${schema}" collides with a declaration of the generated events module; rename the schema.`, { schema });
  }
  const events = model.events;
  const catalog = events.map(
    (event) =>
      `  ${JSON.stringify(event.name)}: { operationId: ${JSON.stringify(event.id)}, schema: ${JSON.stringify(payloadSchema(event))}, contentType: ${JSON.stringify(event.payload.mediaType)}, deprecated: ${event.deprecated} },`,
  );
  const handlerMethods = events.flatMap((event) => [...eventDocs(event), `  ${event.id}?(payload: ${payloadType(event)}): void | Promise<void>;`]);
  const cases = events.flatMap((event) => [`      case ${JSON.stringify(event.name)}:`, `        await this.handler.${event.id}?.(payload as ${payloadType(event)});`, '        break;']);

  const parts = [
    `/** What the catalog says of an event: its operationId, the schema of its payload and its media type. */
export interface EventDescriptor {
  readonly operationId: string;
  readonly schema: SchemaName;
  readonly contentType: string;
  readonly deprecated: boolean;
}

/** Events of the API (the webhooks of the contract), by name. */
export const EVENTS = {
${catalog.join('\n')}
} as const;

/** Name of an event of the API. */
export type EventName = keyof typeof EVENTS;

/** Payload of each event. */
export interface EventPayloads {
${events.map((event) => `  ${JSON.stringify(event.name)}: ${payloadType(event)};`).join('\n')}
}

/**
 * What the application does with the events it receives: one method per event, all optional. An
 * event whose method is not implemented is validated and ignored, so a new event never breaks a
 * handler.
 */
export interface EventHandler {
${handlerMethods.join('\n')}
}

/** Thrown when the payload of an event breaks the contract; it is neither handled nor published. */
export class InvalidEventError extends Error {
  readonly event: string;
  readonly violations: Violation[];

  constructor(event: string, violations: Violation[]) {
    super(\`Invalid payload of event \${event}: \${violations.map((violation) => \`\${violation.field} \${violation.message}\`).join('; ')}\`);
    this.name = 'InvalidEventError';
    this.event = event;
    this.violations = violations;
  }
}

/** Thrown by a dispatcher with unknownEvents: 'reject' when it receives an event this library does not know. */
export class UnknownEventError extends Error {
  readonly event: string;

  constructor(event: string) {
    super(\`Unknown event \${event}\`);
    this.name = 'UnknownEventError';
    this.event = event;
  }
}

export interface EventDispatcherOptions {
  /**
   * What to do with an event this library does not know, such as one added by a later version of
   * the API: 'ignore' it (the default: the dispatch resolves to false) or 'reject' it (UnknownEventError).
   */
  unknownEvents?: 'ignore' | 'reject';
}

/** Validates the events the application receives, whatever brought them, and calls their handler method. */
export class EventDispatcher {
  private readonly handler: EventHandler;
  private readonly unknownEvents: 'ignore' | 'reject';

  constructor(handler: EventHandler, options: EventDispatcherOptions = {}) {
    this.handler = handler;
    this.unknownEvents = options.unknownEvents ?? 'ignore';
  }

  /**
   * Dispatches an event whose payload is parsed JSON (the detail of an EventBridge event, say).
   * Resolves to true when the event is known (its method, if implemented, has run) and to false when
   * it is unknown and ignored.
   * @throws InvalidEventError when the payload breaks the contract
   * @throws UnknownEventError for an unknown event, when unknownEvents is 'reject'
   */
  async dispatch(event: string, payload: unknown): Promise<boolean> {
    if (!this.known(event)) return false;
    const violations = validateSchema(SCHEMAS, EVENTS[event].schema, payload);
    if (violations.length > 0) throw new InvalidEventError(event, violations);
    switch (event) {
${cases.join('\n')}
    }
    return true;
  }

  /** Same as dispatch, with the payload as JSON text (the body of an HTTP request or of a queue message). */
  async dispatchJson(event: string, body: string): Promise<boolean> {
    if (!this.known(event)) return false;
    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      throw new InvalidEventError(event, [{ field: 'body', message: 'must be valid JSON' }]);
    }
    return this.dispatch(event, payload);
  }

  private known(event: string): event is EventName {
    if (Object.prototype.hasOwnProperty.call(EVENTS, event)) return true;
    if (this.unknownEvents === 'reject') throw new UnknownEventError(event);
    return false;
  }
}`,
  ];

  if (server) {
    const publishers = events.flatMap((event) => [
      '',
      ...eventDocs(event, ['@throws InvalidEventError when the payload breaks the contract (nothing is sent)']),
      `  ${event.id}(payload: ${payloadType(event)}): Promise<void> {`,
      `    return this.publish(${JSON.stringify(event.name)}, payload);`,
      '  }',
    ]);
    parts.push(`/** An event ready to be sent: its name, the media type and the JSON body of its payload. */
export interface EventMessage {
  name: EventName;
  contentType: string;
  body: string;
}

/** Sends events through whatever the application chooses: EventBridge, SQS, HTTP to subscribers... */
export interface EventTransport {
  send(message: EventMessage): void | Promise<void>;
}

/** Publishes the events of the API: validates each payload against the contract and hands it to the transport. */
export class EventPublisher {
  private readonly transport: EventTransport;

  constructor(transport: EventTransport) {
    this.transport = transport;
  }
${publishers.join('\n')}

  private async publish(event: EventName, payload: unknown): Promise<void> {
    const body = JSON.stringify(payload);
    const violations = validateSchema(SCHEMAS, EVENTS[event].schema, body === undefined ? undefined : JSON.parse(body));
    if (violations.length > 0) throw new InvalidEventError(event, violations);
    await this.transport.send({ name: event, contentType: EVENTS[event].contentType, body });
  }
}`);
  }
  return parts.join('\n\n');
}

/** Schemas the events validate against: the payloads and everything reachable from them. */
export function eventSchemaNames(model: ApiModel): string[] {
  const reachable = eventSchemas(model);
  return Object.keys(model.schemas).filter((name) => reachable.has(name));
}

/**
 * Writes the events of a multi-file library: src/events.ts and, unless the library already has
 * them (`validation`: a server validating requests), src/validation.ts and src/schemas.ts.
 */
export function writeEvents(context: GenerateContext, server: boolean, validation: 'write' | 'present'): void {
  const { model } = context;
  if (model.events.length === 0) return;
  if (validation === 'write') {
    context.write('src/validation.ts', VALIDATION_SOURCE);
    context.write('src/schemas.ts', schemasSource(model, eventSchemaNames(model)));
  }
  const body = eventsBody(model, server);
  const types = [...new Set(model.events.map(payloadType))].sort();
  context.write(
    'src/events.ts',
    `${GENERATED_NOTICE}

import type { ${types.join(', ')} } from './models.js';
import { SCHEMAS, type SchemaName } from './schemas.js';
import { validateSchema, type Violation } from './validation.js';

${body}
`,
  );
}

/** Declares the handler methods and, in servers, the publisher methods. */
export function declareEventSymbols(context: GenerateContext, server: boolean): void {
  for (const event of context.model.events) {
    context.symbol(`event:${event.name}`, `${event.id}?(payload: ${payloadType(event)}): void | Promise<void>`);
    if (server) context.symbol(`publisher:${event.name}`, `${event.id}(payload: ${payloadType(event)}): Promise<void>`);
  }
}

/** A payload the dispatcher must reject: an object missing its required properties, or not an object at all. */
function invalidPayload(model: ApiModel, event: ApiEvent): unknown {
  const schema = objectSchema(model, event.payload.type.type);
  return schema && !schema.properties.some((property) => property.required) ? [] : {};
}

/**
 * Tests of the events: each one dispatched (and published, in servers) with its example; invalid
 * payloads rejected. `js` writes a CommonJS test without types (client libraries only).
 */
export function eventTests(model: ApiModel, server: boolean, from: string, prelude: string[] = [], js = false): string {
  if (js && server) fail('JavaScript event tests are only generated for client libraries.');
  const events = model.events;
  const error = js ? '(error)' : '(error: unknown)';
  const tests: string[] = [];
  const sample = (event: ApiEvent) => compactJson(eventSample(model, event));

  tests.push(`test('the catalog lists every event of the contract', () => {
  assert.deepEqual(Object.keys(EVENTS), ${compactJson(events.map((event) => event.name))});
});`);

  for (const event of events) {
    tests.push(`test('${event.name} is dispatched to ${event.id} with its payload', async () => {
  const payload = ${sample(event)};
  const received${js ? '' : ': unknown[]'} = [];
  const dispatcher = new EventDispatcher({ ${event.id}: (value) => void received.push(value) });
  assert.equal(await dispatcher.dispatch(${JSON.stringify(event.name)}, payload), true);
  assert.equal(await dispatcher.dispatchJson(${JSON.stringify(event.name)}, JSON.stringify(payload)), true);
  assert.deepEqual(received, [payload, payload]);
});

test('${event.name} with an invalid payload is rejected', async () => {
  const dispatcher = new EventDispatcher({ ${event.id}: () => assert.fail('an invalid payload must not reach the handler') });
  await assert.rejects(dispatcher.dispatch(${JSON.stringify(event.name)}, ${compactJson(invalidPayload(model, event))}), ${error} => {
    assert.ok(error instanceof InvalidEventError);
    assert.equal(error.event, ${JSON.stringify(event.name)});
    assert.ok(error.violations.length > 0);
    return true;
  });
  await assert.rejects(dispatcher.dispatchJson(${JSON.stringify(event.name)}, '{'), InvalidEventError);
});`);
    if (server) {
      tests.push(`test('${event.name} is published with its payload and read back by a dispatcher', async () => {
  const payload = ${sample(event)};
  const sent: EventMessage[] = [];
  await new EventPublisher({ send: (message) => void sent.push(message) }).${event.id}(payload as Parameters<EventPublisher[${JSON.stringify(event.id)}]>[0]);
  assert.deepEqual(sent.map((message) => [message.name, message.contentType]), [[${JSON.stringify(event.name)}, ${JSON.stringify(event.payload.mediaType)}]]);
  assert.deepEqual(JSON.parse(sent[0]!.body), payload);
  const received: unknown[] = [];
  await new EventDispatcher({ ${event.id}: (value) => void received.push(value) }).dispatchJson(sent[0]!.name, sent[0]!.body);
  assert.deepEqual(received, [payload]);
});

test('${event.name} with an invalid payload is not published', async () => {
  const sent: EventMessage[] = [];
  const publisher = new EventPublisher({ send: (message) => void sent.push(message) });
  await assert.rejects(publisher.${event.id}(${compactJson(invalidPayload(model, event))} as unknown as Parameters<EventPublisher[${JSON.stringify(event.id)}]>[0]), InvalidEventError);
  assert.equal(sent.length, 0);
});`);
    }
  }

  const first = events[0]!;
  tests.push(`test('an event without a handler method is validated and ignored', async () => {
  const dispatcher = new EventDispatcher({});
  assert.equal(await dispatcher.dispatch(${JSON.stringify(first.name)}, ${sample(first)}), true);
  await assert.rejects(dispatcher.dispatch(${JSON.stringify(first.name)}, ${compactJson(invalidPayload(model, first))}), InvalidEventError);
});

test('unknown events are ignored, or rejected when the dispatcher is told so', async () => {
  assert.equal(await new EventDispatcher({}).dispatch('unknown.event', {}), false);
  assert.equal(await new EventDispatcher({}).dispatchJson('unknown.event', 'not json'), false);
  await assert.rejects(new EventDispatcher({}, { unknownEvents: 'reject' }).dispatch('unknown.event', {}), ${error} => error instanceof UnknownEventError && error.event === 'unknown.event');
});`);

  const imports = js
    ? `'use strict';\n\nconst assert = require('node:assert/strict');\nconst { test } = require('node:test');\nconst { EVENTS, EventDispatcher, InvalidEventError, UnknownEventError } = require('${from}');\n`
    : `import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { EVENTS, EventDispatcher, InvalidEventError, UnknownEventError${server ? ', EventPublisher, type EventMessage' : ''} } from '${from}';\n`;
  return `${GENERATED_NOTICE}

${prelude.map((line) => `${line}\n`).join('')}${imports}
${tests.join('\n\n')}
`;
}
