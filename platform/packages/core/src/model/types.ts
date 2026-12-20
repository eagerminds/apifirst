/**
 * Normalized API model.
 *
 * It is the single representation consumed by the standards rules, the compatibility analysis and
 * every generator, so all of them see exactly the same API. OpenAPI 3.0 and 3.1 syntax differences
 * (nullable, exclusive bounds...) are resolved here, `allOf` is merged and named primitive schemas
 * are inlined.
 *
 * Invariant relied upon by generators: objects, enums and unions only exist as named schemas; every
 * other place holds a reference to them, a primitive, an array or a map.
 */

export interface ApiModel {
  openapi: string;
  info: { title: string; version: string; description?: string };
  servers: Array<{ url: string; description?: string }>;
  tags: Array<{ name: string; description?: string }>;
  operations: Operation[];
  /** Events the API emits (OpenAPI 3.1 `webhooks`), in contract order. */
  events: ApiEvent[];
  /** Named schemas in contract order of first definition (component order, i.e. alphabetical). */
  schemas: Record<string, NamedSchema>;
  securitySchemes: Record<string, SecurityScheme>;
}

export type HttpMethod = 'get' | 'put' | 'post' | 'delete' | 'patch' | 'head' | 'options' | 'trace';

export interface Operation {
  id: string;
  method: HttpMethod;
  path: string;
  /** First tag of the operation; generated API classes are grouped by it. */
  tag: string;
  tags: string[];
  summary?: string;
  description?: string;
  deprecated: boolean;
  parameters: Parameter[];
  requestBody?: RequestBody;
  /** Sorted by status code, `default` last. */
  responses: Response[];
  /** Effective security: alternatives (OR) of scheme -> scopes (AND). Empty array means public. */
  security: SecurityRequirement[];
  /** JSON pointer of the operation in the bundled document. */
  pointer: string;
}

export type SecurityRequirement = Record<string, string[]>;

/**
 * A message the API emits to whoever subscribes to it: an entry of `webhooks`. Generated code is
 * independent of the transport (HTTP, a queue, an event bus): it knows the name and the payload.
 */
export interface ApiEvent {
  /** Key of the webhook, e.g. `order.placed`; it identifies the event on the wire. */
  name: string;
  /** operationId of its `post` operation; generated method names derive from it. */
  id: string;
  summary?: string;
  description?: string;
  deprecated: boolean;
  /** JSON payload, always a reference to a named object or union schema. */
  payload: Content;
  /** Example of the payload (media type `example` or first of `examples`), when the contract gives one. */
  example?: unknown;
  /** JSON pointer of the operation in the bundled document. */
  pointer: string;
}

export interface Parameter {
  name: string;
  in: 'path' | 'query' | 'header';
  required: boolean;
  deprecated: boolean;
  description?: string;
  type: TypeUse;
  /** Serialization: only `explode` is modelled (form style for query, simple for path/header). */
  explode: boolean;
}

export type BodyKind = 'json' | 'multipart' | 'form' | 'binary' | 'text';

export interface Content {
  mediaType: string;
  kind: BodyKind;
  type: TypeUse;
}

export interface RequestBody {
  required: boolean;
  description?: string;
  contents: Content[];
}

export interface Response {
  /** `200`, `404`, `default`... */
  status: string;
  description?: string;
  headers: Header[];
  contents: Content[];
}

export interface Header {
  name: string;
  required: boolean;
  description?: string;
  type: TypeUse;
}

/** A type as used in a specific place, together with the annotations of that place. */
export interface TypeUse {
  type: Type;
  nullable: boolean;
  constraints: Constraints;
  description?: string;
  deprecated?: boolean;
  default?: unknown;
  example?: unknown;
}

export type Type =
  | { kind: 'ref'; name: string }
  | { kind: 'string'; format?: string }
  | { kind: 'integer'; format?: string }
  | { kind: 'number'; format?: string }
  | { kind: 'boolean' }
  | { kind: 'binary' }
  | { kind: 'array'; items: TypeUse }
  | { kind: 'map'; values: TypeUse }
  | { kind: 'any' };

export interface Constraints {
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: boolean;
  exclusiveMaximum?: boolean;
  multipleOf?: number;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
}

export type NamedSchema = ObjectSchema | EnumSchema | UnionSchema;

/**
 * Where the name of a schema comes from: its key in components.schemas, the `title` of an inline
 * schema, or composed by the platform from where an inline schema is used (CreateOrderRequest,
 * OrderLinesInner...).
 */
export type SchemaOrigin = 'components' | 'title' | 'generated';

interface SchemaLocation {
  /** JSON pointer, in the bundled document, of the schema: its components entry or the inline schema. */
  pointer: string;
  origin: SchemaOrigin;
}

export interface ObjectSchema extends SchemaLocation {
  kind: 'object';
  name: string;
  description?: string;
  deprecated?: boolean;
  properties: Property[];
  /** Set when the schema is a variant of a discriminated union. */
  discriminator?: { propertyName: string; value: string; union: string };
}

export interface Property {
  name: string;
  required: boolean;
  type: TypeUse;
  readOnly?: boolean;
  writeOnly?: boolean;
}

export interface EnumSchema extends SchemaLocation {
  kind: 'enum';
  name: string;
  description?: string;
  valueType: 'string' | 'integer';
  values: Array<string | number>;
}

export interface UnionSchema extends SchemaLocation {
  kind: 'union';
  name: string;
  description?: string;
  /** Names of the object schemas that are the variants, in contract order. */
  variants: string[];
  /**
   * Discriminator value -> variant. Declared in the contract (discriminator.propertyName) or, when
   * absent, the required property every variant fixes to a distinct constant (const or a one-value
   * enum). Values come from the mapping, then from that constant, then from the schema name.
   */
  discriminator: { propertyName: string; mapping: Record<string, string> };
}

export type SecurityScheme =
  | { name: string; type: 'http'; scheme: string; bearerFormat?: string; description?: string }
  | { name: string; type: 'apiKey'; in: 'header' | 'query' | 'cookie'; parameterName: string; description?: string }
  | { name: string; type: 'oauth2'; scopes: string[]; description?: string }
  | { name: string; type: 'openIdConnect'; description?: string };

/** A problem found while reading the contract or applying a standards rule. */
export interface Finding {
  rule: string;
  severity: 'error' | 'warning';
  message: string;
  /** JSON pointer in the bundled document. */
  pointer: string;
}
