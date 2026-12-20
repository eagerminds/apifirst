import type { ApiModel, NamedSchema, TypeUse } from '@api-first/core/sdk';
import { GENERATED_NOTICE, tsKey } from './ts.js';

/**
 * Validation runtime of the generated TypeScript libraries (src/validation.ts): it checks a value
 * against the schemas of the contract, which are generated as data (src/schemas.ts). The Hono
 * server validates requests with it, and every library validates the payload of events. No
 * dependencies.
 */
export const VALIDATION_BODY = String.raw`/** One broken rule of the contract: where (property path or parameter name) and what. */
export interface Violation {
  field: string;
  message: string;
}

/** Type of a value in the contract, with its constraints. Generated in schemas.ts. */
export type TypeSpec = { nullable?: boolean } & (
  | { kind: 'string'; format?: string; minLength?: number; maxLength?: number; pattern?: string; values?: string[] }
  | { kind: 'integer' | 'number'; minimum?: number; maximum?: number; exclusiveMinimum?: boolean; exclusiveMaximum?: boolean; multipleOf?: number }
  | { kind: 'boolean' | 'binary' | 'any' }
  | { kind: 'array'; items: TypeSpec; minItems?: number; maxItems?: number; uniqueItems?: boolean }
  | { kind: 'map'; values: TypeSpec }
  | { kind: 'ref'; name: string }
);

/** Named schema of the contract. Object properties are [name, type, required]. */
export type SchemaSpec =
  | { kind: 'object'; properties: Array<[name: string, type: TypeSpec, required: boolean]> }
  | { kind: 'enum'; valueType: 'string' | 'integer'; values: Array<string | number> }
  | { kind: 'union'; property: string; mapping: Record<string, string> };

export type Schemas = Record<string, SchemaSpec>;

const FORMATS: Record<string, RegExp> = {
  date: /^\d{4}-\d{2}-\d{2}$/,
  'date-time': /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/,
  uuid: /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/,
  email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
};

const patterns = new Map<string, RegExp>();

/** Path of a property (a.b) or an item (a[0]) inside a value. */
export function child(path: string, key: string | number): string {
  if (typeof key === 'number') return path + '[' + key + ']';
  return path === '' ? key : path + '.' + key;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Blob);
}

/** Checks a value against a type of the contract, appending what is wrong to errors. */
export function check(schemas: Schemas, spec: TypeSpec, value: unknown, path: string, errors: Violation[]): void {
  const fail = (message: string): void => {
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
      const length = [...value].length;
      if (spec.minLength !== undefined && length < spec.minLength) fail('must have at least ' + spec.minLength + ' character(s)');
      if (spec.maxLength !== undefined && length > spec.maxLength) fail('must have at most ' + spec.maxLength + ' character(s)');
      if (spec.pattern !== undefined) {
        let regex = patterns.get(spec.pattern);
        if (regex === undefined) patterns.set(spec.pattern, (regex = new RegExp(spec.pattern, 'u')));
        if (!regex.test(value)) fail('does not match the expected format');
      }
      const format = spec.format !== undefined ? FORMATS[spec.format] : undefined;
      if (format !== undefined && (!format.test(value) || (spec.format!.startsWith('date') && Number.isNaN(Date.parse(value))))) fail('must be a valid ' + spec.format);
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
      if (!(value instanceof Blob)) fail('must be a file');
      return;
    case 'any':
      return;
    case 'array': {
      if (!Array.isArray(value)) return fail('must be an array');
      if (spec.minItems !== undefined && value.length < spec.minItems) fail('must have at least ' + spec.minItems + ' item(s)');
      if (spec.maxItems !== undefined && value.length > spec.maxItems) fail('must have at most ' + spec.maxItems + ' item(s)');
      if (spec.uniqueItems && new Set(value.map((item) => JSON.stringify(item))).size !== value.length) fail('must not contain duplicate items');
      value.forEach((item, index) => check(schemas, spec.items, item, child(path, index), errors));
      return;
    }
    case 'map': {
      if (!isRecord(value)) return fail('must be an object');
      for (const [key, item] of Object.entries(value)) check(schemas, spec.values, item, child(path, key), errors);
      return;
    }
    case 'ref':
      return checkNamed(schemas, spec.name, value, path, errors);
  }
}

function checkNamed(schemas: Schemas, name: string, value: unknown, path: string, errors: Violation[]): void {
  const schema = schemas[name]!;
  const fail = (message: string, field = path): void => {
    errors.push({ field: field === '' ? 'body' : field, message: message });
  };
  if (schema.kind === 'enum') {
    if (!schema.values.includes(value as string | number)) fail('must be one of ' + schema.values.join(', '));
    return;
  }
  if (!isRecord(value)) return fail('must be an object');
  if (schema.kind === 'union') {
    const tag = value[schema.property];
    if (tag === undefined) return fail('is required', child(path, schema.property));
    const variant = typeof tag === 'string' ? schema.mapping[tag] : undefined;
    if (variant === undefined) return fail('must be one of ' + Object.keys(schema.mapping).join(', '), child(path, schema.property));
    return checkNamed(schemas, variant, value, path, errors);
  }
  for (const [property, type, required] of schema.properties) {
    const item = value[property];
    if (item === undefined) {
      if (required) fail('is required', child(path, property));
    } else {
      check(schemas, type, item, child(path, property), errors);
    }
  }
}

/** Violations of a value against a named schema of the contract; empty when it is valid. */
export function validateSchema(schemas: Schemas, name: string, value: unknown): Violation[] {
  const errors: Violation[] = [];
  checkNamed(schemas, name, value, '', errors);
  return errors;
}
`;

/** Source of a validation.ts file. */
export const VALIDATION_SOURCE = `${GENERATED_NOTICE}\n\n${VALIDATION_BODY}`;

/** Data description of a type use, interpreted by the runtime to validate values. */
export function typeSpec(use: TypeUse): Record<string, unknown> {
  const { type, constraints } = use;
  const spec: Record<string, unknown> = { kind: type.kind };
  switch (type.kind) {
    case 'ref':
      spec.name = type.name;
      break;
    case 'string':
      if (type.format) spec.format = type.format;
      for (const key of ['minLength', 'maxLength', 'pattern'] as const) if (constraints[key] !== undefined) spec[key] = constraints[key];
      break;
    case 'integer':
    case 'number':
      for (const key of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'] as const) if (constraints[key] !== undefined) spec[key] = constraints[key];
      break;
    case 'array':
      spec.items = typeSpec(type.items);
      for (const key of ['minItems', 'maxItems', 'uniqueItems'] as const) if (constraints[key] !== undefined) spec[key] = constraints[key];
      break;
    case 'map':
      spec.values = typeSpec(type.values);
      break;
    default:
      break;
  }
  if (use.nullable) spec.nullable = true;
  return spec;
}

function schemaSpec(schema: NamedSchema): unknown {
  switch (schema.kind) {
    case 'object':
      return {
        kind: 'object',
        properties: schema.properties.map((property) => [
          property.name,
          schema.discriminator?.propertyName === property.name ? { kind: 'string', values: [schema.discriminator.value] } : typeSpec(property.type),
          property.required,
        ]),
      };
    case 'enum':
      return { kind: 'enum', valueType: schema.valueType, values: schema.values };
    case 'union':
      return { kind: 'union', property: schema.discriminator.propertyName, mapping: schema.discriminator.mapping };
  }
}

/** One `Name: {...},` line per schema of `names`: the entries of the SCHEMAS object literal (TypeScript or JavaScript). */
export function schemaEntries(model: ApiModel, names: string[]): string[] {
  return names.map((name) => `  ${tsKey(name)}: ${JSON.stringify(schemaSpec(model.schemas[name]!))},`);
}

/**
 * The named schemas `names` with their constraints, as data the validation runtime interprets, and a
 * typed validate() over them. Without imports, for libraries generated as a single module.
 */
export function schemasBody(model: ApiModel, names: string[]): string {
  const entries = schemaEntries(model, names);
  return `/** Schemas of the contract with their constraints, as data the validation runtime interprets. */
export const SCHEMAS: Schemas = {
${entries.join('\n')}
};

/** Name of a schema of the contract. */
export type SchemaName = ${names.map((name) => JSON.stringify(name)).join(' | ') || 'never'};

/** Violations of a value against a schema of the contract; an empty list means it is valid. */
export function validate(schema: SchemaName, value: unknown): Violation[] {
  return validateSchema(SCHEMAS, schema, value);
}`;
}

/** Source of a schemas.ts file next to validation.ts. */
export function schemasSource(model: ApiModel, names: string[]): string {
  return `${GENERATED_NOTICE}

import { validateSchema, type Schemas, type Violation } from './validation.js';

${schemasBody(model, names)}
`;
}
