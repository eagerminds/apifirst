import { realpathSync } from 'node:fs';
import path from 'node:path';
import { ContractFiles, relativeTo } from './files.js';
import { cloneJson, isObject, sortKeysDeep } from '../util/stable.js';
import { joinPointer, resolvePointer, splitPointer } from '../util/pointer.js';
import { fail } from '../util/errors.js';

/**
 * Bundling turns a modular contract (many files linked by `$ref`) into one self-contained document
 * in which every reference is internal (`#/components/...`).
 *
 * External files are hoisted into `components` under a stable name: the name they are registered
 * with in the root document or, failing that, the file name. Stable names matter because generated
 * class names derive from them.
 */

type Kind =
  | 'document'
  | 'components'
  | 'pathItem'
  | 'operation'
  | 'parameter'
  | 'header'
  | 'requestBody'
  | 'response'
  | 'mediaType'
  | 'encoding'
  | 'schema'
  | 'callback'
  | 'opaque';

interface Shape {
  /** key -> kind of the single child node */
  fields?: Record<string, Kind>;
  /** key -> kind of every value of the child object */
  maps?: Record<string, Kind>;
  /** key -> kind of every item of the child array */
  lists?: Record<string, Kind>;
  /** kind of every key not listed above */
  rest?: Kind;
}

const PARAMETER_SHAPE: Shape = { fields: { schema: 'schema' }, maps: { content: 'mediaType', examples: 'opaque' } };

const SHAPES: Record<Kind, Shape> = {
  document: { fields: { components: 'components' }, maps: { paths: 'pathItem', webhooks: 'pathItem' } },
  components: {
    maps: {
      schemas: 'schema',
      parameters: 'parameter',
      responses: 'response',
      requestBodies: 'requestBody',
      headers: 'header',
      examples: 'opaque',
      securitySchemes: 'opaque',
      links: 'opaque',
      callbacks: 'callback',
      pathItems: 'pathItem',
    },
  },
  pathItem: {
    fields: {
      get: 'operation',
      put: 'operation',
      post: 'operation',
      delete: 'operation',
      options: 'operation',
      head: 'operation',
      patch: 'operation',
      trace: 'operation',
    },
    lists: { parameters: 'parameter' },
  },
  operation: {
    fields: { requestBody: 'requestBody' },
    lists: { parameters: 'parameter' },
    maps: { responses: 'response', callbacks: 'callback' },
  },
  parameter: PARAMETER_SHAPE,
  header: PARAMETER_SHAPE,
  requestBody: { maps: { content: 'mediaType' } },
  response: { maps: { headers: 'header', content: 'mediaType', links: 'opaque' } },
  mediaType: { fields: { schema: 'schema' }, maps: { examples: 'opaque', encoding: 'encoding' } },
  encoding: { maps: { headers: 'header' } },
  schema: {
    fields: { items: 'schema', additionalProperties: 'schema', not: 'schema' },
    maps: { properties: 'schema', patternProperties: 'schema' },
    lists: { allOf: 'schema', oneOf: 'schema', anyOf: 'schema', prefixItems: 'schema' },
  },
  callback: { rest: 'pathItem' },
  opaque: {},
};

/** Component section an externally referenced node of each kind is hoisted into. */
const BUCKETS: Partial<Record<Kind, string>> = {
  schema: 'schemas',
  parameter: 'parameters',
  response: 'responses',
  requestBody: 'requestBodies',
  header: 'headers',
  callback: 'callbacks',
};

export interface SourceLocation {
  /** Path relative to the contract root directory. */
  file: string;
  line?: number;
}

export interface BundledContract {
  /** Self-contained OpenAPI document (internal references only, component keys sorted). */
  document: Record<string, unknown>;
  /** Absolute path of the root file. */
  rootFile: string;
  /** Contract files read, relative to the root directory. */
  files: string[];
  /** Maps a JSON pointer of the bundled document back to the source file (and line) defining it. */
  locate(pointer: string): SourceLocation;
}

interface Target {
  file: string;
  pointer: string;
}

/**
 * `boundary` is the directory no file of the contract may be outside of: the project directory, or
 * the directory of the root file. A pull request cannot make the platform read, and publish in the
 * bundled contract, a file of the machine that runs it (credentials, configuration...).
 */
export function bundleContract(rootFile: string, boundary?: string): BundledContract {
  const root = path.resolve(rootFile);
  const rootDir = path.dirname(root);
  const boundaryDir = realPath(path.resolve(boundary ?? rootDir));
  /** Whether a file, symbolic links resolved, is inside the boundary. */
  const inside = (file: string): boolean => {
    const relative = path.relative(boundaryDir, realPath(file));
    return relative === '' || (relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative));
  };
  if (!inside(root)) fail(`The contract ${rootFile} is outside the project directory.`);
  const files = new ContractFiles();
  const rootData = files.read(root);
  if (!isObject(rootData)) fail(`Contract root is not an object: ${root}`);

  /** bucket -> component name -> hoisted node */
  const hoisted = new Map<string, Map<string, unknown>>();
  /** "file#pointer" -> component name, per bucket */
  const names = new Map<string, string>();
  /** bundled pointer -> source */
  const origins = new Map<string, Target>();

  const targetKey = (bucket: string, target: Target) => `${bucket}|${target.file}#${target.pointer}`;

  function parseRef(ref: string, fromFile: string): Target {
    const hash = ref.indexOf('#');
    const filePart = hash === -1 ? ref : ref.slice(0, hash);
    const pointer = hash === -1 ? '' : ref.slice(hash + 1);
    const file = filePart === '' ? fromFile : path.resolve(path.dirname(fromFile), filePart);
    return { file, pointer };
  }

  function readTarget(target: Target, ref: string, fromFile: string): unknown {
    if (!inside(target.file)) fail(`$ref "${ref}" in ${relativeTo(rootDir, fromFile)} points outside the project directory.`);
    const data = files.read(target.file);
    const node = resolvePointer(data, target.pointer);
    if (node === undefined) {
      fail(`Unresolved $ref "${ref}" in ${relativeTo(rootDir, fromFile)}: nothing at ${relativeTo(rootDir, target.file)}#${target.pointer}`);
    }
    return node;
  }

  function nameFor(bucket: string, target: Target): string {
    const registered = names.get(targetKey(bucket, target));
    if (registered) return registered;
    const segments = splitPointer(target.pointer);
    const name = segments.length > 0 ? segments[segments.length - 1]! : path.basename(target.file).replace(/\.(ya?ml|json)$/i, '');
    if (!/^[A-Za-z0-9._-]+$/.test(name)) {
      fail(`Cannot derive a component name from ${relativeTo(rootDir, target.file)}#${target.pointer}; register it under components.${bucket} in the root document.`);
    }
    for (const [key, existing] of names) {
      if (existing === name && key.startsWith(`${bucket}|`)) {
        fail(`Component name clash in components.${bucket}: "${name}" is defined by both ${key.slice(bucket.length + 1)} and ${relativeTo(rootDir, target.file)}#${target.pointer}.`);
      }
    }
    names.set(targetKey(bucket, target), name);
    return name;
  }

  function hoist(bucket: string, kind: Kind, target: Target, ref: string, fromFile: string): string {
    const name = nameFor(bucket, target);
    let section = hoisted.get(bucket);
    if (!section) hoisted.set(bucket, (section = new Map()));
    if (!section.has(name)) {
      section.set(name, null); // reserve the slot first: recursive schemas reference themselves
      origins.set(joinPointer('/components', bucket, name), target);
      section.set(name, walk(readTarget(target, ref, fromFile), kind, target.file));
    }
    return name;
  }

  function resolveRef(node: Record<string, unknown>, kind: Kind, fromFile: string): unknown {
    const ref = node.$ref as string;
    const siblings: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) if (key !== '$ref') siblings[key] = cloneJson(value);

    const target = parseRef(ref, fromFile);
    if (target.file === root && target.pointer.startsWith('/components/')) {
      return { $ref: `#${target.pointer}`, ...siblings };
    }
    const bucket = BUCKETS[kind];
    if (!bucket) {
      // Path items and other nodes without a component section are inlined.
      return walk(readTarget(target, ref, fromFile), kind, target.file);
    }
    const name = hoist(bucket, kind, target, ref, fromFile);
    return { $ref: `#/components/${bucket}/${name}`, ...siblings };
  }

  function walk(node: unknown, kind: Kind, file: string): unknown {
    if (!isObject(node)) return cloneJson(node);
    if (kind !== 'opaque' && typeof node.$ref === 'string') return resolveRef(node, kind, file);

    const shape = SHAPES[kind];
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      const field = shape.fields?.[key];
      const map = shape.maps?.[key];
      const list = shape.lists?.[key];
      if (field) {
        out[key] = walk(value, field, file);
      } else if (map && isObject(value)) {
        const mapped: Record<string, unknown> = {};
        for (const [name, item] of Object.entries(value)) mapped[name] = walk(item, map, file);
        out[key] = mapped;
      } else if (list && Array.isArray(value)) {
        out[key] = value.map((item) => walk(item, list, file));
      } else if (shape.rest) {
        out[key] = walk(value, shape.rest, file);
      } else {
        out[key] = cloneJson(value);
      }
    }
    if (kind === 'schema' && isObject(out.discriminator) && isObject(out.discriminator.mapping)) {
      const mapping = out.discriminator.mapping;
      for (const [value, ref] of Object.entries(mapping)) {
        if (typeof ref !== 'string' || !/[/.#]/.test(ref)) continue; // bare schema names stay as they are
        const target = parseRef(ref, file);
        mapping[value] =
          target.file === root && target.pointer.startsWith('/components/')
            ? `#${target.pointer}`
            : `#/components/schemas/${hoist('schemas', 'schema', target, ref, file)}`;
      }
    }
    return out;
  }

  // 1. Components registered in the root document give external files their canonical name.
  const rootComponents = isObject(rootData.components) ? rootData.components : {};
  for (const [bucket, section] of Object.entries(rootComponents)) {
    if (!isObject(section)) continue;
    for (const [name, node] of Object.entries(section)) {
      if (isObject(node) && typeof node.$ref === 'string' && Object.keys(node).length === 1) {
        const target = parseRef(node.$ref, root);
        if (target.file === root) continue;
        const key = targetKey(bucket, target);
        if (!names.has(key)) names.set(key, name);
      }
    }
  }

  // 2. Walk the root document; paths are inlined, everything else referenced is hoisted.
  const document = walk(rootData, 'document', root) as Record<string, unknown>;
  if (isObject(rootData.paths)) {
    for (const [route, item] of Object.entries(rootData.paths)) {
      if (isObject(item) && typeof item.$ref === 'string') {
        origins.set(joinPointer('/paths', route), parseRef(item.$ref, root));
      }
    }
  }

  // 3. Merge hoisted components with the ones declared inline in the root document.
  const components: Record<string, Record<string, unknown>> = {};
  if (isObject(document.components)) {
    for (const [bucket, section] of Object.entries(document.components)) {
      if (isObject(section)) components[bucket] = { ...section };
    }
  }
  for (const [bucket, section] of hoisted) {
    const merged = (components[bucket] ??= {});
    for (const [name, node] of section) {
      const existing = merged[name];
      const selfRef = isObject(existing) && existing.$ref === `#/components/${bucket}/${name}`;
      if (existing !== undefined && !selfRef) {
        fail(`Component name clash: components.${bucket}.${name} is declared in the root document and also derived from an external file.`);
      }
      merged[name] = node;
    }
  }
  if (Object.keys(components).length > 0) document.components = sortKeysDeepOneLevel(components);

  assertNoExternalRefs(document, '');

  const fileList = files.paths.map((file) => relativeTo(rootDir, file));
  return {
    document,
    rootFile: root,
    files: fileList,
    locate(pointer: string): SourceLocation {
      let origin: Target = { file: root, pointer: '' };
      let rest = pointer;
      let best = -1;
      for (const [prefix, target] of origins) {
        if ((pointer === prefix || pointer.startsWith(`${prefix}/`)) && prefix.length > best) {
          best = prefix.length;
          origin = target;
          rest = pointer.slice(prefix.length);
        }
      }
      const line = files.lineOf(origin.file, origin.pointer + rest);
      return { file: relativeTo(rootDir, origin.file), ...(line ? { line } : {}) };
    },
  };
}

/** Sorts component names inside each section so the bundle does not depend on traversal order. */
function sortKeysDeepOneLevel(components: Record<string, Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const bucket of Object.keys(components).sort()) {
    const section = components[bucket]!;
    const sorted: Record<string, unknown> = {};
    for (const name of Object.keys(section).sort()) sorted[name] = section[name];
    out[bucket] = sorted;
  }
  return out;
}

/** Keys holding free-form data, where a "$ref" member is just data. */
const DATA_KEYS = new Set(['example', 'examples', 'default', 'enum', 'const']);

/** Safety net: walk() resolves every supported location, so a leftover external ref is unsupported. */
function assertNoExternalRefs(node: unknown, pointer: string): void {
  if (Array.isArray(node)) {
    node.forEach((item, index) => assertNoExternalRefs(item, joinPointer(pointer, index)));
  } else if (isObject(node)) {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string' && !value.startsWith('#/')) {
        fail(`External $ref "${value}" at ${pointer || '/'} is in a location the platform does not support.`);
      }
      if (!DATA_KEYS.has(key)) assertNoExternalRefs(value, joinPointer(pointer, key));
    }
  }
}

/** Canonical form of a bundled document used for digests and baselines. */
export function canonicalDocument(document: Record<string, unknown>): Record<string, unknown> {
  return sortKeysDeep(document);
}

/** The real path of a file (symbolic links resolved); a missing file keeps its path, and fails when read. */
function realPath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}
