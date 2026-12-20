import { isObject } from '../util/stable.js';
import { joinPointer } from '../util/pointer.js';
import { pascalCase, words } from '../sdk/naming.js';
import type {
  ApiEvent,
  ApiModel,
  BodyKind,
  Constraints,
  Content,
  EnumSchema,
  Finding,
  Header,
  HttpMethod,
  NamedSchema,
  ObjectSchema,
  Operation,
  Parameter,
  Property,
  RequestBody,
  Response,
  SchemaOrigin,
  SecurityRequirement,
  SecurityScheme,
  Type,
  TypeUse,
  UnionSchema,
} from './types.js';

type Node = Record<string, unknown>;

const METHODS: HttpMethod[] = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options', 'trace'];
const SCHEMAS = '/components/schemas';
/** A `title` that can be a type name (no spaces); other titles are documentation. */
const TITLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

type InlineKind = 'object' | 'enum' | 'union';

export interface ModelResult {
  model: ApiModel;
  /** Constructs the platform cannot represent. Errors here block generation. */
  findings: Finding[];
}

/** Builds the normalized model from a bundled (self-contained) OpenAPI 3.0/3.1 document. */
export function buildModel(document: Node): ModelResult {
  return new ModelBuilder(document).build();
}

export function bodyKindOf(mediaType: string, type?: Type): BodyKind {
  const base = mediaType.split(';')[0]!.trim().toLowerCase();
  if (base === 'application/json' || base.endsWith('+json')) return 'json';
  if (base === 'multipart/form-data') return 'multipart';
  if (base === 'application/x-www-form-urlencoded') return 'form';
  if (base.startsWith('text/') && type?.kind !== 'binary') return 'text';
  return 'binary';
}

class ModelBuilder {
  private readonly findings: Finding[] = [];
  private readonly rawSchemas: Record<string, unknown>;
  private readonly named = new Map<string, NamedSchema>();
  private readonly aliases = new Map<string, TypeUse>();
  private readonly resolving = new Set<string>();
  /** operationId -> what uses it; operations and events share one namespace, as OpenAPI requires. */
  private readonly operationIds = new Map<string, string>();
  /** Pointer of an inline schema -> the name it was given. */
  private readonly inline = new Map<string, string>();
  /** Every schema name taken: components first, then the names given to inline schemas. */
  private readonly taken = new Set<string>();

  constructor(private readonly document: Node) {
    const components = isObject(document.components) ? document.components : {};
    this.rawSchemas = isObject(components.schemas) ? components.schemas : {};
    for (const name of Object.keys(this.rawSchemas)) this.taken.add(name);
  }

  build(): ModelResult {
    const info = isObject(this.document.info) ? this.document.info : {};
    for (const name of Object.keys(this.rawSchemas)) this.declare(name);
    // Operations and events name their inline schemas, so unions are linked once all are built.
    const operations = this.operations();
    const events = this.events();
    this.linkUnions();

    const model: ApiModel = {
      openapi: String(this.document.openapi ?? ''),
      info: {
        title: String(info.title ?? ''),
        version: String(info.version ?? ''),
        ...(typeof info.description === 'string' ? { description: info.description } : {}),
      },
      servers: asArray(this.document.servers)
        .filter(isObject)
        .map((server) => ({ url: String(server.url ?? ''), ...optionalText(server, 'description') })),
      tags: asArray(this.document.tags)
        .filter(isObject)
        .map((tag) => ({ name: String(tag.name ?? ''), ...optionalText(tag, 'description') })),
      operations,
      events,
      schemas: Object.fromEntries([...this.named.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
      securitySchemes: this.securitySchemes(),
    };
    this.checkIdentifiers(model);
    return { model, findings: this.findings };
  }

  /**
   * Names that differ only in style (access_token and accessToken, bearer and Bearer) become the same
   * identifier in generated code: two fields, constants or parameters with one name, which does not
   * compile. The naming standards prevent it, but they can be switched off or exempted.
   */
  private checkIdentifiers(model: ApiModel): void {
    const clash = (names: string[], identifier: (name: string) => string): Array<[string, string]> => {
      const seen = new Map<string, string>();
      const pairs: Array<[string, string]> = [];
      for (const name of names) {
        const key = identifier(name);
        if (key === '') continue;
        const previous = seen.get(key);
        if (previous !== undefined && previous !== name) pairs.push([previous, name]);
        else seen.set(key, name);
      }
      return pairs;
    };
    const identifier = (name: string) => words(name).join('_');
    for (const schema of Object.values(model.schemas)) {
      const pointer = schema.pointer;
      if (schema.kind === 'object') {
        for (const [a, b] of clash(schema.properties.map((property) => property.name), identifier)) {
          this.report('identifier-collision', pointer, `Properties "${a}" and "${b}" of "${schema.name}" become the same identifier in generated code.`);
        }
      } else if (schema.kind === 'enum' && schema.valueType === 'string') {
        for (const [a, b] of clash(schema.values.map(String), identifier)) {
          this.report('identifier-collision', pointer, `Values "${a}" and "${b}" of enum "${schema.name}" become the same identifier in generated code.`);
        }
      }
    }
    for (const operation of model.operations) {
      for (const [a, b] of clash(operation.parameters.map((parameter) => parameter.name), identifier)) {
        this.report('identifier-collision', operation.pointer, `Parameters "${a}" and "${b}" of ${operation.id} become the same identifier in generated code.`);
      }
    }
    for (const [a, b] of clash(model.events.map((event) => event.name), identifier)) {
      this.report('identifier-collision', joinPointer('/webhooks', b), `Events "${a}" and "${b}" become the same identifier in generated code (event constants).`);
    }
  }

  // ---------------------------------------------------------------- named schemas

  private report(rule: string, pointer: string, message: string): void {
    this.findings.push({ rule: `model/${rule}`, severity: 'error', pointer, message });
  }

  private kindOf(node: unknown): 'enum' | 'union' | 'object' | 'alias' {
    if (!isObject(node) || typeof node.$ref === 'string') return 'alias';
    if (Array.isArray(node.enum)) return 'enum';
    const alternatives = alternativesOf(node);
    if (alternatives) return alternatives.branches.length === 1 ? 'alias' : 'union';
    if (Array.isArray(node.allOf)) return node.allOf.length === 1 && !isObject(node.properties) ? 'alias' : 'object';
    if (isObject(node.properties)) return 'object';
    if (typesOf(node).types.includes('object') && (node.additionalProperties === undefined || node.additionalProperties === false)) return 'object';
    return 'alias';
  }

  /** Builds the named schema (object, enum or union) or alias called `name`, once. */
  private declare(name: string): void {
    if (this.named.has(name) || this.aliases.has(name)) return;
    const raw = this.rawSchemas[name];
    const pointer = joinPointer(SCHEMAS, name);
    if (this.resolving.has(name)) return; // recursive object schemas are fine: references stay by name
    this.resolving.add(name);
    try {
      const kind = this.kindOf(raw);
      if (kind === 'alias') this.aliases.set(name, this.typeUse(raw, pointer, name));
      else this.define(name, raw as Node, pointer, 'components', kind);
    } finally {
      this.resolving.delete(name);
    }
  }

  private define(name: string, raw: Node, pointer: string, origin: SchemaOrigin, kind: InlineKind): void {
    switch (kind) {
      case 'enum':
        this.named.set(name, this.enumSchema(name, raw, pointer, origin));
        break;
      case 'union':
        this.named.set(name, this.unionSchema(name, raw, pointer, origin));
        break;
      case 'object': {
        // Register a placeholder first so self-references resolve to a `ref`.
        const schema: ObjectSchema = { kind: 'object', name, pointer, origin, properties: [] };
        this.named.set(name, schema);
        this.fillObject(schema, raw, pointer);
        break;
      }
    }
  }

  /**
   * What an inline schema becomes when it needs a type of its own: an object with properties, an
   * enumeration or a union. Other inline schemas (primitives, arrays, maps) are used as they are.
   */
  private inlineKind(node: Node): InlineKind | undefined {
    const alternatives = alternativesOf(node);
    if (alternatives) return alternatives.branches.length > 1 ? 'union' : undefined;
    if (Array.isArray(node.allOf)) return node.allOf.length === 1 && !isObject(node.properties) ? undefined : 'object';
    if (Array.isArray(node.enum) && node.enum.filter((value) => value !== null).length > 1) return 'enum';
    const { types } = typesOf(node);
    if (isObject(node.properties) && (types.length === 0 || types.includes('object'))) return 'object';
    return undefined;
  }

  /**
   * Gives an inline schema a name and builds it as a named schema, as other generators do: its
   * `title` when it can be a type name, or a name composed from where it is used. A composed name
   * that is taken gets a number (OrderLinesInner2). The inline-schema-name standard reports the
   * composed names, so that each one is chosen (a title or a components entry) or accepted.
   */
  private declareInline(node: Node, pointer: string, hint: string, kind: InlineKind): string {
    const known = this.inline.get(pointer);
    if (known) return known;
    const title = typeof node.title === 'string' && TITLE_NAME.test(node.title) ? node.title : undefined;
    let name: string;
    if (title !== undefined) {
      if (this.taken.has(title)) this.report('schema-name', pointer, `The title "${title}" names this inline schema, but another schema already has that name; choose another title.`);
      name = this.available(title);
    } else {
      // Hints are composed of names already in PascalCase (Book + Cover), which are kept as they are.
      name = this.available(/^[A-Z][A-Za-z0-9]*$/.test(hint) ? hint : pascalCase(hint) || 'Schema');
    }
    this.taken.add(name);
    this.inline.set(pointer, name);
    this.define(name, node, pointer, title !== undefined ? 'title' : 'generated', kind);
    return name;
  }

  private available(name: string): string {
    if (!this.taken.has(name)) return name;
    let index = 2;
    while (this.taken.has(`${name}${index}`)) index += 1;
    return `${name}${index}`;
  }

  private enumSchema(name: string, raw: Node, pointer: string, origin: SchemaOrigin): EnumSchema {
    const values = (raw.enum as unknown[]).filter((value) => value !== null);
    const valueType = values.every((value) => typeof value === 'number') ? 'integer' : 'string';
    if (!values.every((value) => typeof value === 'string' || typeof value === 'number')) {
      this.report('enum-values', pointer, `Enum "${name}" must only contain strings or integers.`);
    }
    return {
      kind: 'enum',
      name,
      pointer,
      origin,
      valueType,
      values: values.map((value) => (valueType === 'integer' ? Number(value) : String(value))),
      ...optionalText(raw, 'description'),
    };
  }

  private unionSchema(name: string, raw: Node, pointer: string, origin: SchemaOrigin): UnionSchema {
    if (Array.isArray(raw.anyOf) && !Array.isArray(raw.oneOf)) {
      this.report('unsupported-anyof', pointer, `Schema "${name}" uses anyOf; polymorphism must be declared with oneOf and a discriminator.`);
    }
    const alternatives = alternativesOf(raw)!;
    const discriminator = isObject(raw.discriminator) ? raw.discriminator : undefined;
    const declared = typeof discriminator?.propertyName === 'string' ? discriminator.propertyName : '';
    const nodes = alternatives.branches.map((branch) => this.objectNode(branch));
    const propertyName = declared || inferDiscriminator(nodes, this.rawSchemas) || '';

    const variants: string[] = [];
    const constants = new Map<string, unknown>();
    alternatives.branches.forEach((branch, index) => {
      const at = joinPointer(pointer, alternatives.keyword, alternatives.indexes[index]!);
      const node = nodes[index];
      const constant = propertyName && node ? constantOf(node, propertyName, this.rawSchemas) : undefined;
      let variant: string | undefined;
      if (isObject(branch) && typeof branch.$ref === 'string') {
        const target = refName(branch.$ref);
        if (target && this.kindOf(this.rawSchemas[target]) === 'object') variant = target;
      } else if (isObject(branch) && this.inlineKind(branch) === 'object') {
        variant = this.declareInline(branch, at, `${name}${constant !== undefined ? pascalCase(String(constant)) : `Variant${index + 1}`}`, 'object');
      }
      if (!variant) {
        this.report('union-variant', at, `Every variant of "${name}" must be an object: a $ref to an object schema or an inline object with properties.`);
        return;
      }
      variants.push(variant);
      if (constant !== undefined) constants.set(variant, constant);
    });

    if (!propertyName) {
      this.report(
        'union-discriminator',
        pointer,
        `Union "${name}" needs a discriminator to tell its variants apart: declare discriminator.propertyName, or give every variant a required property with a distinct constant value (const or a one-value enum).`,
      );
    }
    const mapping: Record<string, string> = {};
    if (isObject(discriminator?.mapping)) {
      for (const [value, target] of Object.entries(discriminator.mapping)) {
        const variant = refName(target) ?? String(target);
        if (!variants.includes(variant)) {
          this.report('union-discriminator', joinPointer(pointer, 'discriminator', 'mapping', value), `Discriminator value "${value}" of "${name}" maps to "${variant}", which is not one of its variants.`);
          continue;
        }
        mapping[value] = variant;
      }
    }
    // Variants without an explicit entry carry the constant they fix the property to or, as the
    // specification defines, their schema name.
    for (const variant of variants) {
      if (Object.values(mapping).includes(variant)) continue;
      const value = constants.has(variant) ? String(constants.get(variant)) : variant;
      if (mapping[value] !== undefined) {
        this.report('union-discriminator', pointer, `Variants "${mapping[value]}" and "${variant}" of "${name}" have the same discriminator value "${value}"; they cannot be told apart.`);
        continue;
      }
      mapping[value] = variant;
    }
    return { kind: 'union', name, pointer, origin, variants, discriminator: { propertyName, mapping }, ...optionalText(raw, 'description') };
  }

  /** The object a union branch describes, inline or through a reference, to look for a discriminator. */
  private objectNode(branch: unknown): Node | undefined {
    if (!isObject(branch)) return undefined;
    if (typeof branch.$ref !== 'string') return branch;
    const target = refName(branch.$ref);
    const raw = target ? this.rawSchemas[target] : undefined;
    return isObject(raw) ? raw : undefined;
  }

  private fillObject(schema: ObjectSchema, raw: Node, pointer: string): void {
    const properties = new Map<string, Property>();
    const required = new Set<string>();

    const absorb = (node: Node, at: string): void => {
      for (const [index, part] of asArray(node.allOf).entries()) {
        const partPointer = joinPointer(at, 'allOf', index);
        if (!isObject(part)) continue;
        const target = refName(part.$ref);
        if (target) {
          this.declare(target);
          const base = this.named.get(target);
          if (base?.kind !== 'object') {
            this.report('allof-part', partPointer, `allOf in "${schema.name}" can only combine object schemas; "${target}" is not one.`);
            continue;
          }
          for (const property of base.properties) {
            properties.set(property.name, { ...property });
            if (property.required) required.add(property.name);
          }
        } else {
          absorb(part, partPointer);
        }
      }
      for (const name of asArray(node.required)) if (typeof name === 'string') required.add(name);
      if (isObject(node.properties)) {
        for (const [name, property] of Object.entries(node.properties)) {
          const type = this.typeUse(property, joinPointer(at, 'properties', name), `${schema.name}${pascalCase(name)}`);
          const flags = isObject(property) ? property : {};
          properties.set(name, {
            name,
            required: false,
            type,
            ...(flags.readOnly === true ? { readOnly: true } : {}),
            ...(flags.writeOnly === true ? { writeOnly: true } : {}),
          });
        }
      }
      if (isObject(node.additionalProperties) || node.additionalProperties === true) {
        this.report('additional-properties', joinPointer(at, 'additionalProperties'), `Schema "${schema.name}" mixes declared properties with additionalProperties; declare a map-typed property instead.`);
      }
    };

    absorb(raw, pointer);
    for (const name of required) {
      const property = properties.get(name);
      if (property) property.required = true;
      else this.report('required-property', pointer, `Schema "${schema.name}" lists "${name}" as required but does not define it.`);
    }
    schema.properties = [...properties.values()];
    if (typeof raw.description === 'string') schema.description = raw.description;
    if (raw.deprecated === true) schema.deprecated = true;
  }

  /** Marks each variant with the discriminator value it carries. */
  private linkUnions(): void {
    for (const union of this.named.values()) {
      if (union.kind !== 'union' || union.discriminator.propertyName === '') continue;
      const pointer = union.pointer;
      for (const [value, variantName] of Object.entries(union.discriminator.mapping)) {
        const variant = this.named.get(variantName);
        if (variant?.kind !== 'object') continue;
        const property = variant.properties.find((candidate) => candidate.name === union.discriminator.propertyName);
        if (!property || !property.required) {
          this.report('union-discriminator', pointer, `Variant "${variantName}" of "${union.name}" must define "${union.discriminator.propertyName}" as a required property.`);
        }
        if (variant.discriminator && (variant.discriminator.value !== value || variant.discriminator.propertyName !== union.discriminator.propertyName)) {
          // One class cannot fix a property to two values, or be told apart by two properties.
          this.report(
            'union-discriminator',
            pointer,
            `Schema "${variantName}" is a variant of "${variant.discriminator.union}" and "${union.name}" with different discriminators (${variant.discriminator.propertyName}=${variant.discriminator.value} and ${union.discriminator.propertyName}=${value}).`,
          );
          continue;
        }
        variant.discriminator = { propertyName: union.discriminator.propertyName, value, union: union.name };
      }
    }
  }

  // ---------------------------------------------------------------- type uses

  /**
   * Normalizes a schema node found at a usage site (or the body of a named alias). `hint` is the
   * name an inline object, enumeration or union gets when it has no title.
   */
  private typeUse(node: unknown, pointer: string, hint: string): TypeUse {
    if (!isObject(node)) return anyType();

    if (typeof node.$ref === 'string') {
      const name = refName(node.$ref);
      if (!name || !(name in this.rawSchemas)) {
        this.report('unresolved-ref', pointer, `Unresolved schema reference "${node.$ref}".`);
        return anyType();
      }
      return withAnnotations(this.reference(name, pointer), node);
    }

    const { types, nullable } = typesOf(node);
    const alternatives = alternativesOf(node);
    if (alternatives?.branches.length === 1) {
      const inner = this.typeUse(alternatives.branches[0], joinPointer(pointer, alternatives.keyword, alternatives.indexes[0]!), hint);
      return withAnnotations({ ...inner, nullable: inner.nullable || alternatives.nullable || nullable }, node);
    }
    if (Array.isArray(node.allOf) && node.allOf.length === 1 && !isObject(node.properties)) {
      const inner = this.typeUse(node.allOf[0], joinPointer(pointer, 'allOf', 0), hint);
      return withAnnotations({ ...inner, nullable: inner.nullable || nullable }, node);
    }
    const inline = this.inlineKind(node);
    if (inline) {
      const name = this.declareInline(node, pointer, hint, inline);
      return withAnnotations({ type: { kind: 'ref', name }, nullable: nullable || alternatives?.nullable === true, constraints: {} }, node);
    }
    if (types.length > 1) {
      this.report('multiple-types', pointer, `Multiple types (${types.join(', ')}) are not supported; use a single type, optionally with null.`);
      return anyType();
    }

    const base: TypeUse = { type: { kind: 'any' }, nullable, constraints: constraintsOf(node) };
    const type = types[0] ?? (node.items !== undefined ? 'array' : undefined);
    const format = typeof node.format === 'string' ? node.format : undefined;

    switch (type) {
      case 'string':
        base.type = format === 'binary' ? { kind: 'binary' } : { kind: 'string', ...(format ? { format } : {}) };
        break;
      case 'integer':
      case 'number':
        base.type = { kind: type, ...(format ? { format } : {}) };
        break;
      case 'boolean':
        base.type = { kind: 'boolean' };
        break;
      case 'array':
        base.type = { kind: 'array', items: this.typeUse(node.items, joinPointer(pointer, 'items'), `${hint}Inner`) };
        break;
      case 'object': {
        const values = isObject(node.additionalProperties)
          ? this.typeUse(node.additionalProperties, joinPointer(pointer, 'additionalProperties'), `${hint}Value`)
          : anyType();
        base.type = { kind: 'map', values };
        break;
      }
      default:
        break;
    }
    return withAnnotations(base, node);
  }

  private reference(name: string, pointer: string): TypeUse {
    if (this.resolving.has(name) && this.kindOf(this.rawSchemas[name]) === 'alias') {
      this.report('circular-alias', pointer, `Schema "${name}" refers to itself without defining an object.`);
      return anyType();
    }
    this.declare(name);
    const alias = this.aliases.get(name);
    if (alias) return structuredClone(alias);
    const raw = this.rawSchemas[name];
    return { type: { kind: 'ref', name }, nullable: isObject(raw) && typesOf(raw).nullable, constraints: {} };
  }

  // ---------------------------------------------------------------- operations

  private operations(): Operation[] {
    const operations: Operation[] = [];
    const paths = isObject(this.document.paths) ? this.document.paths : {};
    const globalSecurity = this.document.security;

    for (const [route, item] of Object.entries(paths)) {
      if (!isObject(item)) continue;
      const itemPointer = joinPointer('/paths', route);
      const shared = this.parameters(item.parameters, joinPointer(itemPointer, 'parameters'), '');

      // Operations keep the order in which the contract declares them.
      for (const method of Object.keys(item).filter((key): key is HttpMethod => METHODS.includes(key as HttpMethod))) {
        const raw = item[method];
        if (!isObject(raw)) continue;
        const pointer = joinPointer(itemPointer, method);
        const tags = asArray(raw.tags).filter((tag): tag is string => typeof tag === 'string');

        let id = typeof raw.operationId === 'string' ? raw.operationId : '';
        if (!id) {
          this.report('operation-id', pointer, `${method.toUpperCase()} ${route} has no operationId.`);
          id = `${method}${route.replace(/[^A-Za-z0-9]+(.)?/g, (_match, next: string | undefined) => (next ?? '').toUpperCase())}`;
        }
        this.claimOperationId(id, `${method.toUpperCase()} ${route}`, pointer);
        this.rejectCallbacks(raw, id, pointer);

        const owner = pascalCase(id);
        const own = this.parameters(raw.parameters, joinPointer(pointer, 'parameters'), owner);
        const parameters = [
          ...shared.filter((param) => !own.some((other) => other.name === param.name && other.in === param.in)),
          ...own,
        ];
        this.checkPathParameters(route, parameters, pointer);

        const requestBody = this.requestBody(raw.requestBody, joinPointer(pointer, 'requestBody'), `${owner}Request`);
        operations.push({
          id,
          method,
          path: route,
          tag: tags[0] ?? 'default',
          tags,
          ...optionalText(raw, 'summary'),
          ...optionalText(raw, 'description'),
          deprecated: raw.deprecated === true,
          parameters,
          ...(requestBody ? { requestBody } : {}),
          responses: this.responses(raw.responses, joinPointer(pointer, 'responses'), owner),
          security: securityOf(raw.security ?? globalSecurity),
          pointer,
        });
      }
    }
    return operations;
  }

  private claimOperationId(id: string, owner: string, pointer: string): void {
    const previous = this.operationIds.get(id);
    if (previous) this.report('operation-id', pointer, `operationId "${id}" is already used by ${previous}.`);
    else this.operationIds.set(id, owner);
  }

  /** Callbacks describe requests the API makes; the generators do not produce them. */
  private rejectCallbacks(raw: Node, id: string, pointer: string): void {
    if (isObject(raw.callbacks) && Object.keys(raw.callbacks).length > 0) {
      this.report('unsupported-callbacks', joinPointer(pointer, 'callbacks'), `${id} declares callbacks, which are not supported; describe the messages the API emits as events (webhooks).`);
    }
  }

  // ---------------------------------------------------------------- events

  /**
   * Events are the entries of `webhooks`. Generated code does not depend on how they travel, so an
   * event is only its name, its operationId and a JSON payload; whatever belongs to a transport
   * (parameters such as a signature header, security, a reply) is rejected instead of ignored.
   */
  private events(): ApiEvent[] {
    const events: ApiEvent[] = [];
    const webhooks = isObject(this.document.webhooks) ? this.document.webhooks : {};
    for (const [name, entry] of Object.entries(webhooks)) {
      const resolved = this.component(entry, 'pathItems', joinPointer('/webhooks', name));
      if (!resolved) continue;
      const { node: item, pointer: itemPointer } = resolved;
      const methods = METHODS.filter((method) => item[method] !== undefined);
      if (methods.length !== 1 || methods[0] !== 'post') {
        this.report('event-operation', itemPointer, `Event "${name}" must be described by a single post operation (it has ${methods.length === 0 ? 'none' : methods.join(', ')}).`);
      }
      const raw = item.post;
      if (!isObject(raw)) continue;
      const pointer = joinPointer(itemPointer, 'post');

      let id = typeof raw.operationId === 'string' ? raw.operationId : '';
      if (!id) {
        this.report('operation-id', pointer, `Event "${name}" has no operationId.`);
        id = words(name).map((word, index) => (index === 0 ? word : word.charAt(0).toUpperCase() + word.slice(1))).join('');
      }
      this.claimOperationId(id, `event ${name}`, pointer);
      this.rejectCallbacks(raw, id, pointer);
      if (asArray(item.parameters).length > 0 || asArray(raw.parameters).length > 0) {
        this.report('event-parameters', pointer, `Event "${name}" declares parameters; an event carries its data in the payload (generated code does not depend on the transport).`);
      }
      if (raw.security !== undefined) {
        this.report('event-security', joinPointer(pointer, 'security'), `Event "${name}" declares security; authenticating deliveries belongs to the transport, not to the generated code.`);
      }
      for (const [status, response] of Object.entries(isObject(raw.responses) ? raw.responses : {})) {
        const target = this.component(response, 'responses', joinPointer(pointer, 'responses', status));
        if (target && isObject(target.node.content) && Object.keys(target.node.content).length > 0) {
          this.report('event-reply', target.pointer, `Event "${name}" declares a response with content; events have no reply.`);
        }
      }

      const body = this.component(raw.requestBody, 'requestBodies', joinPointer(pointer, 'requestBody'));
      const contents = body ? this.contents(body.node.content, joinPointer(body.pointer, 'content'), this.hintOf(body.pointer, `${pascalCase(id)}Payload`)) : [];
      const payload = contents.length === 1 && contents[0]!.kind === 'json' ? contents[0] : undefined;
      const at = body ? joinPointer(body.pointer, 'content') : pointer;
      if (!payload) {
        this.report('event-payload', at, `The payload of event "${name}" must be a request body with exactly one JSON media type (application/json or +json).`);
        continue;
      }
      const schema = payload.type.type.kind === 'ref' ? this.named.get(payload.type.type.name) : undefined;
      if (schema?.kind !== 'object' && schema?.kind !== 'union') {
        this.report('event-payload', joinPointer(at, payload.mediaType, 'schema'), `The payload of event "${name}" must be an object or a union.`);
        continue;
      }
      const example = exampleOf(isObject(body?.node.content) ? (body!.node.content as Node)[payload.mediaType] : undefined, (ref) => this.component(ref, 'examples', at)?.node);
      events.push({
        name,
        id,
        ...optionalText(raw, 'summary'),
        ...optionalText(raw, 'description'),
        deprecated: raw.deprecated === true,
        payload,
        ...(example !== undefined ? { example } : {}),
        pointer,
      });
    }
    return events;
  }

  private checkPathParameters(route: string, parameters: Parameter[], pointer: string): void {
    const inTemplate = [...route.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!);
    const declared = parameters.filter((param) => param.in === 'path').map((param) => param.name);
    for (const name of inTemplate) {
      if (!declared.includes(name)) this.report('path-parameter', pointer, `Path parameter "{${name}}" of ${route} is not declared.`);
    }
    for (const name of declared) {
      if (!inTemplate.includes(name)) this.report('path-parameter', pointer, `Path parameter "${name}" is declared but ${route} has no "{${name}}".`);
    }
  }

  private component(node: unknown, section: string, pointer: string): { node: Node; pointer: string } | undefined {
    if (!isObject(node)) return undefined;
    if (typeof node.$ref !== 'string') return { node, pointer };
    const name = refName(node.$ref, section);
    const components = isObject(this.document.components) ? this.document.components : {};
    const target = name && isObject(components[section]) ? (components[section] as Node)[name] : undefined;
    if (!isObject(target)) {
      this.report('unresolved-ref', pointer, `Unresolved reference "${node.$ref}".`);
      return undefined;
    }
    return { node: target, pointer: joinPointer('/components', section, name!) };
  }

  /** `owner` prefixes the names of inline schemas: the operation (CreateOrder), empty for shared parameters. */
  private parameters(list: unknown, pointer: string, owner: string): Parameter[] {
    const parameters: Parameter[] = [];
    asArray(list).forEach((entry, index) => {
      const resolved = this.component(entry, 'parameters', joinPointer(pointer, index));
      if (!resolved) return;
      const { node, pointer: at } = resolved;
      const name = String(node.name ?? '');
      const hint = this.hintOf(at, `${owner}${pascalCase(name)}Parameter`, 'Parameter');
      const location = node.in;
      if (location !== 'path' && location !== 'query' && location !== 'header') {
        this.report('unsupported-parameter', at, `Parameter "${name}" is in "${String(location)}"; only path, query and header parameters are supported.`);
        return;
      }
      if (node.schema === undefined) {
        this.report('unsupported-parameter', at, `Parameter "${name}" must be described with "schema" (content-based parameters are not supported).`);
        return;
      }
      const type = this.typeUse(node.schema, joinPointer(at, 'schema'), hint);
      if (!this.isSimple(type.type) && !(type.type.kind === 'array' && this.isSimple(type.type.items.type))) {
        this.report('unsupported-parameter', at, `Parameter "${name}" must be a primitive, an enum or an array of them.`);
      }
      parameters.push({
        name,
        in: location,
        required: location === 'path' || node.required === true,
        deprecated: node.deprecated === true,
        ...optionalText(node, 'description'),
        type,
        explode: typeof node.explode === 'boolean' ? node.explode : location === 'query',
      });
    });
    return parameters;
  }

  private isSimple(type: Type): boolean {
    if (type.kind === 'string' || type.kind === 'integer' || type.kind === 'number' || type.kind === 'boolean') return true;
    return type.kind === 'ref' && this.named.get(type.name)?.kind === 'enum';
  }

  private contents(content: unknown, pointer: string, hint: string): Content[] {
    if (!isObject(content)) return [];
    return Object.entries(content).map(([mediaType, media]) => {
      const schema = isObject(media) ? media.schema : undefined;
      const at = joinPointer(pointer, mediaType, 'schema');
      const type = schema === undefined ? undefined : this.typeUse(schema, at, hint);
      const kind = bodyKindOf(mediaType, type?.type);
      if (kind === 'binary') return { mediaType, kind, type: { ...(type ?? anyType()), type: { kind: 'binary' } } };
      if ((kind === 'multipart' || kind === 'form') && !(type?.type.kind === 'ref' && this.named.get(type.type.name)?.kind === 'object')) {
        this.report('form-schema', at, `The schema of a ${mediaType} body must be an object.`);
      }
      return { mediaType, kind, type: type ?? anyType() };
    });
  }

  private requestBody(raw: unknown, pointer: string, hint: string): RequestBody | undefined {
    const resolved = this.component(raw, 'requestBodies', pointer);
    if (!resolved) return undefined;
    const { node, pointer: at } = resolved;
    return {
      required: node.required === true,
      ...optionalText(node, 'description'),
      contents: this.contents(node.content, joinPointer(at, 'content'), this.hintOf(at, hint)),
    };
  }

  /**
   * Name for the inline schemas of an element: from where it is used, or from its components entry
   * when it is shared (components/responses/NotFound gives NotFound, and NotFoundX with a suffix).
   */
  private hintOf(pointer: string, used: string, suffix = ''): string {
    const shared = /^\/components\/[^/]+\/([^/]+)$/.exec(pointer);
    return shared ? `${pascalCase(shared[1]!.replace(/~1/g, '/').replace(/~0/g, '~'))}${suffix}` : used;
  }

  private responses(raw: unknown, pointer: string, owner: string): Response[] {
    if (!isObject(raw)) return [];
    const responses: Response[] = [];
    for (const [status, entry] of Object.entries(raw)) {
      const resolved = this.component(entry, 'responses', joinPointer(pointer, status));
      if (!resolved) continue;
      const { node, pointer: at } = resolved;
      const hint = this.hintOf(at, `${owner}${/^\d/.test(status) ? status.toUpperCase() : pascalCase(status)}Response`);
      const headers: Header[] = [];
      if (isObject(node.headers)) {
        for (const [name, header] of Object.entries(node.headers)) {
          const target = this.component(header, 'headers', joinPointer(at, 'headers', name));
          if (!target) continue;
          headers.push({
            name,
            required: target.node.required === true,
            ...optionalText(target.node, 'description'),
            type: this.typeUse(target.node.schema, joinPointer(target.pointer, 'schema'), this.hintOf(target.pointer, `${hint}${pascalCase(name)}Header`, 'Header')),
          });
        }
      }
      responses.push({
        status,
        ...optionalText(node, 'description'),
        headers,
        contents: this.contents(node.content, joinPointer(at, 'content'), hint),
      });
    }
    return responses.sort((a, b) => statusOrder(a.status) - statusOrder(b.status));
  }

  private securitySchemes(): Record<string, SecurityScheme> {
    const components = isObject(this.document.components) ? this.document.components : {};
    const raw = isObject(components.securitySchemes) ? components.securitySchemes : {};
    const schemes: Record<string, SecurityScheme> = {};
    for (const [name, node] of Object.entries(raw)) {
      if (!isObject(node)) continue;
      const description = optionalText(node, 'description');
      switch (node.type) {
        case 'http':
          schemes[name] = {
            name,
            type: 'http',
            scheme: String(node.scheme ?? '').toLowerCase(),
            ...(typeof node.bearerFormat === 'string' ? { bearerFormat: node.bearerFormat } : {}),
            ...description,
          };
          break;
        case 'apiKey':
          schemes[name] = {
            name,
            type: 'apiKey',
            in: node.in === 'query' || node.in === 'cookie' ? node.in : 'header',
            parameterName: String(node.name ?? ''),
            ...description,
          };
          break;
        case 'oauth2': {
          const scopes = new Set<string>();
          for (const flow of Object.values(isObject(node.flows) ? node.flows : {})) {
            if (isObject(flow) && isObject(flow.scopes)) Object.keys(flow.scopes).forEach((scope) => scopes.add(scope));
          }
          schemes[name] = { name, type: 'oauth2', scopes: [...scopes].sort(), ...description };
          break;
        }
        case 'openIdConnect':
          schemes[name] = { name, type: 'openIdConnect', ...description };
          break;
        default:
          this.report('security-scheme', joinPointer('/components/securitySchemes', name), `Security scheme "${name}" has unsupported type "${String(node.type)}".`);
      }
    }
    return schemes;
  }
}

// -------------------------------------------------------------------- helpers

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function optionalText<K extends string>(node: Node, key: K): { [P in K]?: string } {
  const value = node[key];
  return (typeof value === 'string' && value !== '' ? { [key]: value } : {}) as { [P in K]?: string };
}

/** Example of a media type: `example`, or the value of the first entry of `examples`. */
function exampleOf(media: unknown, resolve: (ref: unknown) => Node | undefined): unknown {
  if (!isObject(media)) return undefined;
  if (media.example !== undefined) return structuredClone(media.example);
  const first = isObject(media.examples) ? Object.values(media.examples)[0] : undefined;
  const example = isObject(first) && typeof first.$ref === 'string' ? resolve(first) : first;
  return isObject(example) && example.value !== undefined ? structuredClone(example.value) : undefined;
}

function anyType(): TypeUse {
  return { type: { kind: 'any' }, nullable: false, constraints: {} };
}

/** Name of the component a `#/components/<section>/<name>` reference points to. */
function refName(ref: unknown, section = 'schemas'): string | undefined {
  if (typeof ref !== 'string') return undefined;
  const prefix = `#/components/${section}/`;
  if (!ref.startsWith(prefix)) return undefined;
  return ref.slice(prefix.length).replace(/~1/g, '/').replace(/~0/g, '~');
}

/** Declared types without `null`, plus whether the schema accepts null (3.0 and 3.1 syntax). */
function typesOf(node: Node): { types: string[]; nullable: boolean } {
  const declared = Array.isArray(node.type) ? node.type.map(String) : typeof node.type === 'string' ? [node.type] : [];
  const enumHasNull = Array.isArray(node.enum) && node.enum.includes(null);
  return {
    types: declared.filter((type) => type !== 'null'),
    nullable: node.nullable === true || declared.includes('null') || enumHasNull,
  };
}

/**
 * Branches of oneOf/anyOf, with the `null` branch (3.1 nullable idiom) separated out. `indexes`
 * are the positions of the branches in the list, for pointers.
 */
function alternativesOf(node: Node): { keyword: 'oneOf' | 'anyOf'; branches: unknown[]; indexes: number[]; nullable: boolean } | undefined {
  const keyword = Array.isArray(node.oneOf) ? 'oneOf' : Array.isArray(node.anyOf) ? 'anyOf' : undefined;
  if (!keyword) return undefined;
  const list = node[keyword] as unknown[];
  const isNull = (branch: unknown) => isObject(branch) && branch.type === 'null';
  const indexes = list.flatMap((branch, index) => (isNull(branch) ? [] : [index]));
  return { keyword, branches: indexes.map((index) => list[index]), indexes, nullable: list.some(isNull) };
}

/** Properties and required names of an object schema node, including its allOf parts. */
function objectParts(node: Node, schemas: Record<string, unknown>, seen = new Set<Node>()): { properties: Node; required: Set<string> } {
  const properties: Node = {};
  const required = new Set<string>();
  if (seen.has(node)) return { properties, required };
  seen.add(node);
  for (const part of asArray(node.allOf)) {
    const target = isObject(part) && typeof part.$ref === 'string' ? schemas[refName(part.$ref) ?? ''] : part;
    if (!isObject(target)) continue;
    const inner = objectParts(target, schemas, seen);
    Object.assign(properties, inner.properties);
    inner.required.forEach((name) => required.add(name));
  }
  if (isObject(node.properties)) Object.assign(properties, node.properties);
  for (const name of asArray(node.required)) if (typeof name === 'string') required.add(name);
  return { properties, required };
}

/** The value a required property of an object schema is fixed to (const or a one-value enum). */
function constantOf(node: Node, property: string, schemas: Record<string, unknown>): string | number | boolean | undefined {
  const { properties, required } = objectParts(node, schemas);
  if (!required.has(property)) return undefined;
  let schema = properties[property];
  if (isObject(schema) && typeof schema.$ref === 'string') schema = schemas[refName(schema.$ref) ?? ''];
  if (!isObject(schema)) return undefined;
  const values = schema.const !== undefined ? [schema.const] : Array.isArray(schema.enum) ? schema.enum.filter((value) => value !== null) : [];
  const [value] = values;
  return values.length === 1 && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') ? value : undefined;
}

/**
 * The property that tells the variants of a union apart when the contract declares no
 * discriminator: required in every variant and fixed to a different constant in each.
 */
function inferDiscriminator(nodes: Array<Node | undefined>, schemas: Record<string, unknown>): string | undefined {
  if (nodes.length < 2 || nodes.some((node) => node === undefined)) return undefined;
  const first = objectParts(nodes[0]!, schemas);
  return Object.keys(first.properties).find((property) => {
    const values = nodes.map((node) => constantOf(node!, property, schemas));
    return values.every((value) => value !== undefined) && new Set(values.map(String)).size === values.length;
  });
}

function constraintsOf(node: Node): Constraints {
  const constraints: Constraints = {};
  const numeric = (key: keyof Constraints & string) => {
    if (typeof node[key] === 'number') (constraints as Record<string, unknown>)[key] = node[key];
  };
  (['minLength', 'maxLength', 'minimum', 'maximum', 'multipleOf', 'minItems', 'maxItems'] as const).forEach(numeric);
  if (typeof node.pattern === 'string') constraints.pattern = node.pattern;
  if (node.uniqueItems === true) constraints.uniqueItems = true;
  // OpenAPI 3.0 uses a boolean flag next to minimum/maximum; 3.1 (JSON Schema 2020-12) a number.
  if (node.exclusiveMinimum === true) constraints.exclusiveMinimum = true;
  else if (typeof node.exclusiveMinimum === 'number') {
    constraints.minimum = node.exclusiveMinimum;
    constraints.exclusiveMinimum = true;
  }
  if (node.exclusiveMaximum === true) constraints.exclusiveMaximum = true;
  else if (typeof node.exclusiveMaximum === 'number') {
    constraints.maximum = node.exclusiveMaximum;
    constraints.exclusiveMaximum = true;
  }
  return constraints;
}

/** Applies the annotations written next to a schema (or next to a `$ref`) on top of `base`. */
function withAnnotations(base: TypeUse, node: Node): TypeUse {
  const result: TypeUse = { ...base, constraints: { ...base.constraints, ...constraintsOf(node) } };
  if (node.nullable === true || (Array.isArray(node.type) && node.type.includes('null'))) result.nullable = true;
  if (typeof node.description === 'string' && node.description !== '') result.description = node.description;
  if (node.deprecated === true) result.deprecated = true;
  if (node.default !== undefined) result.default = node.default;
  const example = node.example ?? (Array.isArray(node.examples) ? node.examples[0] : undefined);
  if (example !== undefined) result.example = example;
  return result;
}

function securityOf(raw: unknown): SecurityRequirement[] {
  return asArray(raw)
    .filter(isObject)
    .filter((requirement) => Object.keys(requirement).length > 0)
    .map((requirement) => {
      const normalized: SecurityRequirement = {};
      for (const scheme of Object.keys(requirement).sort()) {
        normalized[scheme] = asArray(requirement[scheme]).map(String).sort();
      }
      return normalized;
    });
}

function statusOrder(status: string): number {
  if (/^[1-5]XX$/i.test(status)) return Number(status[0]) * 100 + 99.5;
  const code = Number(status);
  return Number.isInteger(code) ? code : 1000;
}
