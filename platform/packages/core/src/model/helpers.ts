import type { ApiEvent, ApiModel, Content, NamedSchema, ObjectSchema, Operation, Parameter, Response, Type, TypeUse } from './types.js';

/** Success responses of an operation, 2xx and 3xx (redirections and 304), lowest status first. */
export function successResponses(operation: Operation): Response[] {
  return operation.responses.filter((response) => /^[23]\d\d$/.test(response.status));
}

/** The success response with the lowest status: the one of an operation with a single one. */
export function successResponse(operation: Operation): Response | undefined {
  return successResponses(operation)[0];
}

export function errorResponses(operation: Operation): Response[] {
  return operation.responses.filter((response) => !/^[23]\d\d$/.test(response.status));
}

/** Body generated code works with when several media types are offered: JSON wins. */
export function primaryContent(contents: Content[]): Content | undefined {
  return contents.find((content) => content.kind === 'json') ?? contents[0];
}

export function parametersIn(operation: Operation, location: Parameter['in']): Parameter[] {
  return operation.parameters.filter((parameter) => parameter.in === location);
}

export function isSecured(operation: Operation): boolean {
  return operation.security.length > 0;
}

export function objectSchema(model: ApiModel, type: Type): ObjectSchema | undefined {
  if (type.kind !== 'ref') return undefined;
  const schema = model.schemas[type.name];
  return schema?.kind === 'object' ? schema : undefined;
}

/** Names of the named schemas referenced directly by a type (through arrays and maps). */
export function referencedNames(type: Type): string[] {
  switch (type.kind) {
    case 'ref':
      return [type.name];
    case 'array':
      return referencedNames(type.items.type);
    case 'map':
      return referencedNames(type.values.type);
    default:
      return [];
  }
}

function childTypes(schema: NamedSchema): TypeUse[] {
  return schema.kind === 'object' ? schema.properties.map((property) => property.type) : [];
}

/** Named schemas reachable from the given types, following properties and union variants. */
export function reachableSchemas(model: ApiModel, roots: Type[]): Set<string> {
  const seen = new Set<string>();
  const visit = (name: string): void => {
    if (seen.has(name)) return;
    const schema = model.schemas[name];
    if (!schema) return;
    seen.add(name);
    if (schema.kind === 'union') schema.variants.forEach(visit);
    for (const child of childTypes(schema)) referencedNames(child.type).forEach(visit);
  };
  for (const root of roots) referencedNames(root).forEach(visit);
  return seen;
}

export interface SchemaUsage {
  /** Sent by clients: parameters and request bodies. */
  request: boolean;
  /** Returned by the server: response bodies and headers. */
  response: boolean;
  /** Emitted by the API as the payload of an event (it travels like a response). */
  event: boolean;
}

/** Direction(s) in which every named schema travels. */
export function schemaUsage(model: ApiModel): Map<string, SchemaUsage> {
  const requestRoots: Type[] = [];
  const responseRoots: Type[] = [];
  for (const operation of model.operations) {
    for (const parameter of operation.parameters) requestRoots.push(parameter.type.type);
    for (const content of operation.requestBody?.contents ?? []) requestRoots.push(content.type.type);
    for (const response of operation.responses) {
      for (const content of response.contents) responseRoots.push(content.type.type);
      for (const header of response.headers) responseRoots.push(header.type.type);
    }
  }
  const request = reachableSchemas(model, requestRoots);
  const response = reachableSchemas(model, responseRoots);
  const event = eventSchemas(model);
  const usage = new Map<string, SchemaUsage>();
  for (const name of Object.keys(model.schemas)) {
    usage.set(name, { request: request.has(name), response: response.has(name), event: event.has(name) });
  }
  return usage;
}

/** Named schemas reachable from the payloads of the events. */
export function eventSchemas(model: ApiModel): Set<string> {
  return reachableSchemas(model, model.events.map((event) => event.payload.type.type));
}

/** Name of the named schema (object or union) that is the payload of an event. */
export function payloadSchema(event: ApiEvent): string {
  return event.payload.type.type.kind === 'ref' ? event.payload.type.type.name : '';
}

/** Operations grouped by tag, keeping contract order inside each group and across groups. */
export function operationsByTag(model: ApiModel): Array<{ tag: string; operations: Operation[] }> {
  const groups = new Map<string, Operation[]>();
  for (const operation of model.operations) {
    const group = groups.get(operation.tag);
    if (group) group.push(operation);
    else groups.set(operation.tag, [operation]);
  }
  return [...groups.entries()].map(([tag, operations]) => ({ tag, operations }));
}

/**
 * A property that can be absent, null or hold a value. Generated DTOs track its presence so
 * "not sent" and "explicitly null" are never confused (the PATCH case).
 */
export function isTriState(property: { required: boolean; type: TypeUse }): boolean {
  return !property.required && property.type.nullable;
}
