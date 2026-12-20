import { errorResponses, operationsByTag, parametersIn, primaryContent, successResponse, successResponses } from '../model/helpers.js';
import type { ApiEvent, ApiModel, Content, Operation, Parameter, Response, TypeUse } from '../model/types.js';
import { camelCase, pascalCase, upperSnakeCase } from './naming.js';
import { sampleOf } from './samples.js';

/** A header of a success response, as generated code sets and reads it. */
export interface HeaderView {
  /** Name on the wire, e.g. Cache-Control. */
  name: string;
  /** Identifier in generated code, e.g. cacheControl. */
  key: string;
  required: boolean;
  description?: string;
  type: TypeUse;
  /** Array schema: one header line per value (Set-Cookie). */
  multiple: boolean;
}

/** One success response (2xx or 3xx) an implementation may answer with. */
export interface OutcomeView {
  status: number;
  response: Response;
  /** Body of the response, when it has one. */
  result?: Content;
  headers: HeaderView[];
}

/**
 * Shape every generator gives to an operation, so the libraries look alike across languages:
 *
 *   result operationId(pathParam..., [body], [params])
 *
 * Path parameters are positional. Query and header parameters travel in one `<OperationId>Params`
 * object, so adding an optional parameter never changes a generated signature.
 */
export interface OperationView {
  operation: Operation;
  pathParams: Parameter[];
  queryParams: Parameter[];
  headerParams: Parameter[];
  /** Query and header parameters, the members of the params object. */
  optionParams: Parameter[];
  /** Name of the params object type, when the operation has query or header parameters. */
  paramsName?: string;
  /** True when at least one member of the params object is required. */
  paramsRequired: boolean;
  body?: Content & { required: boolean };
  success?: Response;
  /** Body of the success response, when it has one. */
  result?: Content;
  successStatus: number;
  /** Every success response, lowest status first. */
  outcomes: OutcomeView[];
  /**
   * True when the implementation returns a typed result (status, body and headers) instead of the
   * body alone: the operation has several success responses, or headers in one of them.
   */
  resultForm: boolean;
  errors: Response[];
}

export interface ApiGroup {
  /** PascalCase name derived from the tag; generators append their own suffix (Api, Controller...). */
  name: string;
  tag: string;
  description?: string;
  operations: OperationView[];
}

export function viewOf(operation: Operation): OperationView {
  const queryParams = parametersIn(operation, 'query');
  const headerParams = parametersIn(operation, 'header');
  const optionParams = [...queryParams, ...headerParams];
  const body = operation.requestBody ? primaryContent(operation.requestBody.contents) : undefined;
  const success = successResponse(operation);
  const result = success ? primaryContent(success.contents) : undefined;
  const outcomes = successResponses(operation).map(outcomeOf);
  return {
    operation,
    pathParams: orderedPathParams(operation),
    queryParams,
    headerParams,
    optionParams,
    ...(optionParams.length > 0 ? { paramsName: `${pascalCase(operation.id)}Params` } : {}),
    paramsRequired: optionParams.some((parameter) => parameter.required),
    ...(body ? { body: { ...body, required: operation.requestBody!.required } } : {}),
    ...(success ? { success } : {}),
    ...(result ? { result } : {}),
    successStatus: success ? Number(success.status) : 200,
    outcomes,
    resultForm: outcomes.length > 1 || outcomes.some((outcome) => outcome.headers.length > 0),
    errors: errorResponses(operation),
  };
}

function outcomeOf(response: Response): OutcomeView {
  const result = primaryContent(response.contents);
  // OpenAPI ignores a response header named Content-Type: the content of the response sets it.
  const headers = response.headers
    .filter((header) => header.name.toLowerCase() !== 'content-type')
    .map((header) => ({
      name: header.name,
      // Header names are case-insensitive: only the separators split words (ETag -> etag).
      key: camelCase(header.name.toLowerCase()),
      required: header.required,
      ...(header.description ? { description: header.description } : {}),
      type: header.type,
      multiple: header.type.type.kind === 'array',
    }));
  return { status: Number(response.status), response, ...(result ? { result } : {}), headers };
}

const STATUS_NAMES: Record<number, string> = {
  200: 'ok',
  201: 'created',
  202: 'accepted',
  203: 'nonAuthoritativeInformation',
  204: 'noContent',
  205: 'resetContent',
  206: 'partialContent',
  300: 'multipleChoices',
  301: 'movedPermanently',
  302: 'found',
  303: 'seeOther',
  304: 'notModified',
  307: 'temporaryRedirect',
  308: 'permanentRedirect',
};

/** camelCase name of a success status for factories and accessors: ok, created, notModified... */
export function statusName(status: number): string {
  return STATUS_NAMES[status] ?? `status${status}`;
}

/** True for the redirections a browser follows on its own, so the code never sees them. */
export function isRedirect(status: number): boolean {
  return [301, 302, 303, 307, 308].includes(status);
}

/** Path parameters in the order they appear in the path template. */
function orderedPathParams(operation: Operation): Parameter[] {
  const order = [...operation.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
  return parametersIn(operation, 'path').sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
}

export function apiGroups(model: ApiModel): ApiGroup[] {
  return operationsByTag(model).map(({ tag, operations }) => {
    const description = model.tags.find((candidate) => candidate.name === tag)?.description;
    return { name: pascalCase(tag), tag, ...(description ? { description } : {}), operations: operations.map(viewOf) };
  });
}

/** Stable, readable JSON for embedding sample payloads in generated tests. */
export function compactJson(value: unknown): string {
  return JSON.stringify(value);
}

/** Path with every `{param}` replaced through `replace`, e.g. to build language-specific templates. */
export function mapPath(path: string, replace: (name: string) => string): string {
  return path.replace(/\{([^}]+)\}/g, (_match, name: string) => replace(name));
}

/** Name of the constant of an event in generated catalogs: order.placed -> ORDER_PLACED. */
export function eventConstant(event: ApiEvent): string {
  return upperSnakeCase(event.name);
}

/** Payload generated tests publish and dispatch for an event: its example, or the sample of its schema. */
export function eventSample(model: ApiModel, event: ApiEvent): unknown {
  return event.example !== undefined ? structuredClone(event.example) : sampleOf(model, event.payload.type, 'full');
}
