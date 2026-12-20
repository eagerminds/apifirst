import {
  isTriState,
  type ApiModel,
  type EnumSchema,
  type GenerateContext,
  type ObjectSchema,
  type OperationView,
  type Property,
  type TypeUse,
  type UnionSchema,
} from '@api-first/core/sdk';
import {
  PhpFile,
  capitalize,
  directoryOf,
  docblock,
  isEnumRef,
  nullable,
  phpClass,
  phpConstant,
  phpLiteral,
  phpRegex,
  phpSignatureType,
  phpString,
  phpType,
  phpVariable,
  type Dialect,
  type PhpNames,
} from './php.js';

export interface ModelContext {
  model: ApiModel;
  names: PhpNames;
  dialect: Dialect;
  /** Reject an explicit null for properties that are optional but not nullable (request side). */
  strictNulls: boolean;
}

// ---------------------------------------------------------------- expression builders

/** Expression that turns decoded JSON (`value`) into the PHP value of the type, checking its shape. */
export function hydrate(file: PhpFile, use: TypeUse, value: string, path: string, context: ModelContext): string {
  const read = file.use(`${context.names.support}\\Read`);
  const type = use.type;
  switch (type.kind) {
    case 'string':
      if (type.format === 'date') return `${read}::date(${value}, ${path})`;
      if (type.format === 'date-time') return `${read}::dateTime(${value}, ${path})`;
      return `${read}::string(${value}, ${path})`;
    case 'integer':
      return `${read}::int(${value}, ${path})`;
    case 'number':
      return `${read}::float(${value}, ${path})`;
    case 'boolean':
      return `${read}::bool(${value}, ${path})`;
    case 'binary':
      return `${read}::file(${value}, ${path})`;
    case 'any':
      return value;
    case 'array':
      return `${read}::items(${value}, ${path}, static fn ($item, string $path) => ${hydrate(file, type.items, '$item', '$path', context)})`;
    case 'map':
      return `${read}::map(${value}, ${path}, static fn ($item, string $path) => ${hydrate(file, type.values, '$item', '$path', context)})`;
    case 'ref': {
      const schema = context.model.schemas[type.name];
      const name = file.use(`${context.names.model}\\${phpClass(type.name)}`);
      if (schema?.kind === 'enum') {
        if (context.dialect.enums) return `${read}::enum(${name}::class, ${value}, ${path})`;
        return schema.valueType === 'integer' ? `${read}::int(${value}, ${path})` : `${read}::string(${value}, ${path})`;
      }
      return readModel(file, context, type.name, 'fromArray', `${read}::object(${value}, ${path}), ${path} . '.'`);
    }
  }
}

/** Expression that turns a PHP value into what `json_encode` must receive; same expression when no conversion is needed. */
export function serialize(file: PhpFile, use: TypeUse, expression: string, context: ModelContext): string {
  const type = use.type;
  switch (type.kind) {
    case 'string':
      if (type.format === 'date') return `${expression}->format('Y-m-d')`;
      if (type.format === 'date-time') return `${file.use(`${context.names.support}\\Json`)}::dateTime(${expression})`;
      return expression;
    case 'ref':
      return isEnumRef(use, context.model) && context.dialect.enums ? `${expression}->value` : expression;
    case 'array': {
      const item = serialize(file, type.items, '$item', context);
      return item === '$item' ? expression : `array_map(static fn ($item) => ${item}, ${expression})`;
    }
    case 'map': {
      const item = serialize(file, type.values, '$item', context);
      // Cast to object so an empty map is written as {} and not as [].
      return `(object) ${item === '$item' ? expression : `array_map(static fn ($item) => ${item}, ${expression})`}`;
    }
    default:
      return expression;
  }
}

/** Statements that validate `expression` against the constraints of the type, appending to $violations. */
export function checks(file: PhpFile, use: TypeUse, expression: string, path: string, context: ModelContext, depth = 0): string[] {
  const check = () => file.use(`${context.names.support}\\Check`);
  const { constraints, type } = use;
  const number = (value: number | undefined) => (value === undefined ? 'null' : String(value));
  const lines: string[] = [];
  switch (type.kind) {
    case 'string':
      if (constraints.minLength !== undefined || constraints.maxLength !== undefined) {
        lines.push(`${check()}::length(${expression}, ${number(constraints.minLength)}, ${number(constraints.maxLength)}, ${path}, $violations);`);
      }
      if (constraints.pattern !== undefined) lines.push(`${check()}::pattern(${expression}, ${phpRegex(constraints.pattern)}, ${path}, $violations);`);
      if (type.format === 'email') lines.push(`${check()}::email(${expression}, ${path}, $violations);`);
      if (type.format === 'uuid') lines.push(`${check()}::uuid(${expression}, ${path}, $violations);`);
      break;
    case 'integer':
    case 'number':
      if (constraints.minimum !== undefined || constraints.maximum !== undefined) {
        lines.push(
          `${check()}::range(${expression}, ${number(constraints.minimum)}, ${constraints.exclusiveMinimum ? 'true' : 'false'}, ${number(constraints.maximum)}, ${constraints.exclusiveMaximum ? 'true' : 'false'}, ${path}, $violations);`,
        );
      }
      break;
    case 'array':
    case 'map': {
      if (type.kind === 'array' && (constraints.minItems !== undefined || constraints.maxItems !== undefined)) {
        lines.push(`${check()}::count(${expression}, ${number(constraints.minItems)}, ${number(constraints.maxItems)}, ${path}, $violations);`);
      }
      const suffix = depth === 0 ? '' : String(depth + 1);
      const [key, item] = [`$key${suffix}`, `$item${suffix}`];
      const inner = type.kind === 'array' ? type.items : type.values;
      const innerPath = type.kind === 'array' ? `${path} . '[' . ${key} . ']'` : `${path} . '.' . ${key}`;
      const nested = checks(file, inner, item, innerPath, context, depth + 1);
      if (nested.length > 0) lines.push(`foreach (${expression} ?? [] as ${key} => ${item}) {`, ...nested.map((line) => `    ${line}`), '}');
      break;
    }
    case 'ref': {
      const schema = context.model.schemas[type.name];
      if (schema?.kind === 'enum') {
        if (!context.dialect.enums) lines.push(`${check()}::oneOf(${expression}, ${file.use(`${context.names.model}\\${phpClass(type.name)}`)}::VALUES, ${path}, $violations);`);
      } else {
        lines.push(`if (${expression} !== null) {`, `    array_push($violations, ...${expression}->validate(${path} . '.'));`, '}');
      }
      break;
    }
    default:
      break;
  }
  return lines;
}

// ---------------------------------------------------------------- classes

interface PropertyView {
  property: Property;
  field: string;
  accessor: string;
  native: string;
  doc: string;
  triState: boolean;
  initial: string;
}

function viewProperties(file: PhpFile, schema: ObjectSchema, context: ModelContext): PropertyView[] {
  return schema.properties.map((property) => {
    const info = phpType(file, property.type, context.model, context.names, context.dialect);
    const field = phpVariable(property.name);
    let initial = 'null';
    if (schema.discriminator?.propertyName === property.name) {
      initial = isEnumRef(property.type, context.model) && context.dialect.enums ? `${info.native}::${phpConstant(schema.discriminator.value)}` : phpString(schema.discriminator.value);
    }
    return { property, field, accessor: capitalize(field), native: nullable(info), doc: `${info.doc}|null`, triState: isTriState(property), initial };
  });
}

function jsonSerializeSignature(dialect: Dialect): string[] {
  // JsonSerializable::jsonSerialize() declares `mixed` since PHP 8.1; older versions cannot write it.
  return dialect.mixed ? ['    public function jsonSerialize(): mixed'] : ['    #[\\ReturnTypeWillChange]', '    public function jsonSerialize()'];
}

function objectClass(schema: ObjectSchema, context: ModelContext): { file: PhpFile; content: string } {
  const { model, names } = context;
  const name = phpClass(schema.name);
  const file = new PhpFile(names.model, name, directoryOf(names, names.model));
  const views = viewProperties(file, schema, context);
  // A variant implements the interface of every union it belongs to (they extend JsonSerializable).
  const unions = Object.values(model.schemas).filter((candidate): candidate is UnionSchema => candidate.kind === 'union' && candidate.variants.includes(schema.name));
  const json = file.use(`${names.support}\\Json`);
  const violation = file.use(`${names.support}\\Violation`);
  const interfaces = unions.length > 0 ? unions.map((union) => file.use(`${names.model}\\${phpClass(union.name)}`)) : ['\\JsonSerializable'];

  const out: string[] = [...docblock([schema.description ?? `${schema.name}.`]), `final class ${name} implements ${interfaces.join(', ')}`, '{'];

  for (const view of views) {
    if (view.native === '' || view.native === '?array' || view.native === 'mixed') out.push(`    /** @var ${view.doc} */`);
    out.push(`    private ${view.native ? `${view.native} ` : ''}$${view.field} = ${view.initial};`, '');
    if (view.triState) out.push(`    private bool $${view.field}Present = false;`, '');
  }

  // --- fromArray
  out.push(
    '    /**',
    '     * Builds the object from decoded JSON (associative arrays).',
    '     *',
    '     * @param array<string, mixed> $data',
    `     * @throws ${file.use(`${names.support}\\DeserializationException`)} when a value does not have the expected type`,
    '     */',
    '    public static function fromArray(array $data, string $path = \'\'): self',
    '    {',
    '        $object = new self();',
  );
  for (const view of views) {
    const key = phpString(view.property.name);
    const value = hydrate(file, view.property.type, `$data[${key}]`, `$path . ${key}`, context);
    if (view.triState) {
      out.push(`        if (array_key_exists(${key}, $data)) {`, `            $object->${view.field}Present = true;`, `            $object->${view.field} = $data[${key}] === null ? null : ${value};`, '        }');
    } else if (view.property.type.nullable || !context.strictNulls || view.property.type.type.kind === 'any') {
      out.push(`        if (isset($data[${key}])) {`, `            $object->${view.field} = ${value};`, '        }');
    } else {
      // Not nullable: an explicit null is a type error, reported by the reader.
      out.push(`        if (array_key_exists(${key}, $data)) {`, `            $object->${view.field} = ${value};`, '        }');
    }
  }
  out.push('', '        return $object;', '    }', '');

  out.push(
    '    public static function fromJson(string $json): self',
    '    {',
    `        return self::fromArray(${json}::decodeObject($json));`,
    '    }',
    '',
    '    /**',
    '     * @return array<string, mixed>',
    '     */',
    '    public function toArray(): array',
    '    {',
    `        return ${json}::decode(${json}::encode($this));`,
    '    }',
    '',
  );

  // --- jsonSerialize
  out.push(...jsonSerializeSignature(context.dialect), '    {', '        $data = [];');
  for (const view of views) {
    const key = phpString(view.property.name);
    const field = `$this->${view.field}`;
    const value = serialize(file, view.property.type, field, context);
    const orNull = value === field ? field : `${field} === null ? null : ${value}`;
    if (view.triState) out.push(`        if ($this->${view.field}Present) {`, `            $data[${key}] = ${orNull};`, '        }');
    else if (view.property.required && view.property.type.nullable) out.push(`        $data[${key}] = ${orNull};`);
    else out.push(`        if (${field} !== null) {`, `            $data[${key}] = ${value};`, '        }');
  }
  out.push('', '        return (object) $data;', '    }', '');

  // --- validate
  out.push('    /**', '     * Checks the constraints of the contract.', '     *', `     * @return list<${violation}>`, '     */', "    public function validate(string $path = ''): array", '    {', '        $violations = [];');
  for (const view of views) {
    const key = phpString(view.property.name);
    if (view.property.required && !view.property.type.nullable) {
      out.push(`        ${file.use(`${names.support}\\Check`)}::required($this->${view.field}, $path . ${key}, $violations);`);
    }
    out.push(...checks(file, view.property.type, `$this->${view.field}`, `$path . ${key}`, context).map((line) => `        ${line}`));
  }
  out.push('', '        return $violations;', '    }');

  // --- accessors
  for (const view of views) {
    const { field, accessor, native, doc, property } = view;
    const needsDoc = native === '' || native === '?array' || native === 'mixed';
    const declared = native ? `${native} ` : '';
    const returns = native ? `: ${native}` : '';
    out.push(
      '',
      ...docblock([property.type.description, view.triState ? `Null both when absent and when explicitly null; has${accessor}() tells them apart.` : undefined, needsDoc ? `@return ${doc}` : undefined], '    '),
      `    public function get${accessor}()${returns}`,
      '    {',
      `        return $this->${field};`,
      '    }',
      '',
      ...docblock([view.triState ? `Sets ${property.name}; passing null sends an explicit null.` : undefined, needsDoc ? `@param ${doc} $${field}` : undefined], '    '),
      `    public function set${accessor}(${declared}$${field}): self`,
      '    {',
      `        $this->${field} = $${field};`,
      ...(view.triState ? [`        $this->${field}Present = true;`] : []),
      '',
      '        return $this;',
      '    }',
    );
    if (view.triState) {
      out.push(
        '',
        `    /** True when ${property.name} is present, whether it holds a value or an explicit null. */`,
        `    public function has${accessor}(): bool`,
        '    {',
        `        return $this->${field}Present;`,
        '    }',
        '',
        `    /** Makes ${property.name} absent again. */`,
        `    public function unset${accessor}(): self`,
        '    {',
        `        $this->${field} = null;`,
        `        $this->${field}Present = false;`,
        '',
        '        return $this;',
        '    }',
      );
    }
  }
  out.push('}');
  return { file, content: file.render(out.join('\n')) };
}

function enumType(schema: EnumSchema, context: ModelContext): { file: PhpFile; content: string } {
  const name = phpClass(schema.name);
  const file = new PhpFile(context.names.model, name, directoryOf(context.names, context.names.model));
  const description = docblock([schema.description ?? `${schema.name}.`]);
  if (context.dialect.enums) {
    const body = [...description, `enum ${name}: ${schema.valueType === 'integer' ? 'int' : 'string'}`, '{', ...schema.values.map((value) => `    case ${phpConstant(value)} = ${phpLiteral(value)};`), '}'];
    return { file, content: file.render(body.join('\n')) };
  }
  const body = [
    ...description,
    `final class ${name}`,
    '{',
    ...schema.values.map((value) => `    public const ${phpConstant(value)} = ${phpLiteral(value)};`),
    '',
    '    /** Every value of the enumeration. */',
    `    public const VALUES = [${schema.values.map((value) => `self::${phpConstant(value)}`).join(', ')}];`,
    '',
    '    private function __construct()',
    '    {',
    '    }',
    '',
    '    /**',
    '     * @param mixed $value',
    '     */',
    '    public static function isValid($value): bool',
    '    {',
    '        return in_array($value, self::VALUES, true);',
    '    }',
    '}',
  ];
  return { file, content: file.render(body.join('\n')) };
}

function unionClass(schema: UnionSchema, context: ModelContext): { file: PhpFile; content: string } {
  const { names } = context;
  const name = phpClass(schema.name);
  const file = new PhpFile(names.model, name, directoryOf(names, names.model));
  const property = schema.discriminator.propertyName;
  const models = file.use(`${names.support}\\Models`);
  const body = [
    ...docblock([
      schema.description ?? `${schema.name}.`,
      `One of: ${schema.variants.join(', ')}, selected by "${property}". ${models}::fromArray(${name}::class, $data) and ${models}::fromJson(${name}::class, $json) build the variant.`,
    ]),
    `interface ${name} extends \\JsonSerializable`,
    '{',
    '    /**',
    `     * @return list<${file.use(`${names.support}\\Violation`)}>`,
    '     */',
    "    public function validate(string $path = ''): array;",
    '}',
  ];
  return { file, content: file.render(body.join('\n')) };
}

/**
 * Expression building the model `schema` from decoded JSON (`fromArray`) or JSON text (`fromJson`):
 * a class builds itself; a union is an interface, built through the Models support class.
 */
export function readModel(file: PhpFile, context: Pick<ModelContext, 'model' | 'names'>, schema: string, method: 'fromArray' | 'fromJson', args: string): string {
  const type = file.use(`${context.names.model}\\${phpClass(schema)}`);
  return context.model.schemas[schema]?.kind === 'union' ? `${file.use(`${context.names.support}\\Models`)}::${method}(${type}::class, ${args})` : `${type}::${method}(${args})`;
}

/**
 * The registry of the unions Models reads: discriminator property and variant class by value. It
 * lives outside the interfaces because a class cannot inherit the same constant from two of them.
 */
function unionRegistry(context: ModelContext): { file: PhpFile; content: string } {
  const { names } = context;
  const file = new PhpFile(names.support, 'Unions', directoryOf(names, names.support));
  const unions = Object.values(context.model.schemas).filter((schema): schema is UnionSchema => schema.kind === 'union');
  const entries = unions.map((union) => {
    const variants = Object.entries(union.discriminator.mapping).map(([value, variant]) => `${phpLiteral(value)} => ${file.use(`${names.model}\\${phpClass(variant)}`)}::class`);
    return `        ${file.use(`${names.model}\\${phpClass(union.name)}`)}::class => [${phpString(union.discriminator.propertyName)}, [${variants.join(', ')}]],`;
  });
  const body = [
    '/** The unions of the contract: union interface => [discriminator property, [value => variant class]]. */',
    'final class Unions',
    '{',
    '    public const ALL = [',
    ...entries,
    '    ];',
    '',
    '    private function __construct()',
    '    {',
    '    }',
    '}',
  ];
  return { file, content: file.render(body.join('\n')) };
}

/** Writes every named schema as a PHP type and declares the public surface of the model. */
export function writeModels(generate: GenerateContext, context: ModelContext): void {
  const registry = unionRegistry(context);
  generate.write(registry.file.path, registry.content);
  for (const schema of Object.values(context.model.schemas)) {
    const rendered = schema.kind === 'object' ? objectClass(schema, context) : schema.kind === 'enum' ? enumType(schema, context) : unionClass(schema, context);
    generate.write(rendered.file.path, rendered.content);

    generate.symbol(`model:${schema.name}`, schema.kind === 'object' ? 'final class' : schema.kind === 'enum' ? (context.dialect.enums ? 'enum' : 'final class with constants') : 'interface');
    if (schema.kind === 'object') {
      for (const property of schema.properties) generate.symbol(`model:${schema.name}.${property.name}`, phpSignatureType(property.type, context.model, context.dialect));
    } else if (schema.kind === 'enum') {
      for (const value of schema.values) generate.symbol(`enum:${schema.name}.${value}`, phpConstant(value));
    } else {
      for (const [value, variant] of Object.entries(schema.discriminator.mapping)) generate.symbol(`union:${schema.name}.${value}`, phpClass(variant));
    }
  }
}

/** Class holding the query and header parameters of an operation. */
export function paramsClass(view: OperationView, context: ModelContext): { file: PhpFile; content: string } {
  const { names } = context;
  const name = view.paramsName!;
  const file = new PhpFile(names.api, name, directoryOf(names, names.api));
  const members = view.optionParams.map((parameter) => {
    const info = phpType(file, parameter.type, context.model, names, context.dialect);
    return { parameter, field: phpVariable(parameter.name), native: nullable(info), doc: `${info.doc}|null` };
  });
  const out = [...docblock([`Query and header parameters of ${view.operation.id}.`]), `final class ${name}`, '{'];
  for (const { field, native, doc } of members) {
    if (native === '?array' || native === '' || native === 'mixed') out.push(`    /** @var ${doc} */`);
    out.push(`    private ${native ? `${native} ` : ''}$${field} = null;`, '');
  }
  out.push('    /**', '     * Checks the constraints of the contract.', '     *', `     * @return list<${file.use(`${names.support}\\Violation`)}>`, '     */', '    public function validate(): array', '    {', '        $violations = [];');
  for (const { parameter, field } of members) {
    if (parameter.required) out.push(`        ${file.use(`${names.support}\\Check`)}::required($this->${field}, ${phpString(parameter.name)}, $violations);`);
    out.push(...checks(file, parameter.type, `$this->${field}`, phpString(parameter.name), context).map((line) => `        ${line}`));
  }
  out.push('', '        return $violations;', '    }');
  for (const { parameter, field, native, doc } of members) {
    const needsDoc = native === '?array' || native === '' || native === 'mixed';
    out.push(
      '',
      ...docblock([`${parameter.description ?? parameter.name} (${parameter.in} parameter "${parameter.name}"${parameter.required ? ', required' : ''}).`, needsDoc ? `@return ${doc}` : undefined], '    '),
      `    public function get${capitalize(field)}()${native ? `: ${native}` : ''}`,
      '    {',
      `        return $this->${field};`,
      '    }',
      '',
      ...(needsDoc ? docblock([`@param ${doc} $${field}`], '    ') : []),
      `    public function set${capitalize(field)}(${native ? `${native} ` : ''}$${field}): self`,
      '    {',
      `        $this->${field} = $${field};`,
      '',
      '        return $this;',
      '    }',
    );
  }
  out.push('}');
  return { file, content: file.render(out.join('\n')) };
}

/** Object schemas whose instances are plain JSON (no binary parts), i.e. usable in JSON tests. */
export function jsonSchemas(model: ApiModel): ObjectSchema[] {
  return Object.values(model.schemas).filter(
    (schema): schema is ObjectSchema => schema.kind === 'object' && !schema.properties.some((property) => property.type.type.kind === 'binary'),
  );
}
