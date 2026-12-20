import type { ApiModel, Constraints, TypeUse } from '../model/types.js';

/**
 * Deterministic sample values derived from the contract. Generators embed them in the tests of the
 * generated libraries, so every library is checked against the same wire-level data.
 *
 * - `full`: every property present with a value.
 * - `minimal`: only required properties; required nullable ones are null.
 * - `nulls`: every property present, nullable ones set to null.
 */
export type SampleMode = 'full' | 'minimal' | 'nulls';

const FORMAT_SAMPLES: Record<string, string> = {
  date: '2026-01-15',
  'date-time': '2026-01-15T10:30:00Z',
  uuid: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  email: 'user@example.com',
  uri: 'https://example.com/resource',
  byte: 'c2FtcGxl',
};

function clamp(value: number, constraints: Constraints, step: number): number {
  let result = value;
  if (constraints.minimum !== undefined) {
    const minimum = constraints.exclusiveMinimum ? constraints.minimum + step : constraints.minimum;
    if (result < minimum) result = minimum;
  }
  if (constraints.maximum !== undefined) {
    const maximum = constraints.exclusiveMaximum ? constraints.maximum - step : constraints.maximum;
    if (result > maximum) result = maximum;
  }
  if (constraints.multipleOf !== undefined && result % constraints.multipleOf !== 0) result = constraints.multipleOf;
  return result;
}

function sampleString(use: TypeUse, hint: string): string {
  const format = use.type.kind === 'string' ? use.type.format : undefined;
  if (format && FORMAT_SAMPLES[format]) return FORMAT_SAMPLES[format];
  let value = hint || 'sample';
  const { minLength, maxLength } = use.constraints;
  if (minLength !== undefined && value.length < minLength) value = value.padEnd(minLength, 'x');
  if (maxLength !== undefined && value.length > maxLength) value = value.slice(0, maxLength);
  return value;
}

export function sampleOf(model: ApiModel, use: TypeUse, mode: SampleMode, hint = 'sample', visiting: string[] = []): unknown {
  if (use.example !== undefined) return structuredClone(use.example);
  const type = use.type;
  switch (type.kind) {
    case 'string':
      return sampleString(use, hint);
    case 'integer':
      return clamp(1, use.constraints, 1);
    case 'number':
      return clamp(12.5, use.constraints, 0.5);
    case 'boolean':
      return true;
    case 'binary':
      return 'sample-content';
    case 'any':
      return { key: 'value' };
    case 'array': {
      const count = mode === 'minimal' ? (use.constraints.minItems ?? 0) : Math.max(1, use.constraints.minItems ?? 1);
      return Array.from({ length: count }, () => sampleOf(model, type.items, mode, hint, visiting));
    }
    case 'map':
      return mode === 'minimal' ? {} : { key: sampleOf(model, type.values, mode, hint, visiting) };
    case 'ref': {
      const schema = model.schemas[type.name];
      if (!schema) return null;
      if (schema.kind === 'enum') return schema.values[0] ?? null;
      if (schema.kind === 'union') return sampleObject(model, schema.variants[0] ?? '', mode, visiting);
      return sampleObject(model, schema.name, mode, visiting);
    }
  }
}

/** Sample instance of a named object schema. */
export function sampleObject(model: ApiModel, name: string, mode: SampleMode, visiting: string[] = []): Record<string, unknown> {
  const schema = model.schemas[name];
  if (schema?.kind !== 'object') return {};
  const recursive = visiting.includes(name);
  const stack = [...visiting, name];
  const sample: Record<string, unknown> = {};
  for (const property of schema.properties) {
    if (schema.discriminator?.propertyName === property.name) {
      sample[property.name] = schema.discriminator.value;
      continue;
    }
    // Inside a recursive structure only what is strictly required is produced, so it terminates.
    const effective: SampleMode = recursive ? 'minimal' : mode;
    if (!property.required && effective === 'minimal') continue;
    if (property.type.nullable && (effective === 'nulls' || effective === 'minimal')) {
      sample[property.name] = null;
      continue;
    }
    if (recursive && stack.filter((entry) => entry === name).length > 2) continue;
    sample[property.name] = sampleOf(model, property.type, effective, property.name, stack);
  }
  return sample;
}
