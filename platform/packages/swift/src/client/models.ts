import { isTriState, type ApiModel, type EnumSchema, type GenerateContext, type NamedSchema, type ObjectSchema, type Property, type UnionSchema } from '@api-first/core/sdk';
import { GENERATED_NOTICE, bare, docs, enumCase, swiftBaseType, swiftIdentifier, swiftString, swiftType, swiftTypeName } from '../common/swift.js';

/**
 * Models of the Swift client: a struct per object schema, an enum per enumeration and an indirect
 * enum per discriminated union. Coding is written out (no synthesized Codable) so the four cases
 * of the contract travel exactly: required, optional (omitted when nil), required and nullable
 * (null written) and optional and nullable (Nullable: absent, null or a value).
 */

interface PropertyView {
  property: Property;
  identifier: string;
  key: string;
  /** Type of the stored property. */
  type: string;
  /** Default value in the initializer, when it has one. */
  initial?: string;
  form: 'required' | 'optional' | 'required-nullable' | 'tri-state';
}

function viewProperties(schema: ObjectSchema): PropertyView[] {
  return schema.properties
    .filter((property) => property.name !== schema.discriminator?.propertyName)
    .map((property) => {
      const identifier = swiftIdentifier(property.name);
      const key = bare(identifier);
      if (isTriState(property)) return { property, identifier, key, type: `Nullable<${swiftBaseType(property.type)}>`, initial: '.absent', form: 'tri-state' };
      if (property.required && property.type.nullable) return { property, identifier, key, type: swiftType(property.type), form: 'required-nullable' };
      if (property.required) return { property, identifier, key, type: swiftBaseType(property.type), form: 'required' };
      return { property, identifier, key, type: `${swiftBaseType(property.type)}?`, initial: 'nil', form: 'optional' };
    });
}

function propertyDocs(property: Property, indentation: string): string[] {
  const constraints = Object.entries(property.type.constraints).map(([name, value]) => `${name}: ${String(value)}`);
  const format = 'format' in property.type.type && property.type.type.format ? [`format: ${property.type.type.format}`] : [];
  const extra = [...format, ...constraints];
  return docs([property.type.description, extra.length > 0 ? `(${extra.join(', ')})` : undefined], indentation);
}

function deprecated(flag: boolean | undefined, indentation: string): string[] {
  return flag ? [`${indentation}@available(*, deprecated)`] : [];
}

function objectStruct(schema: ObjectSchema): string[] {
  const name = swiftTypeName(schema.name);
  const views = viewProperties(schema);
  const discriminator = schema.discriminator;
  const keys = [...views.map((view) => ({ case: view.identifier, raw: view.property.name })), ...(discriminator ? [{ case: swiftIdentifier(discriminator.propertyName), raw: discriminator.propertyName }] : [])];
  const out = [
    ...docs([schema.description ?? `${schema.name}.`]),
    ...deprecated(schema.deprecated, ''),
    `public struct ${name}: Codable, Hashable, Sendable {`,
  ];
  for (const view of views) out.push(...propertyDocs(view.property, '    '), ...deprecated(view.property.type.deprecated, '    '), `    public var ${view.identifier}: ${view.type}`);
  if (discriminator) {
    out.push(`    /// Discriminator of ${discriminator.union}: always ${swiftString(discriminator.value)}.`, `    public var ${swiftIdentifier(discriminator.propertyName)}: String { ${swiftString(discriminator.value)} }`);
  }
  out.push(
    '',
    `    public init(${views.map((view) => `${view.identifier}: ${view.type}${view.initial ? ` = ${view.initial}` : ''}`).join(', ')}) {`,
    ...views.map((view) => `        self.${view.key} = ${view.identifier}`),
    '    }',
    '',
    '    private enum CodingKeys: String, CodingKey {',
    ...keys.map((key) => `        case ${key.case}${bare(key.case) === key.raw ? '' : ` = ${swiftString(key.raw)}`}`),
    '    }',
    '',
    '    public init(from decoder: any Decoder) throws {',
    ...(views.length > 0 ? ['        let container = try decoder.container(keyedBy: CodingKeys.self)'] : ['        _ = try decoder.container(keyedBy: CodingKeys.self)']),
  );
  for (const view of views) {
    const base = swiftBaseType(view.property.type);
    switch (view.form) {
      case 'required':
        out.push(`        ${view.key} = try container.decode(${base}.self, forKey: .${view.key})`);
        break;
      case 'tri-state':
        out.push(`        ${view.key} = try container.decodeNullable(${base}.self, forKey: .${view.key})`);
        break;
      default:
        // A client reads leniently: a missing nullable value is nil.
        out.push(`        ${view.key} = try container.decodeIfPresent(${base}.self, forKey: .${view.key})`);
    }
  }
  out.push('    }', '', '    public func encode(to encoder: any Encoder) throws {', '        var container = encoder.container(keyedBy: CodingKeys.self)');
  if (discriminator) out.push(`        try container.encode(${swiftString(discriminator.value)}, forKey: .${bare(swiftIdentifier(discriminator.propertyName))})`);
  for (const view of views) {
    switch (view.form) {
      case 'required':
      case 'required-nullable':
        out.push(`        try container.encode(${view.key}, forKey: .${view.key})`);
        break;
      case 'tri-state':
        out.push(`        try container.encodeNullable(${view.key}, forKey: .${view.key})`);
        break;
      case 'optional':
        out.push(`        try container.encodeIfPresent(${view.key}, forKey: .${view.key})`);
        break;
    }
  }
  out.push('    }', '}');
  return out;
}

function enumType(schema: EnumSchema): string[] {
  const name = swiftTypeName(schema.name);
  const raw = schema.valueType === 'integer' ? 'Int' : 'String';
  return [
    ...docs([schema.description ?? `${schema.name}.`]),
    `public enum ${name}: ${raw}, Codable, CaseIterable, Hashable, Sendable, ParameterValue {`,
    ...schema.values.map((value) => `    case ${enumCase(value)} = ${typeof value === 'number' ? String(value) : swiftString(value)}`),
    '}',
  ];
}

/** Name of the case of a union for one of its variants. */
export function unionCase(variant: string): string {
  return swiftIdentifier(variant);
}

function unionType(schema: UnionSchema): string[] {
  const name = swiftTypeName(schema.name);
  const property = schema.discriminator.propertyName;
  const values = Object.entries(schema.discriminator.mapping);
  return [
    ...docs([schema.description ?? `${schema.name}.`, `One of ${schema.variants.join(', ')}, selected by "${property}".`]),
    `public indirect enum ${name}: Codable, Hashable, Sendable {`,
    ...schema.variants.map((variant) => `    case ${unionCase(variant)}(${swiftTypeName(variant)})`),
    '',
    '    private enum DiscriminatorKey: String, CodingKey {',
    `        case discriminator = ${swiftString(property)}`,
    '    }',
    '',
    '    public init(from decoder: any Decoder) throws {',
    '        let container = try decoder.container(keyedBy: DiscriminatorKey.self)',
    '        let value = try container.decode(String.self, forKey: .discriminator)',
    '        switch value {',
    ...values.flatMap(([value, variant]) => [`        case ${swiftString(value)}:`, `            self = .${bare(unionCase(variant))}(try ${swiftTypeName(variant)}(from: decoder))`]),
    '        default:',
    `            throw DecodingError.dataCorruptedError(forKey: .discriminator, in: container, debugDescription: "\\(value) is not one of ${values.map(([value]) => value).join(', ')}")`,
    '        }',
    '    }',
    '',
    '    public func encode(to encoder: any Encoder) throws {',
    '        switch self {',
    ...schema.variants.flatMap((variant) => [`        case .${bare(unionCase(variant))}(let value):`, '            try value.encode(to: encoder)']),
    '        }',
    '    }',
    '}',
  ];
}

function namedType(schema: NamedSchema): string[] {
  if (schema.kind === 'object') return objectStruct(schema);
  if (schema.kind === 'enum') return enumType(schema);
  return unionType(schema);
}

/** Source of Models.swift. */
export function modelsSource(model: ApiModel): string {
  return `${GENERATED_NOTICE}\n\nimport Foundation\n\n${Object.values(model.schemas)
    .map((schema) => namedType(schema).join('\n'))
    .join('\n\n')}\n`;
}

/** Declares the public surface of the models. */
export function declareModelSymbols(context: GenerateContext): void {
  for (const schema of Object.values(context.model.schemas)) {
    context.symbol(`model:${schema.name}`, schema.kind === 'object' ? 'struct' : schema.kind === 'enum' ? `enum: ${schema.valueType === 'integer' ? 'Int' : 'String'}` : 'indirect enum');
    if (schema.kind === 'object') {
      for (const property of schema.properties) {
        if (property.name === schema.discriminator?.propertyName) context.symbol(`model:${schema.name}.${property.name}`, 'String');
        else context.symbol(`model:${schema.name}.${property.name}`, `${isTriState(property) ? 'Nullable<' : ''}${swiftBaseType(property.type)}${isTriState(property) ? '>' : ''}`);
      }
    } else if (schema.kind === 'enum') {
      for (const value of schema.values) context.symbol(`enum:${schema.name}.${value}`, enumCase(value));
    } else {
      for (const [value, variant] of Object.entries(schema.discriminator.mapping)) context.symbol(`union:${schema.name}.${value}`, `${bare(unionCase(variant))}(${swiftTypeName(variant)})`);
    }
  }
}
