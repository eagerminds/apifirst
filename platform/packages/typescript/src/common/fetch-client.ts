import { type ApiGroup, type ApiModel, type OperationView } from '@api-first/core/sdk';
import { clientTestCases, sampleArguments } from './client-tests.js';
import { GENERATED_NOTICE, READ_OUTCOME, authorization, jsdoc, operationSpec, referencedTypes, tsKey } from './ts.js';

/**
 * The client over the standard fetch API shared by the TypeScript clients without a framework of
 * their own: the React client (in browsers) and the backend client (Node.js and other runtimes).
 */

const TIMEOUT_ERROR = `/** Thrown when a request takes longer than its timeout; the request is aborted. */
export class TimeoutError extends Error {
  /** Milliseconds the request was given. */
  readonly timeout: number;

  constructor(timeout: number) {
    super(\`Request timed out after \${timeout} ms\`);
    this.name = 'TimeoutError';
    this.timeout = timeout;
  }
}

`;

/** request() of the backend client: the timeout wraps the exchange with the server. */
const TIMED_REQUEST = `  async request<T>(spec: RequestSpec, options: RequestOptions = {}): Promise<T> {
    const timeout = options.timeout ?? this.config.timeout;
    const expiry = timeout !== undefined && timeout > 0 ? AbortSignal.timeout(timeout) : undefined;
    const signal = expiry && options.signal ? AbortSignal.any([options.signal, expiry]) : (expiry ?? options.signal);
    try {
      return await this.exchange<T>(spec, options, signal);
    } catch (error) {
      // Aborted by the timeout and not by the caller.
      if (expiry?.aborted && !options.signal?.aborted) throw new TimeoutError(timeout!);
      throw error;
    }
  }

  private async exchange<T>(spec: RequestSpec, options: RequestOptions, signal: AbortSignal | undefined): Promise<T> {
`;

/**
 * client.ts of the fetch-based TypeScript clients: ApiClient, ApiError and the request runtime.
 * `server` writes the variant for backends: redirections are never followed (a declared one is a
 * result, as in the Java and PHP clients) and requests can time out (TimeoutError). In a browser
 * fetch follows redirections and hides them, and AbortSignal covers cancellation.
 */
export function clientSource(model: ApiModel, server = false): string {
  const schemes = Object.values(model.securitySchemes);
  const credentialKeys = schemes.map((scheme) => `    ${jsdoc([scheme.description ?? `Security scheme "${scheme.name}".`]).join(' ')}\n    ${tsKey(scheme.name)}?: Credential;`).join('\n');
  const cases = schemes.map((scheme) => `      case ${JSON.stringify(scheme.name)}:\n        ${authorization(scheme)}\n        break;`).join('\n');
  return `${GENERATED_NOTICE}

/** A credential, or a function returning it (called on every request, so tokens can be refreshed). */
export type Credential = string | (() => string | Promise<string>);

export interface ApiClientConfig {
  /** Base URL of the API, e.g. https://api.example.com/orders/v1. */
  baseUrl: string;
  /** fetch implementation; defaults to the global one. */
  fetch?: typeof fetch;
  /** Credentials by security scheme of the contract. */
  credentials?: {
${credentialKeys}
  };
  /** Headers sent with every request. */
  headers?: Record<string, string>;
${server ? '  /** Milliseconds after which a request is aborted with a TimeoutError; none by default. */\n  timeout?: number;\n' : ''}}

/** Per-call options accepted by every operation. */
export interface RequestOptions {
  /** Aborts the request. */
  signal?: AbortSignal;
  headers?: Record<string, string>;
${server ? '  /** Milliseconds for this call instead of the timeout of the client. */\n  timeout?: number;\n' : ''}}

type Scalar = string | number | boolean;

/** Description of one HTTP call, built by the generated API classes. */
export interface RequestSpec {
  method: string;
  path: string;
  pathParams?: Record<string, Scalar>;
  query?: Array<[name: string, value: Scalar | Scalar[] | null | undefined, explode: boolean]>;
  headers?: Record<string, Scalar | Scalar[] | null | undefined>;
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
export class ApiError extends Error {
  readonly status: number;
  readonly headers: Headers;
  /** Parsed JSON body (the error model of the contract) or the raw text when it is not JSON. */
  readonly body: unknown;

  constructor(status: number, headers: Headers, body: unknown) {
    super(\`HTTP \${status}\`);
    this.name = 'ApiError';
    this.status = status;
    this.headers = headers;
    this.body = body;
  }
}

${server ? TIMEOUT_ERROR : ''}/** Holds the base URL${server ? ', the credentials and the timeout' : ' and credentials'} shared by the API classes. */
export class ApiClient {
  private readonly config: ApiClientConfig;

  constructor(config: ApiClientConfig) {
    this.config = config;
  }

${server ? TIMED_REQUEST : '  async request<T>(spec: RequestSpec, options: RequestOptions = {}): Promise<T> {\n'}    const headers: Record<string, string> = { ...this.config.headers };
    if (spec.accept) headers['Accept'] = spec.accept;
    for (const [name, value] of Object.entries(spec.headers ?? {})) {
      if (value !== undefined && value !== null) headers[name] = Array.isArray(value) ? value.join(',') : String(value);
    }
    const query: Array<[string, string]> = [];
    for (const [name, value, explode] of spec.query ?? []) {
      if (value === undefined || value === null) continue;
      if (!Array.isArray(value)) query.push([name, String(value)]);
      else if (explode) for (const item of value) query.push([name, String(item)]);
      else if (value.length > 0) query.push([name, value.join(',')]);
    }
    await this.authorize(spec.security, headers, query);

    let body: string | Blob | FormData | undefined;
    if (spec.body?.kind === 'json') {
      if (spec.body.value !== undefined) {
        body = JSON.stringify(spec.body.value);
        headers['Content-Type'] = spec.body.contentType;
      }
    } else if (spec.body?.kind === 'multipart') {
      // The Content-Type header is left to fetch, which adds the multipart boundary.
      const form = new FormData();
      for (const [name, value] of spec.body.parts) {
        for (const item of Array.isArray(value) ? value : [value]) {
          if (item === undefined || item === null) continue;
          if (item instanceof Blob) form.append(name, item);
          else form.append(name, String(item));
        }
      }
      body = form;
    } else if (spec.body?.kind === 'form') {
      // application/x-www-form-urlencoded: name=value pairs, a repeated name per array item.
      const form = new URLSearchParams();
      for (const [name, value] of spec.body.parts) {
        for (const item of Array.isArray(value) ? value : [value]) if (item !== undefined && item !== null) form.append(name, String(item));
      }
      body = form.toString();
      headers['Content-Type'] = spec.body.contentType;
    } else if (spec.body && spec.body.value !== undefined && spec.body.value !== null) {
      body = spec.body.value;
      headers['Content-Type'] = spec.body.contentType;
    }

    const path = spec.path.replace(/\\{([^}]+)\\}/g, (_match, name: string) => encodeURIComponent(String(spec.pathParams?.[name] ?? '')));
    const search = query.map(([name, value]) => \`\${encodeURIComponent(name)}=\${encodeURIComponent(value)}\`).join('&');
    const url = \`\${this.config.baseUrl.replace(/\\/+$/, '')}\${path}\${search ? \`?\${search}\` : ''}\`;

    const send = this.config.fetch ?? fetch;
    const response = await send(url, {
      method: spec.method,
      headers: { ...headers, ...options.headers },
${server ? "      // Never followed: a redirection the contract declares is a result, any other an error.\n      redirect: 'manual',\n" : ''}      ...(body !== undefined ? { body } : {}),
      ${server ? '...(signal ? { signal } : {}),' : '...(options.signal ? { signal: options.signal } : {}),'}
    });
    // A declared success response (a 304 or a redirection included) is a result, not an error.
    const outcome = spec.outcomes?.find(([status]) => status === response.status);
    if (outcome !== undefined) return (await readOutcome(response, outcome)) as T;
    if (!response.ok) throw new ApiError(response.status, response.headers, await readError(response));
    return (await readBody(response, spec.response)) as T;
  }

  /** Applies the first security alternative of the operation for which every credential is configured. */
  private async authorize(security: string[][], headers: Record<string, string>, query: Array<[string, string]>): Promise<void> {
    const configured = (this.config.credentials ?? {}) as Record<string, Credential | undefined>;
    const alternative = security.find((schemes) => schemes.every((scheme) => configured[scheme] !== undefined));
    for (const scheme of alternative ?? []) {
      const source = configured[scheme]!;
      const credential = typeof source === 'function' ? await source() : source;
      switch (scheme) {
${cases}
        default:
          break;
      }
    }
  }
}

async function readBody(response: Response, kind: RequestSpec['response']): Promise<unknown> {
  switch (kind) {
    case 'json':
      return response.json();
    case 'blob':
      return response.blob();
    case 'text':
      return response.text();
    default:
      return undefined;
  }
}

${READ_OUTCOME}

async function readError(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text === '') return undefined;
  if ((response.headers.get('Content-Type') ?? '').toLowerCase().includes('json')) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text; // the body does not follow the contract; the raw text is still available
    }
  }
  return text;
}
`;
}

function operationDocs(view: OperationView, server: boolean): string[] {
  const { operation } = view;
  return jsdoc(
    [
      operation.summary,
      operation.description,
      `${operation.method.toUpperCase()} ${operation.path}`,
      '@throws ApiError when the server answers with an error status',
      server ? '@throws TimeoutError when the request takes longer than its timeout' : undefined,
      operation.deprecated ? '@deprecated' : undefined,
    ],
    '  ',
  );
}

/** api.ts of the fetch-based TypeScript clients: one class per tag and one method per operation. */
export function apiSource(model: ApiModel, groups: ApiGroup[], server = false): string {
  const classes = groups.map((group) => {
    const out = [...jsdoc([group.description, `Client of the "${group.tag}" operations.`]), `export class ${group.name}Api {`, '  private readonly client: ApiClient;', '', '  constructor(client: ApiClient) {', '    this.client = client;', '  }'];
    for (const view of group.operations) {
      const { args, spec, result } = operationSpec(view, model);
      const parameters = [...args.map((arg) => (arg.name === 'params' && arg.optional ? `params: ${arg.type} = {}` : `${arg.name}${arg.optional ? '?' : ''}: ${arg.type}`)), 'options?: RequestOptions'];
      out.push('', ...operationDocs(view, server), `  ${view.operation.id}(${parameters.join(', ')}): Promise<${result}> {`, `    return this.client.request<${result}>(`, '      {', ...spec.map((line) => `        ${line}`), '      },', '      options,', '    );', '  }');
    }
    out.push('}');
    return out.join('\n');
  });
  const body = classes.join('\n\n');
  const types = referencedTypes(body, model, groups);
  return `${GENERATED_NOTICE}

import type { ApiClient, RequestOptions } from './client.js';
${types.length > 0 ? `import type { ${types.join(', ')} } from './models.js';\n` : ''}
${body}
`;
}

/** src/index.ts of the fetch-based TypeScript clients: everything the package exports. */
export function indexSource(model: ApiModel): string {
  const events = model.events.length > 0 ? "export * from './events.js';\nexport type { Violation } from './validation.js';\n" : '';
  return `${GENERATED_NOTICE}\n\nexport * from './api.js';\nexport * from './client.js';\n${events}export * from './info.js';\nexport * from './models.js';\n`;
}

/**
 * test/client.test.ts of the fetch-based TypeScript clients: every operation against a fake fetch
 * and, in the backend client, redirections and timeouts.
 */
export function clientTestsSource(model: ApiModel, groups: ApiGroup[], server = false): string {
  const schemes = Object.values(model.securitySchemes);
  const credential = (scheme: string) => `test-${scheme}`;
  const credentials = `{ ${schemes.map((scheme) => `${tsKey(scheme.name)}: ${JSON.stringify(credential(scheme.name))}`).join(', ')} }`;
  const tests = [...clientTestCases(model, groups), ...(server ? serverTests(model, groups) : [])];

  return `${GENERATED_NOTICE}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiClient, ApiError, ${server ? 'TimeoutError, ' : ''}${groups.map((group) => `${group.name}Api`).join(', ')} } from '../src/index.js';

/** Last request received by the fake fetch, and the response it will answer with. */
let last: { method: string; url: URL; headers: Record<string, string>; body: unknown${server ? '; redirect: string | undefined' : ''} };
let answer: () => Response;

function respond(status: number, contentType: string | null, body: string | null, extra: Record<string, string | string[]> = {}): void {
  answer = () => {
    const headers = new Headers(contentType ? { 'Content-Type': contentType } : {});
    for (const [name, value] of Object.entries(extra)) for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
    return new Response(body, { status, headers });
  };
}

${server ? `const credentials = ${credentials};\n` : ''}const client = new ApiClient({
  baseUrl: 'http://localhost/base/',
  credentials${server ? '' : `: ${credentials}`},
  fetch: async (input, init) => {
    last = { method: init?.method ?? 'GET', url: new URL(String(input)), headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body ?? undefined${server ? ', redirect: init?.redirect' : ''} };
    return answer();
  },
});

${tests.join('\n\n')}
`;
}

/** Tests of the backend client: redirections are never followed, and requests time out. */
function serverTests(model: ApiModel, groups: ApiGroup[]): string[] {
  const operations = groups.flatMap((group) => group.operations.map((view) => ({ group, view })));
  const tests: string[] = [];
  // An operation that does not declare a 302: the redirection is an error that carries the Location.
  const plain = operations.find(({ view }) => !view.outcomes.some((outcome) => outcome.status === 302));
  if (plain) {
    const call = `new ${plain.group.name}Api(client).${plain.view.operation.id}(${sampleArguments(model, plain.view).join(', ')})`;
    tests.push(
      [
        "test('redirections are never followed: one the operation does not declare is an ApiError', async () => {",
        "  respond(302, null, null, { Location: 'http://localhost/elsewhere' });",
        `  await assert.rejects(${call}, (error: unknown) => {`,
        '    assert.ok(error instanceof ApiError);',
        '    assert.equal(error.status, 302);',
        "    assert.equal(error.headers.get('Location'), 'http://localhost/elsewhere');",
        '    return true;',
        '  });',
        "  assert.equal(last.redirect, 'manual');",
        '});',
      ].join('\n'),
    );
  }
  const first = operations[0];
  if (first) {
    const args = sampleArguments(model, first.view);
    const call = (client: string, options?: string) => `new ${first.group.name}Api(${client}).${first.view.operation.id}(${[...args, ...(options ? [options] : [])].join(', ')})`;
    tests.push(`test('a request that takes longer than its timeout is aborted with a TimeoutError', async () => {
  // A server that never answers: fetch only settles when its signal aborts, as the real one.
  const slow = new ApiClient({
    baseUrl: 'http://localhost/base/',
    credentials,
    timeout: 20,
    fetch: (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init!.signal!;
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener('abort', () => reject(signal.reason));
      }),
  });
  await assert.rejects(${call('slow')}, (error: unknown) => error instanceof TimeoutError && error.timeout === 20);
  // The timeout of a call replaces the one of the client.
  await assert.rejects(${call('slow', '{ timeout: 5 }')}, (error: unknown) => error instanceof TimeoutError && error.timeout === 5);
  // Cancelled by the caller before its time is up: not a timeout.
  const controller = new AbortController();
  const pending = ${call('slow', '{ signal: controller.signal, timeout: 60_000 }')};
  controller.abort();
  await assert.rejects(pending, (error: unknown) => !(error instanceof TimeoutError));
});`);
  }
  return tests;
}
