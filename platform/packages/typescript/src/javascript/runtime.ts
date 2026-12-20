import { payloadSchema, type ApiModel } from '@api-first/core/sdk';
import { eventSchemaNames } from '../common/events.js';
import { authorization } from '../common/ts.js';
import { schemaEntries } from '../common/validation.js';

/**
 * Runtime of the JavaScript client, written in ECMAScript 2017 so that it runs unchanged in
 * browsers, WebViews (Cordova, Capacitor) and Node.js: no optional chaining, nullish coalescing,
 * object spread or class fields. Each piece is a section of the UMD factory of the library.
 */

/** A documentation comment that keeps blank lines and indentation. */
export function block(lines: string[], indentation = ''): string {
  const body = lines.flatMap((line) => line.replace(/\*\//g, '* /').split('\n'));
  return [`${indentation}/**`, ...body.map((line) => `${indentation} * ${line}`.trimEnd()), `${indentation} */`].join('\n');
}

/** HTTP runtime: errors, the client (credentials, timeout, fetch) and the readers of responses. */
export function clientRuntime(model: ApiModel): string {
  const schemes = Object.values(model.securitySchemes);
  const cases = schemes.map((scheme) => `      case ${JSON.stringify(scheme.name)}:\n        ${authorization(scheme)}\n        break;`).join('\n');
  return `/** Thrown when the server answers with a status the operation does not declare as a success. */
class ApiError extends Error {
  /**
   * @param {number} status HTTP status of the response
   * @param {Headers} headers headers of the response
   * @param {unknown} body parsed JSON body (the error model of the contract) or the raw text when it is not JSON
   */
  constructor(status, headers, body) {
    super('HTTP ' + status);
    this.name = 'ApiError';
    this.status = status;
    this.headers = headers;
    this.body = body;
  }
}

/** Thrown when a request takes longer than its timeout; the request is aborted. */
class TimeoutError extends Error {
  /** @param {number} timeout milliseconds the request was given */
  constructor(timeout) {
    super('Request timed out after ' + timeout + ' ms');
    this.name = 'TimeoutError';
    this.timeout = timeout;
  }
}

/**
 * Holds the base URL, the credentials and the defaults shared by the API classes.
 *
 * config.baseUrl     base URL of the API, e.g. https://api.example.com/orders/v1
 * config.credentials credentials by security scheme of the contract: a string, or a function returning
 *                    it (or a promise of it), called on every request so tokens can be refreshed
 * config.headers     headers sent with every request
 * config.timeout     milliseconds after which a request is aborted with a TimeoutError (none by default)
 * config.fetch       fetch implementation; defaults to the global one
 */
class ApiClient {
  constructor(config) {
    if (!config || typeof config.baseUrl !== 'string') throw new TypeError('ApiClient: config.baseUrl is required');
    this.config = config;
  }

  /**
   * Sends the request an API class describes and resolves with its result.
   * options.signal aborts the request; options.headers and options.timeout apply to this call only.
   */
  async request(spec, options) {
    const settings = options || {};
    const timeout = settings.timeout !== undefined ? settings.timeout : this.config.timeout;
    if (!(timeout > 0)) return send(this.config, spec, settings, settings.signal);

    // Without AbortController (very old browsers) the request cannot be cancelled, but the call still
    // rejects with a TimeoutError when its time is up.
    const controller = typeof AbortController === 'function' ? new AbortController() : undefined;
    const caller = settings.signal;
    const forward = () => controller.abort();
    if (controller && caller) {
      if (caller.aborted) controller.abort();
      else caller.addEventListener('abort', forward);
    }
    let timer;
    const expiry = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new TimeoutError(timeout));
        if (controller) controller.abort();
      }, timeout);
    });
    try {
      return await Promise.race([send(this.config, spec, settings, controller ? controller.signal : caller), expiry]);
    } finally {
      clearTimeout(timer);
      if (controller && caller) caller.removeEventListener('abort', forward);
    }
  }
}

async function send(config, spec, options, signal) {
  const headers = Object.assign({}, config.headers);
  if (spec.accept) headers['Accept'] = spec.accept;
  const declared = spec.headers || {};
  for (const name of Object.keys(declared)) {
    const value = declared[name];
    if (value !== undefined && value !== null) headers[name] = Array.isArray(value) ? value.join(',') : String(value);
  }
  const query = [];
  for (const [name, value, explode] of spec.query || []) {
    if (value === undefined || value === null) continue;
    if (!Array.isArray(value)) query.push([name, String(value)]);
    else if (explode) for (const item of value) query.push([name, String(item)]);
    else if (value.length > 0) query.push([name, value.join(',')]);
  }
  await authorize(config.credentials || {}, spec.security, headers, query);

  let body;
  const content = spec.body;
  if (content && content.kind === 'json') {
    if (content.value !== undefined) {
      body = JSON.stringify(content.value);
      headers['Content-Type'] = content.contentType;
    }
  } else if (content && content.kind === 'multipart') {
    // The Content-Type header is left to fetch, which adds the multipart boundary.
    body = new FormData();
    for (const [name, value] of content.parts) {
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item === undefined || item === null) continue;
        if (isBlob(item)) body.append(name, item);
        else body.append(name, String(item));
      }
    }
  } else if (content && content.kind === 'form') {
    // application/x-www-form-urlencoded: name=value pairs, a repeated name per array item.
    const form = new URLSearchParams();
    for (const [name, value] of content.parts) {
      for (const item of Array.isArray(value) ? value : [value]) if (item !== undefined && item !== null) form.append(name, String(item));
    }
    body = form.toString();
    headers['Content-Type'] = content.contentType;
  } else if (content && content.value !== undefined && content.value !== null) {
    body = content.value;
    headers['Content-Type'] = content.contentType;
  }

  const values = spec.pathParams || {};
  const path = spec.path.replace(/\\{([^}]+)\\}/g, (match, name) => encodeURIComponent(values[name] === undefined || values[name] === null ? '' : String(values[name])));
  const search = query.map((pair) => encodeURIComponent(pair[0]) + '=' + encodeURIComponent(pair[1])).join('&');
  const url = config.baseUrl.replace(/\\/+$/, '') + path + (search ? '?' + search : '');

  const init = { method: spec.method, headers: Object.assign(headers, options.headers) };
  if (body !== undefined) init.body = body;
  if (signal) init.signal = signal;
  // Called as a plain function: the global fetch throws "Illegal invocation" when called as a method of another object.
  const fetcher = config.fetch || (typeof fetch === 'function' ? fetch : undefined);
  if (!fetcher) throw new TypeError('fetch is not available: pass one in the configuration of the ApiClient (config.fetch)');
  const response = await fetcher(url, init);
  // A declared success response (a 304 or a redirection included) is a result, not an error.
  const outcome = (spec.outcomes || []).find((candidate) => candidate[0] === response.status);
  if (outcome !== undefined) return readOutcome(response, outcome);
  if (!response.ok) throw new ApiError(response.status, response.headers, await readError(response));
  return readBody(response, spec.response);
}

/** Applies the first security alternative of the operation for which every credential is configured. */
async function authorize(credentials, security, headers, query) {
  const alternative = security.find((schemes) => schemes.every((scheme) => credentials[scheme] !== undefined));
  for (const scheme of alternative || []) {
    const source = credentials[scheme];
    const credential = typeof source === 'function' ? await source() : source;
    switch (scheme) {
${cases}
      default:
        break;
    }
  }
}

function isBlob(value) {
  return typeof Blob === 'function' && value instanceof Blob;
}

async function readBody(response, kind) {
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

/** Reads the result of a declared success response: its status, its body and its headers. */
async function readOutcome(response, outcome) {
  const kind = outcome[1];
  const headers = outcome[2];
  const result = { status: outcome[0] };
  if (kind !== 'none') result.body = await readBody(response, kind);
  if (headers.length > 0) {
    const values = {};
    for (const [name, key, type, multiple] of headers) {
      // Set-Cookie cannot be joined with commas; browsers never expose it.
      const cookies = multiple && name.toLowerCase() === 'set-cookie' && typeof response.headers.getSetCookie === 'function';
      const raw = cookies ? response.headers.getSetCookie() : response.headers.get(name);
      if (raw === null || (Array.isArray(raw) && raw.length === 0)) continue;
      const items = Array.isArray(raw) ? raw : multiple ? raw.split(',').map((item) => item.trim()) : [raw];
      const converted = items.map((item) => (type === 'number' ? Number(item) : type === 'boolean' ? item === 'true' : item));
      values[key] = multiple ? converted : converted[0];
    }
    result.headers = values;
  }
  return result;
}

async function readError(response) {
  const text = await response.text();
  if (text === '') return undefined;
  if ((response.headers.get('Content-Type') || '').toLowerCase().includes('json')) {
    try {
      return JSON.parse(text);
    } catch (error) {
      return text; // the body does not follow the contract; the raw text is still available
    }
  }
  return text;
}

/** Rejects a call whose required argument is missing, before anything is sent. */
function required(operation, name, value) {
  if (value === undefined || value === null) throw new TypeError(operation + ': ' + name + ' is required');
}`;
}

/**
 * Validation runtime: checks a value against the schemas of the contract, which are data
 * (SCHEMAS). The dispatcher validates the payload of every event with it.
 */
export function validationRuntime(model: ApiModel): string {
  return String.raw`const FORMATS = {
  date: /^\d{4}-\d{2}-\d{2}$/,
  'date-time': /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/,
  uuid: /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/,
  email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
};

const patterns = new Map();

/** Path of a property (a.b) or an item (a[0]) inside a value. */
function child(path, key) {
  if (typeof key === 'number') return path + '[' + key + ']';
  return path === '' ? key : path + '.' + key;
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !isBlob(value);
}

/** Checks a value against a type of the contract, appending what is wrong to errors ({ field, message }). */
function check(spec, value, path, errors) {
  const fail = (message) => {
    errors.push({ field: path === '' ? 'body' : path, message: message });
  };
  if (value === null) {
    if (!spec.nullable) fail('must not be null');
    return;
  }
  switch (spec.kind) {
    case 'string': {
      if (typeof value !== 'string') return fail('must be a string');
      if (spec.values !== undefined && !spec.values.includes(value)) return fail('must be ' + spec.values.map((item) => JSON.stringify(item)).join(' or '));
      const length = Array.from(value).length;
      if (spec.minLength !== undefined && length < spec.minLength) fail('must have at least ' + spec.minLength + ' character(s)');
      if (spec.maxLength !== undefined && length > spec.maxLength) fail('must have at most ' + spec.maxLength + ' character(s)');
      if (spec.pattern !== undefined) {
        let regex = patterns.get(spec.pattern);
        if (regex === undefined) patterns.set(spec.pattern, (regex = new RegExp(spec.pattern, 'u')));
        if (!regex.test(value)) fail('does not match the expected format');
      }
      const format = spec.format !== undefined ? FORMATS[spec.format] : undefined;
      if (format !== undefined && (!format.test(value) || (spec.format.startsWith('date') && Number.isNaN(Date.parse(value))))) fail('must be a valid ' + spec.format);
      return;
    }
    case 'integer':
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return fail('must be a number');
      if (spec.kind === 'integer' && !Number.isInteger(value)) return fail('must be an integer');
      if (spec.minimum !== undefined && (spec.exclusiveMinimum ? value <= spec.minimum : value < spec.minimum)) fail('must be ' + (spec.exclusiveMinimum ? 'greater than ' : 'at least ') + spec.minimum);
      if (spec.maximum !== undefined && (spec.exclusiveMaximum ? value >= spec.maximum : value > spec.maximum)) fail('must be ' + (spec.exclusiveMaximum ? 'less than ' : 'at most ') + spec.maximum);
      if (spec.multipleOf !== undefined && Math.abs(value / spec.multipleOf - Math.round(value / spec.multipleOf)) > 1e-9) fail('must be a multiple of ' + spec.multipleOf);
      return;
    }
    case 'boolean':
      if (typeof value !== 'boolean') fail('must be a boolean');
      return;
    case 'binary':
      if (!isBlob(value)) fail('must be a file');
      return;
    case 'any':
      return;
    case 'array': {
      if (!Array.isArray(value)) return fail('must be an array');
      if (spec.minItems !== undefined && value.length < spec.minItems) fail('must have at least ' + spec.minItems + ' item(s)');
      if (spec.maxItems !== undefined && value.length > spec.maxItems) fail('must have at most ' + spec.maxItems + ' item(s)');
      if (spec.uniqueItems && new Set(value.map((item) => JSON.stringify(item))).size !== value.length) fail('must not contain duplicate items');
      value.forEach((item, index) => check(spec.items, item, child(path, index), errors));
      return;
    }
    case 'map': {
      if (!isRecord(value)) return fail('must be an object');
      for (const key of Object.keys(value)) check(spec.values, value[key], child(path, key), errors);
      return;
    }
    case 'ref':
      return checkNamed(spec.name, value, path, errors);
  }
}

function checkNamed(name, value, path, errors) {
  const schema = SCHEMAS[name];
  const fail = (message, field) => {
    const at = field === undefined ? path : field;
    errors.push({ field: at === '' ? 'body' : at, message: message });
  };
  if (schema.kind === 'enum') {
    if (!schema.values.includes(value)) fail('must be one of ' + schema.values.join(', '));
    return;
  }
  if (!isRecord(value)) return fail('must be an object');
  if (schema.kind === 'union') {
    const tag = value[schema.property];
    if (tag === undefined) return fail('is required', child(path, schema.property));
    const variant = typeof tag === 'string' && Object.prototype.hasOwnProperty.call(schema.mapping, tag) ? schema.mapping[tag] : undefined;
    if (variant === undefined) return fail('must be one of ' + Object.keys(schema.mapping).join(', '), child(path, schema.property));
    return checkNamed(variant, value, path, errors);
  }
  for (const [property, type, isRequired] of schema.properties) {
    const item = value[property];
    if (item === undefined) {
      if (isRequired) fail('is required', child(path, property));
    } else {
      check(type, item, child(path, property), errors);
    }
  }
}

/** Violations ({ field, message }) of a value against a named schema of the contract; empty when it is valid. */
function validate(name, value) {
  const errors = [];
  checkNamed(name, value, '', errors);
  return errors;
}

/** Schemas of the contract with their constraints, as data the validation runtime interprets. */
const SCHEMAS = {
${schemaEntries(model, eventSchemaNames(model)).join('\n')}
};`;
}

/** Events of the contract: catalog, errors and a dispatcher that validates what it receives. */
export function eventsRuntime(model: ApiModel): string {
  const catalog = model.events.map(
    (event) =>
      `  ${JSON.stringify(event.name)}: Object.freeze({ operationId: ${JSON.stringify(event.id)}, schema: ${JSON.stringify(payloadSchema(event))}, contentType: ${JSON.stringify(event.payload.mediaType)}, deprecated: ${event.deprecated} }),`,
  );
  const handlers = model.events.map((event) => `${event.id}(payload)${[event.summary ? `: ${event.summary.trim()}` : '', event.deprecated ? ' (deprecated)' : ''].join('')}`);
  return `/** Events of the API (the webhooks of the contract), by name: operationId, payload schema, media type. */
const EVENTS = Object.freeze({
${catalog.join('\n')}
});

/** Thrown when the payload of an event breaks the contract; it is not handled. */
class InvalidEventError extends Error {
  constructor(event, violations) {
    super('Invalid payload of event ' + event + ': ' + violations.map((violation) => violation.field + ' ' + violation.message).join('; '));
    this.name = 'InvalidEventError';
    this.event = event;
    this.violations = violations;
  }
}

/** Thrown by a dispatcher with unknownEvents: 'reject' when it receives an event this library does not know. */
class UnknownEventError extends Error {
  constructor(event) {
    super('Unknown event ' + event);
    this.name = 'UnknownEventError';
    this.event = event;
  }
}

${block([
  'Validates the events the application receives, whatever brought them, and calls their handler method.',
  '',
  'The handler has one optional method per event; an event whose method is not implemented is validated',
  'and ignored, so a new event never breaks a handler:',
  ...handlers.map((handler) => `  ${handler}`),
  '',
  "options.unknownEvents: what to do with an event this library does not know, such as one added by a later",
  "version of the API: 'ignore' it (the default: the dispatch resolves to false) or 'reject' it (UnknownEventError).",
])}
class EventDispatcher {
  constructor(handler, options) {
    this.handler = handler || {};
    this.unknownEvents = options && options.unknownEvents === 'reject' ? 'reject' : 'ignore';
  }

  /**
   * Dispatches an event whose payload is parsed JSON. Resolves to true when the event is known (its
   * method, if implemented, has run) and to false when it is unknown and ignored.
   * Rejects with an InvalidEventError when the payload breaks the contract.
   */
  async dispatch(event, payload) {
    if (!known(this.unknownEvents, event)) return false;
    const violations = validate(EVENTS[event].schema, payload);
    if (violations.length > 0) throw new InvalidEventError(event, violations);
    const method = this.handler[EVENTS[event].operationId];
    if (typeof method === 'function') await method.call(this.handler, payload);
    return true;
  }

  /** Same as dispatch, with the payload as JSON text (the body of an HTTP request or of a queue message). */
  async dispatchJson(event, body) {
    if (!known(this.unknownEvents, event)) return false;
    let payload;
    try {
      payload = JSON.parse(body);
    } catch (error) {
      throw new InvalidEventError(event, [{ field: 'body', message: 'must be valid JSON' }]);
    }
    return this.dispatch(event, payload);
  }
}

function known(unknownEvents, event) {
  if (Object.prototype.hasOwnProperty.call(EVENTS, event)) return true;
  if (unknownEvents === 'reject') throw new UnknownEventError(event);
  return false;
}`;
}
