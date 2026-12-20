import { GENERATED_NOTICE } from '../common/ts.js';

/**
 * Runtime shipped inside every generated Hono library (src/runtime.ts). It is the same for every
 * contract: the contract-specific parts (schemas and operations) are plain data generated next to
 * it, which this code interprets. No dependency besides Hono.
 */
export const RUNTIME_SOURCE = `${GENERATED_NOTICE}

${String.raw`import type { Context, Env, Hono } from 'hono';
import type { StatusCode } from 'hono/utils/http-status';
import { check, child, isRecord, type Schemas, type TypeSpec, type Violation } from './validation.js';

/** Implementations may answer synchronously or with a promise. */
export type Awaitable<T> = T | Promise<T>;

/** A file returned by a download operation. The content may also be a stream. */
export interface FileContent {
  content: Blob | ArrayBuffer | Uint8Array | ReadableStream<Uint8Array> | string;
  /** Sent as Content-Disposition: attachment; filename="...". */
  filename?: string;
  /** Overrides the media type declared by the contract. */
  contentType?: string;
}

/** What a hook needs to know about the operation being served. */
export interface OperationInfo {
  operationId: string;
  /** Tag that groups the operation; its interface is the one implementing it. */
  tag: string;
  method: string;
  /** Path template of the contract, e.g. /orders/{orderId}. */
  path: string;
  /** Security alternatives (OR) of scheme to scopes (AND); empty when the operation is public. */
  security: Array<Record<string, string[]>>;
}

export interface ParamSpec {
  name: string;
  /** Member of the params object (query and header parameters). */
  key: string;
  in: 'path' | 'query' | 'header';
  /** Name of the path parameter in the Hono route. */
  routeName?: string;
  required: boolean;
  explode: boolean;
  type: TypeSpec;
  default?: unknown;
}

export interface OperationSpec extends OperationInfo {
  /** Key of the implementation in the apis object passed to registerRoutes. */
  api: string;
  /** Path in Hono syntax, e.g. /orders/:orderId. */
  routePath: string;
  /** Path parameters first, in the order of the path template. */
  params: ParamSpec[];
  /** True when the implementation receives a params object. */
  paramsObject: boolean;
  body?: { kind: 'json' | 'multipart' | 'form' | 'binary' | 'text'; mediaType: string; required: boolean; type: TypeSpec };
  response: ResponseSpec;
  /**
   * Success responses of an operation whose implementation returns a typed result (status, body and
   * headers) instead of the body alone.
   */
  outcomes?: OutcomeSpec[];
}

export interface ResponseSpec {
  status: number;
  kind: 'json' | 'binary' | 'text' | 'none';
  mediaType?: string;
}

export interface OutcomeSpec extends ResponseSpec {
  /** Headers of the response: HTTP name, member of the result's headers, required, one line per value. */
  headers: Array<{ name: string; key: string; required: boolean; multiple: boolean }>;
}

export interface RouteOptions<E extends Env = Env> {
  /**
   * Runs before the request is read, e.g. to authenticate with operation.security.
   * Return a Response to answer without calling the implementation.
   */
  beforeOperation?: (c: Context<E>, operation: OperationInfo) => Awaitable<Response | void>;
  /** Renders a request that breaks the contract; by default a 400 problem+json listing the violations. */
  onInvalidRequest?: (c: Context<E>, violations: Violation[], operation: OperationInfo) => Awaitable<Response>;
}

/** Body accepted by Context.newResponse. */
type ResponseData = Parameters<Context['newResponse']>[0];

/**
 * Problem details (RFC 9457), the rendering of the errors raised before the business logic runs.
 * Given the Hono context first, the response also carries what was set on it (c.header, setCookie).
 */
export function problem(status: number, title: string, detail?: string, errors?: Violation[]): Response;
export function problem<E extends Env>(c: Context<E>, status: number, title: string, detail?: string, errors?: Violation[]): Response;
export function problem(...args: unknown[]): Response {
  const c = typeof args[0] === 'number' ? undefined : (args.shift() as Context);
  const [status, title, detail, errors] = args as [number, string, string | undefined, Violation[] | undefined];
  const body: Record<string, unknown> = { type: 'about:blank', title: title, status: status };
  if (detail !== undefined) body['detail'] = detail;
  if (errors !== undefined && errors.length > 0) body['errors'] = errors;
  const headers = { 'Content-Type': 'application/problem+json' };
  if (c === undefined) return new Response(JSON.stringify(body), { status: status, headers: headers });
  return c.newResponse(JSON.stringify(body), status as StatusCode, headers);
}

// ---------------------------------------------------------------- reading the request

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** Converts the text of a parameter or form field to the type of the contract. */
function parse(schemas: Schemas, spec: TypeSpec, raw: string, path: string, errors: Violation[]): unknown {
  let kind: string = spec.kind;
  if (spec.kind === 'ref') {
    const schema = schemas[spec.name]!;
    kind = schema.kind === 'enum' && schema.valueType === 'integer' ? 'integer' : 'string';
  }
  if (kind === 'integer' || kind === 'number') {
    if (NUMBER.test(raw)) return Number(raw);
    errors.push({ field: path, message: 'must be a number' });
    return undefined;
  }
  if (kind === 'boolean') {
    if (raw === 'true' || raw === 'false') return raw === 'true';
    errors.push({ field: path, message: 'must be true or false' });
    return undefined;
  }
  return raw;
}

function readParam<E extends Env>(c: Context<E>, schemas: Schemas, param: ParamSpec, errors: Violation[]): unknown {
  let raws: string[] | undefined;
  if (param.in === 'path') {
    const value = c.req.param(param.routeName!);
    raws = value === undefined ? undefined : [value];
  } else if (param.in === 'query') {
    const values = c.req.queries(param.name);
    raws = values !== undefined && values.length > 0 ? values : undefined;
  } else {
    const value = c.req.header(param.name);
    raws = value === undefined ? undefined : [value];
  }
  if (raws === undefined) {
    if (param.default !== undefined) return structuredClone(param.default);
    if (param.required) errors.push({ field: param.name, message: 'is required' });
    return undefined;
  }
  const before = errors.length;
  let value: unknown;
  if (param.type.kind === 'array') {
    const items = param.in === 'query' && param.explode ? raws : raws.join(',').split(',').filter((item) => item !== '');
    const itemType = param.type.items;
    value = items.map((item, index) => parse(schemas, itemType, item, child(param.name, index), errors));
  } else {
    value = parse(schemas, param.type, raws[0]!, param.name, errors);
  }
  if (errors.length === before) check(schemas, param.type, value, param.name, errors);
  return value;
}

function formValue(schemas: Schemas, spec: TypeSpec, item: string | File, path: string, errors: Violation[]): unknown {
  if (spec.kind === 'binary') {
    if (typeof item === 'string') errors.push({ field: path, message: 'must be a file' });
    return item;
  }
  if (typeof item !== 'string') {
    errors.push({ field: path, message: 'must be a value, not a file' });
    return undefined;
  }
  return parse(schemas, spec, item, path, errors);
}

async function readBody<E extends Env>(c: Context<E>, schemas: Schemas, body: NonNullable<OperationSpec['body']>, errors: Violation[]): Promise<unknown> {
  const missing = (): undefined => {
    if (body.required) errors.push({ field: 'body', message: 'is required' });
    return undefined;
  };
  switch (body.kind) {
    case 'json': {
      const text = await c.req.text();
      if (text.trim() === '') return missing();
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        errors.push({ field: 'body', message: 'is not valid JSON' });
        return undefined;
      }
      check(schemas, body.type, value, '', errors);
      return value;
    }
    case 'multipart':
    case 'form': {
      if (!/multipart\/form-data|application\/x-www-form-urlencoded/i.test(c.req.header('Content-Type') ?? '')) return missing();
      const form = await c.req.parseBody({ all: true });
      const schema = body.type.kind === 'ref' ? schemas[body.type.name] : undefined;
      const value: Record<string, unknown> = {};
      const before = errors.length;
      for (const [name, type] of schema?.kind === 'object' ? schema.properties : []) {
        const raw = form[name];
        if (raw === undefined) continue;
        const list = Array.isArray(raw) ? raw : [raw];
        value[name] = type.kind === 'array' ? list.map((item, index) => formValue(schemas, type.items, item, child(name, index), errors)) : formValue(schemas, type, list[0]!, name, errors);
      }
      if (errors.length === before) check(schemas, body.type, value, '', errors);
      return value;
    }
    case 'binary': {
      const content = await c.req.arrayBuffer();
      if (content.byteLength === 0) return missing();
      return new Blob([content], { type: c.req.header('Content-Type') ?? body.mediaType });
    }
    case 'text': {
      const text = await c.req.text();
      return text === '' ? missing() : text;
    }
  }
}

// ---------------------------------------------------------------- writing the response

/**
 * Writes a body with the status and media type of the contract. The response is created from the
 * context, so headers and cookies set on it (c.header, setCookie) are kept; the headers of the
 * contract prevail over them.
 */
function write<E extends Env>(c: Context<E>, response: ResponseSpec, body: unknown, headers: Record<string, string | string[]> = {}): Response {
  const { kind, mediaType } = response;
  const status = response.status as StatusCode;
  switch (kind) {
    case 'none':
      // A response without body has no media type, whatever the implementation set.
      c.header('Content-Type', undefined);
      return c.newResponse(null, status, headers);
    case 'json':
      return c.newResponse(body === undefined ? null : JSON.stringify(body), status, { ...headers, 'Content-Type': mediaType! });
    case 'text':
      return c.newResponse(String(body ?? ''), status, { ...headers, 'Content-Type': mediaType! });
    case 'binary': {
      const file = body as FileContent;
      const fileHeaders: Record<string, string | string[]> = { ...headers, 'Content-Type': file.contentType ?? mediaType! };
      if (file.filename !== undefined) fileHeaders['Content-Disposition'] = 'attachment; filename="' + file.filename.replace(/["\\\r\n]/g, '') + '"';
      return c.newResponse(file.content as ResponseData, status, fileHeaders);
    }
  }
}

/**
 * Writes a typed result: { status, body, headers }. A status the contract does not declare, or a
 * required header left out, breaks the contract: the client gets a 500 problem instead.
 */
function writeResult<E extends Env>(c: Context<E>, operation: OperationSpec, result: unknown): Response {
  const value = (isRecord(result) ? result : {}) as { status?: unknown; body?: unknown; headers?: Record<string, unknown> };
  const outcome = operation.outcomes!.find((candidate) => candidate.status === value.status);
  const breach = (detail: string): Response => problem(c, 500, 'Internal Server Error', 'The implementation of ' + operation.operationId + ' ' + detail);
  if (outcome === undefined) return breach('answered with status ' + String(value.status) + ', which the contract does not declare.');
  const headers: Record<string, string | string[]> = {};
  for (const header of outcome.headers) {
    const raw = isRecord(value.headers) ? value.headers[header.key] : undefined;
    if (raw === undefined || raw === null) {
      if (header.required) return breach('did not set the required header ' + header.name + ' of status ' + outcome.status + '.');
      continue;
    }
    headers[header.name] = Array.isArray(raw) ? raw.map((item) => String(item)) : String(raw);
  }
  return write(c, outcome, value.body, headers);
}

// ---------------------------------------------------------------- routes

type Implementation = Record<string, (...args: unknown[]) => unknown>;

/**
 * Registers one route per operation: reads and validates the request, calls the implementation and
 * writes its result as the contract declares. Every response is created from the Hono context, so
 * what the implementation or beforeOperation set on it reaches the client. Errors thrown by the
 * implementation (HTTPException included) reach the error handling of the application.
 */
export function mount<E extends Env>(app: Hono<E>, operations: readonly OperationSpec[], schemas: Schemas, apis: Record<string, object | undefined>, options: RouteOptions<E>): void {
  for (const operation of operations) {
    app.on(operation.method, operation.routePath, async (c) => {
      if (options.beforeOperation !== undefined) {
        const early = await options.beforeOperation(c, operation);
        if (early !== undefined) return early;
      }
      const api = apis[operation.api] as Implementation | undefined;
      if (api === undefined) return problem(c, 501, 'Not Implemented', 'No implementation of the "' + operation.tag + '" operations is available.');

      const errors: Violation[] = [];
      const args: unknown[] = [];
      const params: Record<string, unknown> = {};
      for (const param of operation.params) {
        const value = readParam(c, schemas, param, errors);
        if (param.in === 'path') args.push(value);
        else if (value !== undefined) params[param.key] = value;
      }
      const body = operation.body !== undefined ? await readBody(c, schemas, operation.body, errors) : undefined;
      if (errors.length > 0) {
        if (options.onInvalidRequest !== undefined) return options.onInvalidRequest(c, errors, operation);
        return problem(c, 400, 'Bad Request', 'The request does not satisfy the contract.', errors);
      }
      if (operation.body !== undefined) args.push(body);
      if (operation.paramsObject) args.push(params);
      args.push(c);
      const result = await api[operation.operationId]!.apply(api, args);
      return operation.outcomes !== undefined ? writeResult(c, operation, result) : write(c, operation.response, result);
    });
  }
}
`}`;
