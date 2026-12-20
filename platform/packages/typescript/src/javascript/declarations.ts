import { payloadSchema, type ApiGroup, type ApiModel, type GenerateContext, type OperationView } from '@api-first/core/sdk';
import { apifirstMetadata, GENERATED_NOTICE, jsdoc, modelsBody, operationSpec, tsKey, tsTypeName } from '../common/ts.js';

/**
 * TypeScript declarations of the JavaScript client (the .d.ts next to the UMD file). Editors use
 * them for completion and checking in plain JavaScript too, and `export as namespace` types the
 * global that a <script> defines.
 */

/** Documentation of an operation, shared by the implementation and its declaration. */
export function operationDocs(view: OperationView, indentation: string, params: string[] = []): string[] {
  const { operation } = view;
  return jsdoc(
    [
      operation.summary,
      operation.description,
      `${operation.method.toUpperCase()} ${operation.path}`,
      'Rejects with an ApiError when the server answers with an error status, and with a TimeoutError when the timeout expires.',
      operation.deprecated ? '@deprecated' : undefined,
      ...params,
    ],
    indentation,
  );
}

function apiDeclarations(model: ApiModel, groups: ApiGroup[]): string {
  return groups
    .map((group) => {
      const out = [...jsdoc([group.description, `Client of the "${group.tag}" operations.`]), `export declare class ${group.name}Api {`, '  constructor(client: ApiClient);'];
      for (const view of group.operations) {
        const { args, result } = operationSpec(view, model);
        const parameters = [...args.map((arg) => `${arg.name}${arg.optional ? '?' : ''}: ${arg.type}`), 'options?: RequestOptions'];
        out.push(...operationDocs(view, '  '), `  ${view.operation.id}(${parameters.join(', ')}): Promise<${result}>;`);
      }
      out.push('}');
      return out.join('\n');
    })
    .join('\n\n');
}

function clientDeclarations(model: ApiModel): string {
  const credentials = Object.values(model.securitySchemes).map((scheme) => `    ${jsdoc([scheme.description ?? `Security scheme "${scheme.name}".`]).join(' ')}\n    ${tsKey(scheme.name)}?: Credential;`);
  return `/** A credential, or a function returning it (called on every request, so tokens can be refreshed). */
export type Credential = string | (() => string | Promise<string>);

export interface ApiClientConfig {
  /** Base URL of the API, e.g. https://api.example.com/orders/v1. */
  baseUrl: string;
  /** fetch implementation; defaults to the global one. */
  fetch?: typeof fetch;
  /** Credentials by security scheme of the contract. */
  credentials?: {
${credentials.join('\n')}
  };
  /** Headers sent with every request. */
  headers?: Record<string, string>;
  /** Milliseconds after which a request is aborted with a TimeoutError; no timeout by default. */
  timeout?: number;
}

/** Per-call options accepted by every operation. */
export interface RequestOptions {
  /** Aborts the request. */
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** Timeout of this call in milliseconds; overrides the one of the client (0: none). */
  timeout?: number;
}

/** A success response of an operation with a typed result: [status, body, headers]. */
export type OutcomeSpec = [status: number, body: 'json' | 'blob' | 'text' | 'none', headers: Array<[name: string, key: string, type: 'string' | 'number' | 'boolean', multiple: boolean]>];

/** Description of one HTTP call, built by the API classes. */
export interface RequestSpec {
  method: string;
  path: string;
  pathParams?: Record<string, string | number | boolean>;
  query?: Array<[name: string, value: string | number | boolean | Array<string | number | boolean> | null | undefined, explode: boolean]>;
  headers?: Record<string, string | number | boolean | Array<string | number | boolean> | null | undefined>;
  body?:
    | { kind: 'json'; value: unknown; contentType: string }
    | { kind: 'multipart'; parts: Array<[name: string, value: unknown]> }
    | { kind: 'form'; parts: Array<[name: string, value: unknown]>; contentType: string }
    | { kind: 'binary' | 'text'; value: Blob | string | null | undefined; contentType: string };
  accept?: string;
  /** Security alternatives of the operation: each one lists the schemes applied together. */
  security: string[][];
  response: 'json' | 'blob' | 'text' | 'none';
  /** Success responses of an operation with a typed result. */
  outcomes?: OutcomeSpec[];
}

/** Thrown when the server answers with a status the operation does not declare as a success. */
export declare class ApiError extends Error {
  readonly status: number;
  readonly headers: Headers;
  /** Parsed JSON body (the error model of the contract) or the raw text when it is not JSON. */
  readonly body: unknown;
  constructor(status: number, headers: Headers, body: unknown);
}

/** Thrown when a request takes longer than its timeout; the request is aborted. */
export declare class TimeoutError extends Error {
  /** Milliseconds the request was given. */
  readonly timeout: number;
  constructor(timeout: number);
}

/** Holds the base URL, the credentials and the defaults shared by the API classes. */
export declare class ApiClient {
  constructor(config: ApiClientConfig);
  /** Sends the request an API class describes and resolves with its result. */
  request<T>(spec: RequestSpec, options?: RequestOptions): Promise<T>;
}`;
}

function infoDeclaration(context: GenerateContext, artifactVersion: string): string {
  const metadata = apifirstMetadata(context);
  const entries: Array<[string, string]> = [
    ['contract', metadata.contract!],
    ['contractTitle', context.model.info.title],
    ['contractVersion', metadata.contractVersion!],
    ['contractDigest', metadata.contractDigest!],
    ['artifactVersion', artifactVersion],
    ['generator', metadata.generator!],
  ];
  return `/** Identity of this generated library: the contract it implements and what generated it. */
export declare const API_INFO: {
${entries.map(([key, value]) => `  readonly ${key}: ${JSON.stringify(value)};`).join('\n')}
};`;
}

function eventDeclarations(model: ApiModel): string {
  const events = model.events;
  const payload = (event: (typeof events)[number]) => tsTypeName(payloadSchema(event));
  const catalog = events.map((event) => `  readonly ${JSON.stringify(event.name)}: { readonly operationId: ${JSON.stringify(event.id)}; readonly schema: ${JSON.stringify(payloadSchema(event))}; readonly contentType: ${JSON.stringify(event.payload.mediaType)}; readonly deprecated: ${event.deprecated} };`);
  const methods = events.flatMap((event) => [...jsdoc([event.summary, event.description, `Event "${event.name}".`, event.deprecated ? '@deprecated' : undefined], '  '), `  ${event.id}?(payload: ${payload(event)}): void | Promise<void>;`]);
  return `/** One broken rule of the contract: where (property path) and what. */
export interface Violation {
  field: string;
  message: string;
}

/** What the catalog says of an event: its operationId, the schema of its payload and its media type. */
export interface EventDescriptor {
  readonly operationId: string;
  readonly schema: string;
  readonly contentType: string;
  readonly deprecated: boolean;
}

/** Events of the API (the webhooks of the contract), by name. */
export declare const EVENTS: {
${catalog.join('\n')}
};

/** Name of an event of the API. */
export type EventName = keyof typeof EVENTS;

/** Payload of each event. */
export interface EventPayloads {
${events.map((event) => `  ${JSON.stringify(event.name)}: ${payload(event)};`).join('\n')}
}

/**
 * What the application does with the events it receives: one method per event, all optional. An
 * event whose method is not implemented is validated and ignored, so a new event never breaks a
 * handler.
 */
export interface EventHandler {
${methods.join('\n')}
}

/** Thrown when the payload of an event breaks the contract; it is not handled. */
export declare class InvalidEventError extends Error {
  readonly event: string;
  readonly violations: Violation[];
  constructor(event: string, violations: Violation[]);
}

/** Thrown by a dispatcher with unknownEvents: 'reject' when it receives an event this library does not know. */
export declare class UnknownEventError extends Error {
  readonly event: string;
  constructor(event: string);
}

export interface EventDispatcherOptions {
  /**
   * What to do with an event this library does not know, such as one added by a later version of
   * the API: 'ignore' it (the default: the dispatch resolves to false) or 'reject' it (UnknownEventError).
   */
  unknownEvents?: 'ignore' | 'reject';
}

/** Validates the events the application receives, whatever brought them, and calls their handler method. */
export declare class EventDispatcher {
  constructor(handler: EventHandler, options?: EventDispatcherOptions);
  /**
   * Dispatches an event whose payload is parsed JSON. Resolves to true when the event is known (its
   * method, if implemented, has run) and to false when it is unknown and ignored.
   * Rejects with an InvalidEventError when the payload breaks the contract, and with an
   * UnknownEventError for an unknown event when unknownEvents is 'reject'.
   */
  dispatch(event: string, payload: unknown): Promise<boolean>;
  /** Same as dispatch, with the payload as JSON text (the body of an HTTP request or of a queue message). */
  dispatchJson(event: string, body: string): Promise<boolean>;
}`;
}

/** Source of the .d.ts file of the library. */
export function declarationsSource(context: GenerateContext, groups: ApiGroup[], global: string, file: string, artifactVersion: string): string {
  const { model } = context;
  const sections = [
    modelsBody(model, groups, false, true),
    clientDeclarations(model),
    apiDeclarations(model, groups),
    infoDeclaration(context, artifactVersion),
    ...(model.events.length > 0 ? [eventDeclarations(model)] : []),
  ];
  return `${GENERATED_NOTICE}

/**
 * Types of ${file}.js, the JavaScript client of ${context.model.info.title} ${context.contract.version}.
 * A <script> without a module loader defines the global ${global}; CommonJS and AMD get the same API as a module.
 */
export as namespace ${global};

${sections.join('\n\n')}
`;
}
