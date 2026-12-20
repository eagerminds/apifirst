import {
  isTriState,
  type ApiModel,
  type EnumSchema,
  type GenerateContext,
  type ObjectSchema,
  type Property,
  type TypeUse,
  type UnionSchema,
} from '@api-first/core/sdk';
import { JavaFile, capitalize, javaClass, javaEnumConstant, javaField, javaSignatureType, javaString, javaType, javadoc, javadocText, type JavaTypeOptions } from './java.js';

export interface ModelOptions extends JavaTypeOptions {
  /** Root package of Bean Validation (`javax.validation` or `jakarta.validation`); omit for no validation. */
  validation?: string;
  /** Reject an explicit null for properties that are optional but not nullable (request side). */
  strictNulls: boolean;
  /** Declare unions as sealed interfaces (Java 17+). */
  sealed: boolean;
}

const JACKSON = 'com.fasterxml.jackson.annotation';

function integerLiteral(value: number): string {
  return Math.abs(value) > 2147483647 ? `${value}L` : String(value);
}

/** Bean Validation annotations for one type use (without @NotNull, which depends on the property). */
export function constraintAnnotations(file: JavaFile, use: TypeUse, model: ApiModel, validation: string): string[] {
  const annotation = (name: string) => `@${file.use(`${validation}.constraints.${name}`)}`;
  const { constraints, type } = use;
  const annotations: string[] = [];
  const size = (min: number | undefined, max: number | undefined) => {
    const parts = [min !== undefined ? `min = ${min}` : '', max !== undefined ? `max = ${max}` : ''].filter(Boolean);
    if (parts.length > 0) annotations.push(`${annotation('Size')}(${parts.join(', ')})`);
  };
  switch (type.kind) {
    case 'string':
      size(constraints.minLength, constraints.maxLength);
      if (constraints.pattern !== undefined) annotations.push(`${annotation('Pattern')}(regexp = ${javaString(constraints.pattern)})`);
      if (type.format === 'email') annotations.push(annotation('Email'));
      break;
    case 'integer':
      if (constraints.minimum !== undefined) annotations.push(`${annotation('Min')}(${integerLiteral(Math.ceil(constraints.minimum) + (constraints.exclusiveMinimum && Number.isInteger(constraints.minimum) ? 1 : 0))})`);
      if (constraints.maximum !== undefined) annotations.push(`${annotation('Max')}(${integerLiteral(Math.floor(constraints.maximum) - (constraints.exclusiveMaximum && Number.isInteger(constraints.maximum) ? 1 : 0))})`);
      break;
    case 'number':
      if (constraints.minimum !== undefined) annotations.push(`${annotation('DecimalMin')}(value = "${constraints.minimum}"${constraints.exclusiveMinimum ? ', inclusive = false' : ''})`);
      if (constraints.maximum !== undefined) annotations.push(`${annotation('DecimalMax')}(value = "${constraints.maximum}"${constraints.exclusiveMaximum ? ', inclusive = false' : ''})`);
      break;
    case 'array':
      size(constraints.minItems, constraints.maxItems);
      break;
    case 'ref':
      if (model.schemas[type.name]?.kind !== 'enum') annotations.push(`@${file.use(`${validation}.Valid`)}`);
      break;
    default:
      break;
  }
  return annotations;
}

interface PropertyView {
  property: Property;
  json: string;
  field: string;
  accessor: string;
  type: string;
  triState: boolean;
  annotations: string[];
  initializer: string;
}

function typeOptions(options: ModelOptions, model: ApiModel): JavaTypeOptions {
  const { validation } = options;
  return {
    modelPackage: options.modelPackage,
    binaryType: options.binaryType,
    ...(validation
      ? {
          elementAnnotations: (file: JavaFile, use: TypeUse) => {
            const annotations = constraintAnnotations(file, use, model, validation);
            return annotations.length > 0 ? `${annotations.join(' ')} ` : '';
          },
        }
      : {}),
  };
}

function viewProperties(file: JavaFile, schema: ObjectSchema, model: ApiModel, options: ModelOptions): PropertyView[] {
  return schema.properties.map((property) => {
    const field = javaField(property.name);
    const type = javaType(file, property.type, typeOptions(options, model));
    const annotations: string[] = [];
    if (options.validation) {
      if (property.required && !property.type.nullable) annotations.push(`@${file.use(`${options.validation}.constraints.NotNull`)}`);
      annotations.push(...constraintAnnotations(file, property.type, model, options.validation));
    }
    let initializer = '';
    if (schema.discriminator?.propertyName === property.name) {
      const target = property.type.type;
      initializer = target.kind === 'ref' ? ` = ${type}.fromValue(${javaString(schema.discriminator.value)})` : ` = ${javaString(schema.discriminator.value)}`;
    }
    return { property, json: property.name, field, accessor: capitalize(field), type, triState: isTriState(property), annotations, initializer };
  });
}

function objectClass(schema: ObjectSchema, model: ApiModel, options: ModelOptions): { file: JavaFile; content: string } {
  const name = javaClass(schema.name);
  const file = new JavaFile(options.modelPackage, name);
  const jsonProperty = file.use(`${JACKSON}.JsonProperty`);
  const jsonInclude = file.use(`${JACKSON}.JsonInclude`);
  const objects = file.use('java.util.Objects');
  const views = viewProperties(file, schema, model, options);
  const triStates = views.filter((view) => view.triState);
  const unions = Object.values(model.schemas).filter((candidate): candidate is UnionSchema => candidate.kind === 'union' && candidate.variants.includes(schema.name));
  const hasArrays = views.some((view) => view.type === 'byte[]');

  const out: string[] = [];
  out.push(...javadoc(schema.description ?? `${schema.name}.`));
  if (schema.deprecated) out.push('@Deprecated');
  out.push(`@${jsonInclude}(${jsonInclude}.Include.NON_NULL)`);
  const implemented = unions.map((union) => javaClass(union.name));
  out.push(`public ${options.sealed && unions.length > 0 ? 'final ' : ''}class ${name}${implemented.length > 0 ? ` implements ${implemented.join(', ')}` : ''} {`, '');

  for (const view of views) {
    for (const annotation of view.annotations) out.push(`    ${annotation}`);
    out.push(`    private ${view.type} ${view.field}${view.initializer};`);
    if (view.triState) out.push(`    private boolean ${view.field}Present;`);
    out.push('');
  }

  for (const view of views) {
    const { field, accessor, type, json, property } = view;
    const description = property.type.description;
    if (view.triState) {
      const jsonIgnore = file.use(`${JACKSON}.JsonIgnore`);
      out.push(
        '    /**',
        ...(description ? javadocText(description).split('\n').map((line) => `     * ${line}`.trimEnd()) : []),
        `     * Null both when absent and when explicitly null; {@link #has${accessor}()} tells them apart.`,
        '     */',
        `    @${jsonIgnore}`,
        `    public ${type} get${accessor}() {`,
        `        return ${field};`,
        '    }',
        '',
        `    /** Sets ${json}; passing null sends an explicit null. */`,
        `    @${jsonProperty}(${javaString(json)})`,
        `    public void set${accessor}(${type} ${field}) {`,
        `        this.${field} = ${field};`,
        `        this.${field}Present = true;`,
        '    }',
        '',
        `    public ${name} ${field}(${type} ${field}) {`,
        `        set${accessor}(${field});`,
        '        return this;',
        '    }',
        '',
        `    /** True when ${json} is present, whether it holds a value or an explicit null. */`,
        `    public boolean has${accessor}() {`,
        `        return ${field}Present;`,
        '    }',
        '',
        `    /** Makes ${json} absent again. */`,
        `    public ${name} unset${accessor}() {`,
        `        this.${field} = null;`,
        `        this.${field}Present = false;`,
        '        return this;',
        '    }',
        '',
      );
      continue;
    }
    out.push(...javadoc(description, '    '));
    if (property.type.deprecated) out.push('    @Deprecated');
    out.push(`    @${jsonProperty}(${javaString(json)})`);
    // A required nullable property is always written, as null when it has no value.
    if (property.required && property.type.nullable) out.push(`    @${jsonInclude}(${jsonInclude}.Include.ALWAYS)`);
    out.push(`    public ${type} get${accessor}() {`, `        return ${field};`, '    }', '');
    if (options.strictNulls && !property.required && !property.type.nullable) {
      const jsonSetter = file.use(`${JACKSON}.JsonSetter`);
      const nulls = file.use(`${JACKSON}.Nulls`);
      out.push(`    @${jsonSetter}(value = ${javaString(json)}, nulls = ${nulls}.FAIL)`);
    } else {
      out.push(`    @${jsonProperty}(${javaString(json)})`);
    }
    out.push(
      `    public void set${accessor}(${type} ${field}) {`,
      `        this.${field} = ${field};`,
      '    }',
      '',
      `    public ${name} ${field}(${type} ${field}) {`,
      `        this.${field} = ${field};`,
      '        return this;',
      '    }',
      '',
    );
  }

  if (triStates.length > 0) {
    const anyGetter = file.use(`${JACKSON}.JsonAnyGetter`);
    const map = file.use('java.util.Map');
    const linkedMap = file.use('java.util.LinkedHashMap');
    out.push(
      '    /** Serialization view of the properties that may be absent or null: only the present ones are written. */',
      `    @${anyGetter}`,
      `    @${jsonInclude}(value = ${jsonInclude}.Include.ALWAYS, content = ${jsonInclude}.Include.ALWAYS)`,
      `    public ${map}<String, Object> presentNullableProperties() {`,
      `        ${map}<String, Object> present = new ${linkedMap}<>();`,
      ...triStates.map((view) => `        if (${view.field}Present) {\n            present.put(${javaString(view.json)}, ${view.field});\n        }`),
      '        return present;',
      '    }',
      '',
    );
  }

  const fields = views.flatMap((view) => (view.triState ? [view.field, `${view.field}Present`] : [view.field]));
  const equal = (field: string, view: PropertyView | undefined) =>
    view === undefined ? `${field} == that.${field}` : hasArrays ? `${objects}.deepEquals(${field}, that.${field})` : `${objects}.equals(${field}, that.${field})`;
  const comparisons = views.flatMap((view) => (view.triState ? [equal(view.field, view), equal(`${view.field}Present`, undefined)] : [equal(view.field, view)]));
  out.push(
    '    @Override',
    '    public boolean equals(Object other) {',
    '        if (this == other) {',
    '            return true;',
    '        }',
    '        if (other == null || getClass() != other.getClass()) {',
    '            return false;',
    '        }',
    ...(views.length > 0 ? [`        ${name} that = (${name}) other;`, `        return ${comparisons.join('\n                && ')};`] : ['        return true;']),
    '    }',
    '',
    '    @Override',
    '    public int hashCode() {',
    hasArrays ? `        return ${file.use('java.util.Arrays')}.deepHashCode(new Object[] {${fields.join(', ')}});` : `        return ${objects}.hash(${fields.join(', ')});`,
    '    }',
    '',
    '    @Override',
    '    public String toString() {',
    views.length > 0
      ? `        return "${name}{" + ${views.map((view, index) => `"${index > 0 ? ', ' : ''}${view.field}=" + ${view.field}`).join(' + ')} + "}";`
      : `        return "${name}{}";`,
    '    }',
    '}',
  );
  return { file, content: file.render(out.join('\n')) };
}

function enumClass(schema: EnumSchema, options: ModelOptions): { file: JavaFile; content: string } {
  const name = javaClass(schema.name);
  const file = new JavaFile(options.modelPackage, name);
  const jsonValue = file.use(`${JACKSON}.JsonValue`);
  const jsonCreator = file.use(`${JACKSON}.JsonCreator`);
  const valueType = schema.valueType === 'integer' ? 'Integer' : 'String';
  const literal = (value: string | number) => (typeof value === 'number' ? String(value) : javaString(value));
  const out = [
    ...javadoc(schema.description ?? `${schema.name}.`),
    `public enum ${name} {`,
    '',
    schema.values.map((value) => `    ${javaEnumConstant(value)}(${literal(value)})`).join(',\n') + ';',
    '',
    `    private final ${valueType} value;`,
    '',
    `    ${name}(${valueType} value) {`,
    '        this.value = value;',
    '    }',
    '',
    '    /** Value used on the wire. */',
    `    @${jsonValue}`,
    `    public ${valueType} getValue() {`,
    '        return value;',
    '    }',
    '',
    `    @${jsonCreator}`,
    `    public static ${name} fromValue(${valueType} value) {`,
    `        for (${name} candidate : values()) {`,
    '            if (candidate.value.equals(value)) {',
    '                return candidate;',
    '            }',
    '        }',
    `        throw new IllegalArgumentException("Unknown ${name} value: " + value);`,
    '    }',
    '',
    '    @Override',
    '    public String toString() {',
    '        return String.valueOf(value);',
    '    }',
    '}',
  ];
  return { file, content: file.render(out.join('\n')) };
}

function unionInterface(schema: UnionSchema, model: ApiModel, options: ModelOptions): { file: JavaFile; content: string } {
  const name = javaClass(schema.name);
  const file = new JavaFile(options.modelPackage, name);
  const typeInfo = file.use(`${JACKSON}.JsonTypeInfo`);
  const subTypes = file.use(`${JACKSON}.JsonSubTypes`);
  const property = schema.discriminator.propertyName;

  // The discriminator accessor is declared when every variant types it the same way.
  const accessorTypes = new Set(
    schema.variants.map((variant) => {
      const object = model.schemas[variant];
      const found = object?.kind === 'object' ? object.properties.find((candidate) => candidate.name === property) : undefined;
      return found ? javaType(file, found.type, options) : '';
    }),
  );
  const accessorType = accessorTypes.size === 1 ? [...accessorTypes][0] : '';

  const out = [
    ...javadoc(`${schema.description ?? `${schema.name}.`}\nOne of: ${schema.variants.join(', ')}, selected by "${property}".`),
    `@${typeInfo}(use = ${typeInfo}.Id.NAME, include = ${typeInfo}.As.EXISTING_PROPERTY, property = ${javaString(property)}, visible = true)`,
    `@${subTypes}({`,
    Object.entries(schema.discriminator.mapping)
      .map(([value, variant]) => `    @${subTypes}.Type(value = ${javaClass(variant)}.class, name = ${javaString(value)})`)
      .join(',\n'),
    '})',
    `public ${options.sealed ? 'sealed ' : ''}interface ${name}${options.sealed ? ` permits ${schema.variants.map(javaClass).join(', ')}` : ''} {`,
    ...(accessorType ? ['', `    /** Discriminator: tells which variant this is. */`, `    ${accessorType} get${capitalize(javaField(property))}();`] : []),
    '}',
  ];
  return { file, content: file.render(out.join('\n')) };
}

/** Writes every named schema as a Java type and declares the public surface of the model. */
export function writeModels(context: GenerateContext, options: ModelOptions): void {
  const { model } = context;
  for (const schema of Object.values(model.schemas)) {
    const rendered =
      schema.kind === 'object' ? objectClass(schema, model, options) : schema.kind === 'enum' ? enumClass(schema, options) : unionInterface(schema, model, options);
    context.write(rendered.file.path, rendered.content);

    context.symbol(`model:${schema.name}`, schema.kind === 'object' ? 'class' : schema.kind === 'enum' ? 'enum' : 'interface');
    if (schema.kind === 'object') {
      for (const property of schema.properties) context.symbol(`model:${schema.name}.${property.name}`, javaSignatureType(property.type, simpleName(options.binaryType)));
    } else if (schema.kind === 'enum') {
      for (const value of schema.values) context.symbol(`enum:${schema.name}.${value}`, javaEnumConstant(value));
    } else {
      for (const [value, variant] of Object.entries(schema.discriminator.mapping)) context.symbol(`union:${schema.name}.${value}`, javaClass(variant));
    }
  }
}

export function simpleName(qualifiedName: string): string {
  return qualifiedName.slice(qualifiedName.lastIndexOf('.') + 1);
}

/** Object schemas whose instances are plain JSON (no binary parts), i.e. usable in JSON tests. */
export function jsonSchemas(model: ApiModel): ObjectSchema[] {
  return Object.values(model.schemas).filter(
    (schema): schema is ObjectSchema => schema.kind === 'object' && !schema.properties.some((property) => property.type.type.kind === 'binary'),
  );
}
