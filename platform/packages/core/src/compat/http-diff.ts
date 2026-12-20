import type {
  ApiModel,
  Constraints,
  Content,
  NamedSchema,
  Operation,
  Parameter,
  SecurityRequirement,
  Type,
  TypeUse,
} from '../model/types.js';
import { canonicalJson, deepEqual } from '../util/stable.js';
import { worstLevel, type Change, type ChangeLevel } from './changes.js';

/**
 * HTTP-level comparison of two API models.
 *
 * The comparison is structural: schemas are compared by shape, following references on both sides,
 * so renaming a schema is invisible here (it does not change what travels on the wire) and is left
 * to the code-level analysis. Each difference is classified by the direction the data travels:
 * requests may accept more but never less; responses may return less but never more.
 */

/** Events travel like responses (from the API to the consumer) and are classified the same way. */
type Direction = 'request' | 'response' | 'event';

const levelOf = (verdict: Verdict, direction: Direction): ChangeLevel => verdict[direction === 'event' ? 'response' : direction];

interface Verdict {
  request: ChangeLevel;
  response: ChangeLevel;
}

/** More values are valid than before. */
const WIDENED: Verdict = { request: 'non-breaking', response: 'breaking' };
/** Fewer values are valid than before. */
const NARROWED: Verdict = { request: 'breaking', response: 'non-breaking' };
const BREAKING: Verdict = { request: 'breaking', response: 'breaking' };
const ADDITIVE: Verdict = { request: 'non-breaking', response: 'non-breaking' };
const DOCUMENTATION: Verdict = { request: 'patch', response: 'patch' };
const UNCLASSIFIED: Verdict = { request: 'unclassified', response: 'unclassified' };

interface Delta {
  rule: string;
  /** Location inside the compared subject, e.g. "notes" or "lines[].quantity". */
  at: string;
  verdict: Verdict;
  message: string;
}

interface Comparison {
  deltas: Delta[];
  /** Named schemas met on both sides at the same position: [before, after]. */
  pairs: Array<[string, string]>;
}

/** Formats that only enlarge the value space of the one they replace. */
const WIDER_FORMAT: Record<string, string> = { int32: 'int64', float: 'double' };

function describeType(type: Type): string {
  switch (type.kind) {
    case 'ref':
      return type.name;
    case 'array':
      return `array of ${describeType(type.items.type)}`;
    case 'map':
      return `map of ${describeType(type.values.type)}`;
    case 'string':
    case 'integer':
    case 'number':
      return type.format ? `${type.kind}(${type.format})` : type.kind;
    default:
      return type.kind;
  }
}

function compareType(before: Type, after: Type, at: string, out: Comparison): void {
  if (before.kind === 'ref' && after.kind === 'ref') {
    out.pairs.push([before.name, after.name]);
    return;
  }
  if (before.kind !== after.kind) {
    const message = `type changed from ${describeType(before)} to ${describeType(after)}`;
    if ((before.kind === 'integer' && after.kind === 'number') || after.kind === 'any') {
      out.deltas.push({ rule: 'type-widened', at, verdict: WIDENED, message });
    } else if ((before.kind === 'number' && after.kind === 'integer') || before.kind === 'any') {
      out.deltas.push({ rule: 'type-narrowed', at, verdict: NARROWED, message });
    } else {
      out.deltas.push({ rule: 'type-changed', at, verdict: BREAKING, message });
    }
    return;
  }
  if (before.kind === 'array' && after.kind === 'array') {
    compareUse(before.items, after.items, `${at}[]`, out);
  } else if (before.kind === 'map' && after.kind === 'map') {
    compareUse(before.values, after.values, `${at}{}`, out);
  } else if ('format' in before || 'format' in after) {
    const from = (before as { format?: string }).format;
    const to = (after as { format?: string }).format;
    if (from === to) return;
    const message = `format changed from ${from ?? '(none)'} to ${to ?? '(none)'}`;
    if (from === undefined) out.deltas.push({ rule: 'format-added', at, verdict: NARROWED, message });
    else if (to === undefined) out.deltas.push({ rule: 'format-removed', at, verdict: WIDENED, message });
    else if (WIDER_FORMAT[from] === to) out.deltas.push({ rule: 'format-widened', at, verdict: WIDENED, message });
    else if (WIDER_FORMAT[to] === from) out.deltas.push({ rule: 'format-narrowed', at, verdict: NARROWED, message });
    else out.deltas.push({ rule: 'format-changed', at, verdict: BREAKING, message });
  }
}

function compareConstraints(before: Constraints, after: Constraints, at: string, out: Comparison): void {
  const bound = (name: keyof Constraints, kind: 'lower' | 'upper', exclusive?: keyof Constraints): void => {
    const from = before[name] as number | undefined;
    const to = after[name] as number | undefined;
    const fromExclusive = exclusive ? before[exclusive] === true : false;
    const toExclusive = exclusive ? after[exclusive] === true : false;
    if (from === to && fromExclusive === toExclusive) return;
    // Rank a bound by how much it restricts: higher means tighter.
    const tightness = (value: number | undefined, isExclusive: boolean): [number, number] =>
      value === undefined ? [Number.NEGATIVE_INFINITY, 0] : [kind === 'lower' ? value : -value, isExclusive ? 1 : 0];
    const [a, b] = [tightness(from, fromExclusive), tightness(to, toExclusive)];
    const tighter = b[0] > a[0] || (b[0] === a[0] && b[1] > a[1]);
    const show = (value: number | undefined, isExclusive: boolean) => (value === undefined ? '(none)' : `${value}${isExclusive ? ' exclusive' : ''}`);
    out.deltas.push({
      rule: tighter ? 'constraint-tightened' : 'constraint-relaxed',
      at: `${at}#${name}`,
      verdict: tighter ? NARROWED : WIDENED,
      message: `${name} changed from ${show(from, fromExclusive)} to ${show(to, toExclusive)}`,
    });
  };
  bound('minLength', 'lower');
  bound('maxLength', 'upper');
  bound('minItems', 'lower');
  bound('maxItems', 'upper');
  bound('minimum', 'lower', 'exclusiveMinimum');
  bound('maximum', 'upper', 'exclusiveMaximum');

  for (const name of ['pattern', 'multipleOf'] as const) {
    const from = before[name];
    const to = after[name];
    if (from === to) continue;
    const message = `${name} changed from ${from ?? '(none)'} to ${to ?? '(none)'}`;
    if (from === undefined) out.deltas.push({ rule: 'constraint-tightened', at: `${at}#${name}`, verdict: NARROWED, message });
    else if (to === undefined) out.deltas.push({ rule: 'constraint-relaxed', at: `${at}#${name}`, verdict: WIDENED, message });
    // Two different patterns (or multiples) cannot be compared mechanically.
    else out.deltas.push({ rule: `${name === 'pattern' ? 'pattern' : 'multiple-of'}-changed`, at, verdict: UNCLASSIFIED, message });
  }
  if ((before.uniqueItems === true) !== (after.uniqueItems === true)) {
    const tighter = after.uniqueItems === true;
    out.deltas.push({
      rule: tighter ? 'constraint-tightened' : 'constraint-relaxed',
      at: `${at}#uniqueItems`,
      verdict: tighter ? NARROWED : WIDENED,
      message: `uniqueItems ${tighter ? 'is now required' : 'is no longer required'}`,
    });
  }
}

function compareUse(before: TypeUse, after: TypeUse, at: string, out: Comparison): void {
  if (before.nullable !== after.nullable) {
    out.deltas.push(
      after.nullable
        ? { rule: 'nullable-added', at, verdict: WIDENED, message: 'null is now allowed' }
        : { rule: 'nullable-removed', at, verdict: NARROWED, message: 'null is no longer allowed' },
    );
  }
  compareType(before.type, after.type, at, out);
  compareConstraints(before.constraints, after.constraints, at, out);
  if (!deepEqual(before.default ?? null, after.default ?? null)) {
    out.deltas.push({
      rule: 'default-changed',
      at,
      verdict: UNCLASSIFIED,
      message: `default value changed from ${JSON.stringify(before.default ?? null)} to ${JSON.stringify(after.default ?? null)}`,
    });
  }
  if (!before.deprecated && after.deprecated) out.deltas.push({ rule: 'deprecated', at, verdict: ADDITIVE, message: 'is now deprecated' });
  if ((before.description ?? '') !== (after.description ?? '') || !deepEqual(before.example ?? null, after.example ?? null) || (before.deprecated && !after.deprecated)) {
    out.deltas.push({ rule: 'documentation-changed', at, verdict: DOCUMENTATION, message: 'documentation changed' });
  }
}

function compareNamed(before: NamedSchema, after: NamedSchema): Comparison {
  const out: Comparison = { deltas: [], pairs: [] };
  if (before.kind !== after.kind) {
    out.deltas.push({ rule: 'schema-kind-changed', at: '', verdict: BREAKING, message: `changed from ${before.kind} to ${after.kind}` });
    return out;
  }
  if ((before.description ?? '') !== (after.description ?? '')) {
    out.deltas.push({ rule: 'documentation-changed', at: '', verdict: DOCUMENTATION, message: 'documentation changed' });
  }

  if (before.kind === 'object' && after.kind === 'object') {
    for (const property of before.properties) {
      const next = after.properties.find((candidate) => candidate.name === property.name);
      if (!next) {
        out.deltas.push({ rule: 'property-removed', at: property.name, verdict: BREAKING, message: `${property.required ? 'required' : 'optional'} property removed` });
        continue;
      }
      if (!property.required && next.required) out.deltas.push({ rule: 'property-became-required', at: property.name, verdict: NARROWED, message: 'property is now required' });
      if (property.required && !next.required) out.deltas.push({ rule: 'property-became-optional', at: property.name, verdict: WIDENED, message: 'property is now optional' });
      compareUse(property.type, next.type, property.name, out);
    }
    for (const property of after.properties) {
      if (before.properties.some((candidate) => candidate.name === property.name)) continue;
      out.deltas.push(
        property.required
          ? { rule: 'required-property-added', at: property.name, verdict: NARROWED, message: 'required property added' }
          : { rule: 'property-added', at: property.name, verdict: ADDITIVE, message: 'optional property added' },
      );
    }
    if (!before.deprecated && after.deprecated) out.deltas.push({ rule: 'deprecated', at: '', verdict: ADDITIVE, message: 'is now deprecated' });
  } else if (before.kind === 'enum' && after.kind === 'enum') {
    if (before.valueType !== after.valueType) {
      out.deltas.push({ rule: 'type-changed', at: '', verdict: BREAKING, message: `enum values changed from ${before.valueType} to ${after.valueType}` });
    }
    for (const value of before.values) {
      if (!after.values.includes(value)) out.deltas.push({ rule: 'enum-value-removed', at: String(value), verdict: NARROWED, message: 'enum value removed' });
    }
    for (const value of after.values) {
      if (!before.values.includes(value)) out.deltas.push({ rule: 'enum-value-added', at: String(value), verdict: WIDENED, message: 'enum value added' });
    }
  } else if (before.kind === 'union' && after.kind === 'union') {
    if (before.discriminator.propertyName !== after.discriminator.propertyName) {
      out.deltas.push({
        rule: 'discriminator-changed',
        at: '',
        verdict: BREAKING,
        message: `discriminator property changed from "${before.discriminator.propertyName}" to "${after.discriminator.propertyName}"`,
      });
    }
    for (const [value, variant] of Object.entries(before.discriminator.mapping)) {
      const next = after.discriminator.mapping[value];
      if (next === undefined) out.deltas.push({ rule: 'union-variant-removed', at: value, verdict: NARROWED, message: `variant "${variant}" removed` });
      else out.pairs.push([variant, next]);
    }
    for (const [value, variant] of Object.entries(after.discriminator.mapping)) {
      if (!(value in before.discriminator.mapping)) out.deltas.push({ rule: 'union-variant-added', at: value, verdict: WIDENED, message: `variant "${variant}" added` });
    }
  }
  return out;
}

/** True when credentials valid for `before` still authorize under `after`. */
function stillAuthorized(before: SecurityRequirement[], after: SecurityRequirement[]): boolean {
  if (after.length === 0) return true;
  if (before.length === 0) return false;
  const covers = (old: SecurityRequirement, next: SecurityRequirement) =>
    Object.entries(next).every(([scheme, scopes]) => scheme in old && scopes.every((scope) => old[scheme]!.includes(scope)));
  return before.every((old) => after.some((next) => covers(old, next)));
}

const operationKey = (operation: Operation) => `${operation.method.toUpperCase()} ${operation.path.replace(/\{[^}]+\}/g, '{}')}`;
const operationLabel = (operation: Operation) => `${operation.method.toUpperCase()} ${operation.path}`;

/** Parameters by identity: path parameters by position in the template (their name is not on the wire). */
function keyed(operation: Operation): Map<string, Parameter> {
  const template = [...operation.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
  const map = new Map<string, Parameter>();
  for (const parameter of operation.parameters) {
    const key =
      parameter.in === 'path'
        ? `path#${template.indexOf(parameter.name)}`
        : `${parameter.in}.${parameter.in === 'header' ? parameter.name.toLowerCase() : parameter.name}`;
    map.set(key, parameter);
  }
  return map;
}

export function diffHttp(before: ApiModel, after: ApiModel): Change[] {
  const changes: Change[] = [];
  /** "before|after" schema names -> directions in which the pair is reached. */
  const pairs = new Map<string, Set<Direction>>();
  const comparisons = new Map<string, Comparison>();

  const emit = (rule: string, subject: string, at: string, level: ChangeLevel, message: string, layer: Change['layer'] = 'http'): void => {
    const where = at ? `${subject} ${at}` : subject;
    changes.push({ id: `${layer}:${rule}:${where}`, layer, rule, level, subject, message: `${where}: ${message}` });
  };

  const comparisonOf = (key: string): Comparison | undefined => {
    const cached = comparisons.get(key);
    if (cached) return cached;
    const [from, to] = key.split('|') as [string, string];
    const [a, b] = [before.schemas[from], after.schemas[to]];
    if (!a || !b) return undefined;
    const comparison = compareNamed(a, b);
    comparisons.set(key, comparison);
    return comparison;
  };

  const reach = (from: string, to: string, direction: Direction): void => {
    const key = `${from}|${to}`;
    let directions = pairs.get(key);
    if (!directions) pairs.set(key, (directions = new Set()));
    if (directions.has(direction)) return;
    directions.add(direction);
    for (const [nextFrom, nextTo] of comparisonOf(key)?.pairs ?? []) reach(nextFrom, nextTo, direction);
  };

  /** Compares two type uses found at an operation-level site with a known direction. */
  const site = (from: TypeUse, to: TypeUse, direction: Direction, subject: string, at: string): void => {
    const comparison: Comparison = { deltas: [], pairs: [] };
    compareUse(from, to, at, comparison);
    for (const delta of comparison.deltas) emit(delta.rule, subject, delta.at, levelOf(delta.verdict, direction), delta.message);
    for (const [a, b] of comparison.pairs) reach(a, b, direction);
  };

  const contents = (from: Content[], to: Content[], direction: Direction, subject: string, at: string): void => {
    for (const content of from) {
      const next = to.find((candidate) => candidate.mediaType === content.mediaType);
      if (!next) emit(`${direction}-media-type-removed`, subject, `${at} ${content.mediaType}`, 'breaking', 'media type removed');
      else site(content.type, next.type, direction, subject, `${at} ${content.mediaType}`);
    }
    for (const content of to) {
      if (!from.some((candidate) => candidate.mediaType === content.mediaType)) {
        emit(`${direction}-media-type-added`, subject, `${at} ${content.mediaType}`, 'non-breaking', 'media type added');
      }
    }
  };

  // ------------------------------------------------------------ document level
  if (before.info.title !== after.info.title || (before.info.description ?? '') !== (after.info.description ?? '')) {
    emit('info-changed', 'info', '', 'patch', 'title or description changed');
  }
  if (!deepEqual(before.servers, after.servers)) emit('servers-changed', 'servers', '', 'patch', 'server list changed');
  if (!deepEqual(before.tags, after.tags)) emit('tags-changed', 'tags', '', 'patch', 'tag list or descriptions changed');
  for (const [name, scheme] of Object.entries(before.securitySchemes)) {
    const next = after.securitySchemes[name];
    if (next && canonicalJson({ ...scheme, description: null }) !== canonicalJson({ ...next, description: null })) {
      emit('security-scheme-changed', `security scheme ${name}`, '', 'unclassified', 'definition changed');
    }
  }

  // ------------------------------------------------------------ operations
  const previous = new Map(before.operations.map((operation) => [operationKey(operation), operation]));
  const current = new Map(after.operations.map((operation) => [operationKey(operation), operation]));

  for (const [key, operation] of previous) {
    if (!current.has(key)) emit('operation-removed', operationLabel(operation), '', 'breaking', `operation ${operation.id} removed`);
  }
  for (const [key, operation] of current) {
    const old = previous.get(key);
    const subject = operationLabel(operation);
    if (!old) {
      emit('operation-added', subject, '', 'non-breaking', `operation ${operation.id} added`);
      continue;
    }

    // Names only matter to generated code: they do not travel on the wire.
    if (old.id !== operation.id) {
      emit('operation-id-changed', subject, '', 'breaking', `operationId changed from "${old.id}" to "${operation.id}"; generated method names change`, 'code');
    }
    if (old.tag !== operation.tag) {
      emit('operation-tag-changed', subject, '', 'breaking', `tag changed from "${old.tag}" to "${operation.tag}"; the operation moves to another generated API class`, 'code');
    }
    if (!old.deprecated && operation.deprecated) emit('operation-deprecated', subject, '', 'non-breaking', 'operation is now deprecated');
    if ((old.summary ?? '') !== (operation.summary ?? '') || (old.description ?? '') !== (operation.description ?? '') || (old.deprecated && !operation.deprecated)) {
      emit('documentation-changed', subject, '', 'patch', 'documentation changed');
    }

    const [oldParameters, newParameters] = [keyed(old), keyed(operation)];
    for (const [parameterId, parameter] of oldParameters) {
      const next = newParameters.get(parameterId);
      const at = `${parameter.in}.${parameter.name}`;
      if (!next) {
        emit('parameter-removed', subject, at, 'breaking', 'parameter removed');
        continue;
      }
      if (parameter.name !== next.name) emit('parameter-renamed', subject, at, 'patch', `path parameter renamed to "${next.name}"`);
      if (!parameter.required && next.required) emit('parameter-became-required', subject, at, 'breaking', 'parameter is now required');
      if (parameter.required && !next.required) emit('parameter-became-optional', subject, at, 'non-breaking', 'parameter is now optional');
      if (parameter.explode !== next.explode) emit('parameter-style-changed', subject, at, 'breaking', 'serialization (explode) changed');
      if (!parameter.deprecated && next.deprecated) emit('deprecated', subject, at, 'non-breaking', 'parameter is now deprecated');
      site(parameter.type, next.type, 'request', subject, `${next.in}.${next.name}`);
    }
    for (const [parameterId, parameter] of newParameters) {
      if (oldParameters.has(parameterId)) continue;
      const at = `${parameter.in}.${parameter.name}`;
      if (parameter.required) emit('required-parameter-added', subject, at, 'breaking', 'required parameter added');
      else emit('parameter-added', subject, at, 'non-breaking', 'optional parameter added');
    }

    if (old.requestBody && !operation.requestBody) {
      emit('request-body-removed', subject, 'requestBody', 'breaking', 'request body removed');
    } else if (!old.requestBody && operation.requestBody) {
      if (operation.requestBody.required) emit('required-request-body-added', subject, 'requestBody', 'breaking', 'required request body added');
      else emit('request-body-added', subject, 'requestBody', 'non-breaking', 'optional request body added');
    } else if (old.requestBody && operation.requestBody) {
      if (!old.requestBody.required && operation.requestBody.required) emit('request-body-became-required', subject, 'requestBody', 'breaking', 'request body is now required');
      if (old.requestBody.required && !operation.requestBody.required) emit('request-body-became-optional', subject, 'requestBody', 'non-breaking', 'request body is now optional');
      contents(old.requestBody.contents, operation.requestBody.contents, 'request', subject, 'requestBody');
    }

    for (const response of old.responses) {
      const next = operation.responses.find((candidate) => candidate.status === response.status);
      const at = `response ${response.status}`;
      if (!next) {
        emit('response-removed', subject, at, 'breaking', 'response removed');
        continue;
      }
      contents(response.contents, next.contents, 'response', subject, at);
      for (const header of response.headers) {
        const nextHeader = next.headers.find((candidate) => candidate.name.toLowerCase() === header.name.toLowerCase());
        const headerAt = `${at} header ${header.name}`;
        if (!nextHeader) {
          emit('response-header-removed', subject, headerAt, 'breaking', 'response header removed');
          continue;
        }
        if (header.required && !nextHeader.required) emit('response-header-became-optional', subject, headerAt, 'breaking', 'response header is no longer guaranteed');
        site(header.type, nextHeader.type, 'response', subject, headerAt);
      }
      for (const header of next.headers) {
        if (!response.headers.some((candidate) => candidate.name.toLowerCase() === header.name.toLowerCase())) {
          emit('response-header-added', subject, `${at} header ${header.name}`, 'non-breaking', 'response header added');
        }
      }
      if ((response.description ?? '') !== (next.description ?? '')) emit('documentation-changed', subject, at, 'patch', 'documentation changed');
    }
    for (const response of operation.responses) {
      if (old.responses.some((candidate) => candidate.status === response.status)) continue;
      // A new success status is something clients must now handle. A 304 is the exception: the
      // server only sends it to a client that asked with a conditional header.
      if (/^[23]\d\d$/.test(response.status) && response.status !== '304') {
        emit('success-response-added', subject, `response ${response.status}`, 'breaking', 'success response added: clients must handle a new status');
      } else {
        emit('response-added', subject, `response ${response.status}`, 'non-breaking', 'response added');
      }
    }

    if (canonicalJson(old.security) !== canonicalJson(operation.security)) {
      if (stillAuthorized(old.security, operation.security)) emit('security-relaxed', subject, 'security', 'non-breaking', 'security requirements changed; existing credentials remain valid');
      else emit('security-tightened', subject, 'security', 'breaking', 'security requirements changed; existing credentials may be rejected');
    }
  }

  // ------------------------------------------------------------ events
  // An event travels from the API to its consumers, like a response: they may receive less than
  // before (a new optional field, a new event they ignore), never something they cannot read.
  const previousEvents = new Map(before.events.map((event) => [event.name, event]));
  for (const event of before.events) {
    if (!after.events.some((candidate) => candidate.name === event.name)) emit('event-removed', `event ${event.name}`, '', 'breaking', 'event removed');
  }
  for (const event of after.events) {
    const old = previousEvents.get(event.name);
    const subject = `event ${event.name}`;
    if (!old) {
      emit('event-added', subject, '', 'non-breaking', 'event added');
      continue;
    }
    if (old.id !== event.id) {
      emit('event-id-changed', subject, '', 'breaking', `operationId changed from "${old.id}" to "${event.id}"; generated method names change`, 'code');
    }
    if (!old.deprecated && event.deprecated) emit('event-deprecated', subject, '', 'non-breaking', 'event is now deprecated');
    if ((old.summary ?? '') !== (event.summary ?? '') || (old.description ?? '') !== (event.description ?? '') || (old.deprecated && !event.deprecated)) {
      emit('documentation-changed', subject, '', 'patch', 'documentation changed');
    }
    contents([old.payload], [event.payload], 'event', subject, 'payload');
  }

  // ------------------------------------------------------------ schemas
  for (const [key, directions] of pairs) {
    const comparison = comparisonOf(key);
    if (!comparison) continue;
    const [from, to] = key.split('|') as [string, string];
    const subject = from === to ? `schema ${to}` : `schema ${from}->${to}`;
    const usage = [...directions].sort().map((direction) => `${direction}s`).join(' and ');
    for (const delta of comparison.deltas) {
      const level = worstLevel([...directions].map((direction) => levelOf(delta.verdict, direction)));
      const at = delta.at.startsWith('#') ? delta.at : delta.at ? `.${delta.at}` : '';
      changes.push({
        id: `http:${delta.rule}:${subject}${at}`,
        layer: 'http',
        rule: delta.rule,
        level,
        subject,
        message: `${subject}${at}: ${delta.message} (used in ${usage})`,
      });
    }
  }

  // A site reached twice (e.g. the same schema pair from two operations) yields one change.
  const unique = new Map<string, Change>();
  for (const change of changes) {
    const existing = unique.get(change.id);
    if (!existing) unique.set(change.id, change);
    else existing.level = worstLevel([existing.level, change.level]);
  }
  return [...unique.values()];
}
