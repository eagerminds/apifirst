import {
  apiGroups,
  camelCase,
  compactJson,
  isTriState,
  mapPath,
  npmVersion,
  objectSchema,
  sampleObject,
  sampleOf,
  type ApiGroup,
  type ApiModel,
  type Content,
  type GenerateContext,
  type Generator,
  type HeaderView,
  type OperationView,
  type OutcomeView,
  type TypeUse,
} from '@api-first/core/sdk';
import {
  GENERATED_NOTICE,
  NPM_ARTIFACT_SCHEMA,
  TSCONFIG,
  TSCONFIG_TEST,
  apiInfoSource,
  apifirstMetadata,
  declareModelSymbols,
  declareResultSymbols,
  jsdoc,
  modelsSource,
  optionalParam,
  paramKey,
  referencedTypes,
  resultName,
  sampleLiteral,
  sampleStrings,
  tsBaseType,
  tsType,
  typescriptVersion,
} from '../common/ts.js';
import { RUNTIME_SOURCE } from './runtime.js';
import { VALIDATION_SOURCE, schemasSource, typeSpec } from '../common/validation.js';
import { declareEventSymbols, eventTests, writeEvents } from '../common/events.js';
import { NODE_VERSION } from '../common/toolchain.js';

interface HonoSettings {
  /** Version used to build and test the library. */
  hono: string;
  /** Range of Hono versions the library declares as peer dependency. */
  peer: string;
}

const TYPES_NODE = '26.6.11';

/** Key of an API implementation in the object passed to registerRoutes. */
function apiKey(group: ApiGroup): string {
  return camelCase(group.name);
}

// ---------------------------------------------------------------- api.ts

/** Type of a request body as the implementation receives it. */
function bodyType(content: Content): string {
  if (content.kind === 'binary') return 'Blob';
  if (content.kind === 'text') return 'string';
  return tsType(content.type);
}

function resultType(view: OperationView): string {
  if (view.resultForm) return resultName(view);
  if (!view.result) return 'void';
  if (view.result.kind === 'binary') return 'FileContent';
  if (view.result.kind === 'text') return 'string';
  return tsType(view.result.type);
}

interface Argument {
  name: string;
  type: string;
}

/** Arguments of an operation in the API interface: path parameters, body, params, Hono context. */
function operationArgs(view: OperationView, context: string): Argument[] {
  const args: Argument[] = view.pathParams.map((parameter) => ({ name: paramKey(parameter), type: tsType(parameter.type) }));
  if (view.body) args.push({ name: 'body', type: view.body.required ? bodyType(view.body) : `${bodyType(view.body)} | undefined` });
  if (view.paramsName) args.push({ name: 'params', type: view.paramsName });
  args.push({ name: 'c', type: context });
  return args;
}

function signature(view: OperationView, context: string): string {
  return `${view.operation.id}(${operationArgs(view, context).map((arg) => `${arg.name}: ${arg.type}`).join(', ')}): Awaitable<${resultType(view)}>`;
}

function apiSource(model: ApiModel, groups: ApiGroup[]): string {
  const interfaces = groups.map((group) => {
    const out = [...jsdoc([group.description, `Operations of the "${group.tag}" tag. Implement them with the business logic; registerRoutes exposes them over HTTP as the contract defines.`]), `export interface ${group.name}Api<E extends Env = Env> {`];
    for (const view of group.operations) {
      const { operation } = view;
      out.push(
        ...jsdoc([operation.summary, operation.description, `${operation.method.toUpperCase()} ${operation.path}`, operation.deprecated ? '@deprecated' : undefined], '  '),
        `  ${signature(view, 'Context<E>')};`,
      );
    }
    out.push('}');
    return out.join('\n');
  });
  const apis = [
    '/** Implementations by tag. An interface left out answers 501 Not Implemented. */',
    'export interface Apis<E extends Env = Env> {',
    ...groups.map((group) => `  ${apiKey(group)}?: ${group.name}Api<E>;`),
    '}',
  ].join('\n');
  const body = interfaces.join('\n\n');
  const types = referencedTypes(body, model, groups);
  const runtime = ['Awaitable', ...(body.includes('FileContent') ? ['FileContent'] : [])];
  return `${GENERATED_NOTICE}

import type { Context, Env } from 'hono';
import type { ${runtime.join(', ')} } from './runtime.js';
${types.length > 0 ? `import type { ${types.join(', ')} } from './models.js';\n` : ''}
${body}

${apis}
`;
}

// ---------------------------------------------------------------- routes.ts

function routeName(name: string, index: number): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `p${index}`;
}

/** Static segments before parameters, so /orders/search is not taken by /orders/{orderId}. */
function compareRoutes(a: OperationView, b: OperationView): number {
  const left = a.operation.path.split('/');
  const right = b.operation.path.split('/');
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const leftParam = left[index]!.includes('{');
    const rightParam = right[index]!.includes('{');
    if (leftParam !== rightParam) return leftParam ? 1 : -1;
  }
  return 0;
}

function operationSpec(group: ApiGroup, view: OperationView): Record<string, unknown> {
  const { operation } = view;
  const names = new Map(view.pathParams.map((parameter, index) => [parameter.name, routeName(parameter.name, index)]));
  const param = (parameter: OperationView['pathParams'][number]) => ({
    name: parameter.name,
    key: paramKey(parameter),
    in: parameter.in,
    ...(parameter.in === 'path' ? { routeName: names.get(parameter.name) } : {}),
    required: parameter.required,
    explode: parameter.explode,
    type: typeSpec(parameter.type),
    ...(parameter.type.default !== undefined && parameter.in !== 'path' ? { default: parameter.type.default } : {}),
  });
  return {
    operationId: operation.id,
    tag: group.tag,
    api: apiKey(group),
    method: operation.method.toUpperCase(),
    path: operation.path,
    routePath: mapPath(operation.path, (name) => `:${names.get(name)}`),
    security: operation.security,
    params: [...view.pathParams, ...view.optionParams].map(param),
    paramsObject: view.paramsName !== undefined,
    ...(view.body ? { body: { kind: view.body.kind, mediaType: view.body.mediaType, required: view.body.required, type: typeSpec(view.body.type) } } : {}),
    response: responseSpec(view.successStatus, view.result),
    ...(view.resultForm
      ? {
          outcomes: view.outcomes.map((outcome) => ({
            ...responseSpec(outcome.status, outcome.result),
            headers: outcome.headers.map((header) => ({ name: header.name, key: header.key, required: header.required, multiple: header.multiple })),
          })),
        }
      : {}),
  };
}

function responseSpec(status: number, result: Content | undefined): Record<string, unknown> {
  return {
    status,
    kind: !result ? 'none' : result.kind === 'binary' ? 'binary' : result.kind === 'text' ? 'text' : 'json',
    ...(result ? { mediaType: result.mediaType } : {}),
  };
}

function routesSource(groups: ApiGroup[]): string {
  const operations = groups.flatMap((group) => group.operations.map((view) => ({ group, view }))).sort((a, b) => compareRoutes(a.view, b.view));
  return `${GENERATED_NOTICE}

import type { Env, Hono } from 'hono';
import type { Apis } from './api.js';
import { mount, type OperationSpec, type RouteOptions } from './runtime.js';
import { SCHEMAS } from './schemas.js';

/** Every operation of the contract: route, parameters, body, response and security requirements. */
export const OPERATIONS: readonly OperationSpec[] = [
${operations.map(({ group, view }) => `  ${JSON.stringify(operationSpec(group, view))},`).join('\n')}
];

/**
 * Registers the operations of the contract on a Hono application (or a sub-application to mount
 * with app.route). Returns the same application.
 */
export function registerRoutes<E extends Env>(app: Hono<E>, apis: Apis<E>, options: RouteOptions<E> = {}): Hono<E> {
  mount(app, OPERATIONS, SCHEMAS, apis as Record<string, object | undefined>, options);
  return app;
}
`;
}

// ---------------------------------------------------------------- packaging

function packageJson(context: GenerateContext<HonoSettings>, typescript: string): string {
  const settings = context.target.profile.settings;
  const manifest = {
    name: (context.target.artifact as { name: string }).name,
    version: npmVersion(context.version),
    description: `Hono server of ${context.model.info.title} ${context.contract.version}.`,
    license: context.license ?? 'UNLICENSED',
    type: 'module',
    sideEffects: false,
    exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' }, './openapi.json': './openapi.json' },
    files: ['dist', 'openapi.json'],
    scripts: {
      build: 'tsc -p tsconfig.json',
      test: 'tsc -p tsconfig.test.json && node --test "build/test/test/**/*.test.js"',
      prepack: 'npm run build',
    },
    peerDependencies: { hono: settings.peer },
    devDependencies: { '@types/node': TYPES_NODE, hono: settings.hono, typescript },
    apifirst: apifirstMetadata(context),
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function readme(context: GenerateContext<HonoSettings>, groups: ApiGroup[]): string {
  const name = (context.target.artifact as { name: string }).name;
  const group = groups[0]!;
  const view = group.operations[0]!;
  return `# ${context.model.info.title} — servidor Hono

Librería generada por apifirst a partir del contrato \`${context.project}\` ${context.contract.version}. **No editar**: los cambios se pierden al regenerar.

- Paquete npm: \`${name}\` ${npmVersion(context.version)}
- Contrato: \`openapi.json\`, el empaquetado de esta versión (\`require.resolve('${name}/openapi.json')\`), para desplegar las rutas que atiende la librería.
- Compatibilidad: Hono ${context.target.profile.settings.peer} (perfil \`${context.target.profile.id}\`), TypeScript ${context.target.language.version}+. ESM. Solo usa la API web estándar, así que sirve para cualquier entorno de Hono; verificada en Node.js.

## Uso

\`\`\`ts
import { Hono } from 'hono';
import { registerRoutes, type ${group.name}Api } from '${name}';

const ${apiKey(group)}: ${group.name}Api = {
  ${view.operation.id}(${operationArgs(view, 'Context').map((arg) => arg.name).join(', ')}) {
    // lógica de negocio
  },
  // ...una función por operación
};

const app = registerRoutes(new Hono(), { ${apiKey(group)} });
export default app;
\`\`\`

- Hay una interfaz por tag (\`${groups.map((candidate) => `${candidate.name}Api`).join('`, `')}\`). Cada operación recibe los parámetros de ruta, el cuerpo, un objeto \`params\` con los de query y cabecera (con sus valores por defecto ya aplicados) y el \`Context\` de Hono.
- Antes de llamar a la implementación se valida la petición contra el contrato. Si no lo cumple, responde 400 con \`application/problem+json\` y la lista de errores (\`onInvalidRequest\` cambia el formato).
- El valor devuelto se escribe con el estado y el media type del contrato. Las descargas devuelven \`FileContent\` (\`content\`, \`filename\`, \`contentType\`).
- Lo que la implementación fija en el contexto (\`c.header()\`, \`setCookie(c, …)\` de \`hono/cookie\`) llega al cliente, también en las respuestas que escribe la librería (400 y 501). La \`Content-Type\` la fija el contrato; en las descargas se cambia con \`FileContent.contentType\`.
- Para otro estado, lanza \`HTTPException\` de \`hono/http-exception\`, por ejemplo \`throw new HTTPException(404, { res: problem(c, 404, 'Not Found') })\`. \`problem(c, …)\` conserva lo fijado en el contexto; \`problem(…)\` sin contexto, no.
- Una interfaz que no se pasa a \`registerRoutes\` responde 501.
- Autenticar y autorizar es tarea de la aplicación. \`beforeOperation(c, operation)\` recibe los requisitos de seguridad de cada operación (\`operation.security\`) y puede responder antes de leer la petición.
- En los cuerpos, \`prop?: T\` es opcional, \`prop: T | null\` admite null y \`prop?: T | null\` distingue ausente (\`!('prop' in body)\`) de null.
- \`OPERATIONS\` describe todas las operaciones y \`validate(schema, valor)\` valida cualquier valor contra un esquema del contrato.
`;
}

// ---------------------------------------------------------------- tests

/** True when a schema contains a file somewhere, so it has no JSON sample (multipart bodies). */
function holdsBinary(model: ApiModel, name: string, visiting: string[] = []): boolean {
  const schema = model.schemas[name];
  if (!schema || visiting.includes(name)) return false;
  const inUse = (use: TypeUse): boolean => {
    const { type } = use;
    if (type.kind === 'binary') return true;
    if (type.kind === 'array') return inUse(type.items);
    if (type.kind === 'map') return inUse(type.values);
    return type.kind === 'ref' && holdsBinary(model, type.name, [...visiting, name]);
  };
  if (schema.kind === 'object') return schema.properties.some((property) => inUse(property.type));
  if (schema.kind === 'union') return schema.variants.some((variant) => holdsBinary(model, variant, [...visiting, name]));
  return false;
}

function serverTests(model: ApiModel, groups: ApiGroup[]): string {
  const tests: string[] = [];
  const sample = (use: TypeUse, hint?: string) => sampleOf(model, use, 'full', hint);

  /** URL, method and init of a request carrying the samples of every parameter and the body. */
  const request = (view: OperationView, overrides: { body?: string; query?: Record<string, string> } = {}): string => {
    const { operation } = view;
    const path = mapPath(operation.path, (name) => encodeURIComponent(sampleStrings(model, view.pathParams.find((candidate) => candidate.name === name)!)[0] ?? ''));
    const query = view.queryParams
      .flatMap((parameter) => {
        const values = overrides.query?.[parameter.name] !== undefined ? [overrides.query[parameter.name]!] : sampleStrings(model, parameter);
        return parameter.explode ? values.map((value) => `${encodeURIComponent(parameter.name)}=${encodeURIComponent(value)}`) : [`${encodeURIComponent(parameter.name)}=${values.map(encodeURIComponent).join(',')}`];
      })
      .join('&');
    const headers: Record<string, string> = {};
    for (const parameter of view.headerParams) headers[parameter.name] = sampleStrings(model, parameter).join(',');
    let body: string | undefined;
    if (view.body?.kind === 'multipart' || view.body?.kind === 'form') {
      body = 'data';
    } else if (view.body) {
      headers['Content-Type'] = view.body.mediaType;
      body = JSON.stringify(overrides.body ?? (view.body.kind === 'json' ? compactJson(sample(view.body.type)) : view.body.kind === 'text' ? 'sample' : 'sample-content'));
    }
    const init = [`method: ${JSON.stringify(operation.method.toUpperCase())}`, ...(Object.keys(headers).length > 0 ? [`headers: ${JSON.stringify(headers)}`] : []), ...(body ? [`body: ${body}`] : [])];
    return `app.request(${JSON.stringify(`${path}${query ? `?${query}` : ''}`)}, { ${init.join(', ')} })`;
  };

  const bodyLiteral = (content: Content | undefined): string | undefined => {
    if (content?.kind === 'json') return compactJson(sample(content.type));
    if (content?.kind === 'binary') return "{ content: 'sample-content', filename: 'sample.bin' }";
    if (content?.kind === 'text') return "'sample'";
    return undefined;
  };
  const headerSample = (header: HeaderView): unknown => sample(header.type, header.name);
  /** A typed result for one success response, with sample body and headers. */
  const outcomeLiteral = (outcome: OutcomeView, withHeaders = true): string => {
    const members = [`status: ${outcome.status}`];
    const body = bodyLiteral(outcome.result);
    if (body !== undefined) members.push(`body: ${body}`);
    if (withHeaders && outcome.headers.length > 0) members.push(`headers: ${compactJson(Object.fromEntries(outcome.headers.map((header) => [header.key, headerSample(header)])))}`);
    return `{ ${members.join(', ')} }`;
  };
  const resultLiteral = (view: OperationView): string | undefined => (view.resultForm ? outcomeLiteral(view.outcomes[0]!) : bodyLiteral(view.result));
  /** Assertions on the response for a success response: status, headers and body. */
  const responseAssertions = (status: number, result: Content | undefined, headers: HeaderView[]): string[] => {
    const lines = [`  assert.equal(response.status, ${status}, await response.clone().text());`];
    for (const header of headers) {
      const value = headerSample(header);
      if (Array.isArray(value) && header.name.toLowerCase() === 'set-cookie') lines.push(`  assert.deepEqual(response.headers.getSetCookie(), ${compactJson(value.map(String))});`);
      else lines.push(`  assert.equal(response.headers.get(${JSON.stringify(header.name)}), ${JSON.stringify(Array.isArray(value) ? value.map(String).join(', ') : String(value))});`);
    }
    if (result?.kind === 'json') lines.push(`  assert.equal(response.headers.get('Content-Type'), ${JSON.stringify(result.mediaType)});`, `  assert.deepEqual(await response.json(), ${compactJson(sample(result.type))});`);
    else if (result?.kind === 'binary') lines.push("  assert.equal(await response.text(), 'sample-content');", "  assert.match(response.headers.get('Content-Disposition') ?? '', /sample\\.bin/);");
    else if (result?.kind === 'text') lines.push("  assert.equal(await response.text(), 'sample');");
    else lines.push("  assert.equal(await response.text(), '');");
    return lines;
  };
  /** Statements that build the multipart or form body of a request (the "data" variable). */
  const formLines = (view: OperationView): string[] => {
    const form = view.body?.kind === 'multipart' || view.body?.kind === 'form' ? objectSchema(model, view.body.type.type) : undefined;
    if (!form) return [];
    return [
      '  const data = new FormData();',
      ...form.properties.map((property) =>
        property.type.type.kind === 'binary'
          ? `  data.append(${JSON.stringify(property.name)}, new File(['sample-content'], 'sample.txt', { type: 'text/plain' }));`
          : `  data.append(${JSON.stringify(property.name)}, ${JSON.stringify(String(sample(property.type, property.name)))});`,
      ),
    ];
  };

  for (const group of groups) {
    for (const view of group.operations) {
      const { operation } = view;
      const result = resultLiteral(view);
      const form = view.body?.kind === 'multipart' || view.body?.kind === 'form' ? objectSchema(model, view.body.type.type) : undefined;
      const lines = [`test('${group.name}Api.${operation.id}', async () => {`, `  reset(${result !== undefined ? `${JSON.stringify(operation.id)}, ${result}` : ''});`, ...formLines(view)];
      lines.push(`  const response = await ${request(view)};`, '', ...responseAssertions(view.successStatus, view.result, view.resultForm ? view.outcomes[0]!.headers : []));

      const received = `received(${JSON.stringify(operation.id)})`;
      lines.push(`  const args = ${received};`);
      let index = 0;
      for (const parameter of view.pathParams) lines.push(`  assert.deepEqual(args[${index++}], ${sampleLiteral(model, parameter.type, parameter.name)});`);
      if (view.body?.kind === 'json') lines.push(`  assert.deepEqual(args[${index++}], ${compactJson(sample(view.body.type))});`);
      else if (form) {
        lines.push(`  const body = args[${index++}] as Record<string, unknown>;`);
        for (const property of form.properties) {
          if (property.type.type.kind === 'binary') lines.push(`  assert.ok(body[${JSON.stringify(property.name)}] instanceof Blob);`, `  assert.equal(await (body[${JSON.stringify(property.name)}] as File).text(), 'sample-content');`, `  assert.equal((body[${JSON.stringify(property.name)}] as File).name, 'sample.txt');`);
          else lines.push(`  assert.deepEqual(body[${JSON.stringify(property.name)}], ${JSON.stringify(sample(property.type, property.name))});`);
        }
      } else if (view.body?.kind === 'binary') lines.push(`  assert.equal(await (args[${index++}] as Blob).text(), 'sample-content');`);
      else if (view.body?.kind === 'text') lines.push(`  assert.equal(args[${index++}], 'sample');`);
      if (view.paramsName) {
        const params = Object.fromEntries(view.optionParams.map((parameter) => [paramKey(parameter), sample(parameter.type, parameter.name)]));
        lines.push(`  assert.deepEqual(args[${index++}], ${compactJson(params)});`);
      }
      lines.push(`  assert.equal(args.length, ${index});`, '});');
      tests.push(lines.join('\n'));

      // --- the contract's rules are enforced before the business logic runs
      const schema = view.body?.kind === 'json' ? objectSchema(model, view.body.type.type) : undefined;
      const negative = (title: string, call: string, field: string) => {
        tests.push(
          [
            `test('${group.name}Api.${operation.id}: ${title}', async () => {`,
            '  reset();',
            `  const response = await ${call};`,
            '',
            '  assert.equal(response.status, 400);',
            "  assert.equal(response.headers.get('Content-Type'), 'application/problem+json');",
            `  assert.ok(((await response.json()) as { errors: Violation[] }).errors.some((error) => error.field === ${JSON.stringify(field)}));`,
            `  assert.equal(calls.has(${JSON.stringify(operation.id)}), false, 'the implementation is not called');`,
            '});',
          ].join('\n'),
        );
      };
      const required = schema?.properties.find((property) => property.required && !property.type.nullable && property.name !== schema.discriminator?.propertyName);
      if (schema && required) negative('a body without its required properties is rejected', request(view, { body: '{}' }), required.name);
      const strict = schema?.properties.find((property) => !property.required && !property.type.nullable && property.type.type.kind !== 'any' && property.name !== schema.discriminator?.propertyName);
      if (schema && strict) negative(`"${strict.name}" may be omitted but not set to null`, request(view, { body: compactJson({ ...sampleObject(model, schema.name, 'full'), [strict.name]: null }) }), strict.name);
      const bounded = view.queryParams.find((parameter) => parameter.type.type.kind === 'integer' && parameter.type.constraints.maximum !== undefined);
      if (bounded) negative(`"${bounded.name}" above its maximum is rejected`, request(view, { query: { [bounded.name]: String(bounded.type.constraints.maximum! + 1) } }), bounded.name);

      const triState = schema?.properties.find(isTriState);
      if (schema && triState && !schema.properties.some((property) => property.required && !property.type.nullable)) {
        const position = view.pathParams.length;
        tests.push(
          [
            `test('${group.name}Api.${operation.id} keeps an explicit null apart from an absent property', async () => {`,
            `  reset(${result !== undefined ? `${JSON.stringify(operation.id)}, ${result}` : ''});`,
            `  assert.equal((await ${request(view, { body: compactJson({ [triState.name]: null }) })}).status, ${view.successStatus});`,
            `  assert.deepEqual(${received}[${position}], ${compactJson({ [triState.name]: null })});`,
            '',
            `  assert.equal((await ${request(view, { body: '{}' })}).status, ${view.successStatus});`,
            `  assert.equal(${JSON.stringify(triState.name)} in (${received}[${position}] as object), false);`,
            '});',
          ].join('\n'),
        );
      }
    }
  }

  // --- typed results: every success response, and the two ways of breaking the contract
  const resultViews = groups.flatMap((group) => group.operations.filter((view) => view.resultForm).map((view) => ({ group, view })));
  for (const { group, view } of resultViews) {
    for (const outcome of view.outcomes.slice(1)) {
      tests.push(
        [
          `test('${group.name}Api.${view.operation.id} answers ${outcome.status}', async () => {`,
          `  reset(${JSON.stringify(view.operation.id)}, ${outcomeLiteral(outcome)});`,
          ...formLines(view),
          `  const response = await ${request(view)};`,
          '',
          ...responseAssertions(outcome.status, outcome.result, outcome.headers),
          '});',
        ].join('\n'),
      );
    }
  }
  const breached = resultViews[0];
  if (breached) {
    const { group, view } = breached;
    const withRequired = view.outcomes.find((outcome) => outcome.headers.some((header) => header.required));
    tests.push(
      [
        `test('${group.name}Api.${view.operation.id}: a result that breaks the contract answers 500', async () => {`,
        `  reset(${JSON.stringify(view.operation.id)}, { status: 599 });`,
        ...formLines(view),
        `  const undeclared = await ${request(view)};`,
        '  assert.equal(undeclared.status, 500);',
        "  assert.equal(undeclared.headers.get('Content-Type'), 'application/problem+json');",
        "  assert.match(((await undeclared.json()) as { detail: string }).detail, /status 599/);",
        ...(withRequired
          ? [
              '',
              `  reset(${JSON.stringify(view.operation.id)}, ${outcomeLiteral(withRequired, false)});`,
              `  const missing = await ${request(view)};`,
              '  assert.equal(missing.status, 500);',
              `  assert.match(((await missing.json()) as { detail: string }).detail, /required header ${withRequired.headers.find((header) => header.required)!.name}/);`,
            ]
          : []),
        '});',
      ].join('\n'),
    );
  }

  // --- what the implementation sets on the Hono context reaches the client
  const plain = groups.flatMap((group) => group.operations.map((view) => ({ group, view }))).filter(({ view }) => view.body?.kind !== 'multipart' && view.body?.kind !== 'form');
  const contextCases = [plain.find(({ view }) => view.result?.kind === 'json'), plain.find(({ view }) => !view.result)].filter((entry) => entry !== undefined);
  for (const { group, view } of contextCases) {
    const result = resultLiteral(view);
    const contentType = view.result ? JSON.stringify(view.result.mediaType) : 'null';
    tests.push(
      [
        `test('${group.name}Api.${view.operation.id}: headers and cookies set on the context reach the client', async () => {`,
        '  const traced = registerRoutes(new Hono(), {',
        '    ...apis,',
        `    ${apiKey(group)}: new Proxy({}, {`,
        '      get: (_target, name) => (...args: unknown[]) => {',
        '        const c = args[args.length - 1] as Context;',
        "        c.header('X-Trace', 'abc');",
        "        c.header('Content-Type', 'text/x-not-the-contract');",
        "        setCookie(c, 'first', '1');",
        "        setCookie(c, 'second', '2');",
        '        return results.get(String(name));',
        '      },',
        `    }) as ${group.name}Api,`,
        '  });',
        `  reset(${result !== undefined ? `${JSON.stringify(view.operation.id)}, ${result}` : ''});`,
        `  const response = await traced.${request(view).replace(/^app\./, '')};`,
        '',
        `  assert.equal(response.status, ${view.successStatus}, await response.clone().text());`,
        "  assert.equal(response.headers.get('X-Trace'), 'abc');",
        "  assert.deepEqual(response.headers.getSetCookie(), ['first=1; Path=/', 'second=2; Path=/']);",
        `  assert.equal(response.headers.get('Content-Type'), ${contentType}, 'the media type of the contract prevails');`,
        '});',
      ].join('\n'),
    );
  }

  const first = groups[0]!.operations[0]!;
  const firstPath = JSON.stringify(mapPath(first.operation.path, (name) => encodeURIComponent(sampleStrings(model, first.pathParams.find((candidate) => candidate.name === name)!)[0] ?? '')));
  const jsonBody = plain.find(({ view }) => view.body?.kind === 'json');
  tests.push(
    [
      "test('headers set in beforeOperation reach the responses written by the library', async () => {",
      "  const options: RouteOptions = { beforeOperation: (c) => void c.header('X-Trace', 'abc') };",
      `  const unimplemented = await registerRoutes(new Hono(), {}, options).request(${firstPath}, { method: ${JSON.stringify(first.operation.method.toUpperCase())} });`,
      '  assert.equal(unimplemented.status, 501);',
      "  assert.equal(unimplemented.headers.get('X-Trace'), 'abc');",
      ...(jsonBody
        ? [
            '',
            '  reset();',
            `  const invalid = await registerRoutes(new Hono(), apis, options).${request(jsonBody.view, { body: '{' }).replace(/^app\./, '')};`,
            '  assert.equal(invalid.status, 400);',
            "  assert.equal(invalid.headers.get('X-Trace'), 'abc');",
          ]
        : []),
      '',
      "  const denied = registerRoutes(new Hono(), apis, { beforeOperation: (c) => (c.header('X-Trace', 'abc'), problem(c, 401, 'Unauthorized')) });",
      `  const response = await denied.request(${firstPath}, { method: ${JSON.stringify(first.operation.method.toUpperCase())} });`,
      '  assert.equal(response.status, 401);',
      "  assert.equal(response.headers.get('Content-Type'), 'application/problem+json');",
      "  assert.equal(response.headers.get('X-Trace'), 'abc', 'problem(c, ...) keeps what was set on the context');",
      '});',
    ].join('\n'),
  );

  tests.push(
    `test('an interface without implementation answers 501', async () => {
  const empty = registerRoutes(new Hono(), {});
  const response = await empty.request(${firstPath}, { method: ${JSON.stringify(first.operation.method.toUpperCase())} });
  assert.equal(response.status, 501);
  assert.equal(response.headers.get('Content-Type'), 'application/problem+json');
});`,
  );
  const secured = groups.flatMap((group) => group.operations).find((view) => view.operation.security.length > 0);
  if (secured) {
    tests.push(
      `test('beforeOperation sees the security requirements and may answer first', async () => {
  const seen: OperationInfo[] = [];
  const guarded = registerRoutes(new Hono(), apis, {
    beforeOperation: (_c, operation) => {
      seen.push(operation);
      return operation.security.length > 0 ? new Response(null, { status: 401 }) : undefined;
    },
  });
  reset();
  const response = await guarded.${request(secured).replace(/^app\./, '')};
  assert.equal(response.status, 401);
  assert.equal(seen[0]?.operationId, ${JSON.stringify(secured.operation.id)});
  assert.deepEqual(seen[0]?.security, ${compactJson(secured.operation.security)});
  assert.equal(calls.size, 0);
});`,
    );
  }
  tests.push(
    `test('the samples of every schema satisfy the contract', () => {
${Object.keys(model.schemas)
  .filter((name) => !holdsBinary(model, name))
  .flatMap((name) => (['full', 'minimal', 'nulls'] as const).map((mode) => `  assert.deepEqual(validate(${JSON.stringify(name)}, ${compactJson(sampleOf(model, { type: { kind: 'ref', name }, nullable: false, constraints: {} }, mode))}), [], ${JSON.stringify(`${name} (${mode})`)});`))
  .join('\n')}
});`,
  );

  const body = tests.join('\n\n');
  return `${GENERATED_NOTICE}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Hono, type Context } from 'hono';
import { setCookie } from 'hono/cookie';
import { problem, registerRoutes, validate, type Apis, type OperationInfo, type RouteOptions, type Violation${groups.map((group) => `, type ${group.name}Api`).join('')} } from '../src/index.js';

/** Arguments received by each operation (without the Hono context) and the results to answer with. */
const calls = new Map<string, unknown[]>();
const results = new Map<string, unknown>();

function reset(operationId?: string, result?: unknown): void {
  calls.clear();
  results.clear();
  if (operationId !== undefined) results.set(operationId, result);
}

function received(operationId: string): unknown[] {
  const args = calls.get(operationId);
  assert.ok(args, operationId + ' was not called');
  return args;
}

/** An implementation of an API interface that records its calls. */
function recorder<T>(): T {
  return new Proxy({}, {
    get: (_target, name) => (...args: unknown[]) => {
      calls.set(String(name), args.slice(0, -1));
      return results.get(String(name));
    },
  }) as T;
}

const apis: Apis = { ${groups.map((group) => `${apiKey(group)}: recorder<${group.name}Api>()`).join(', ')} };
const app = registerRoutes(new Hono(), apis);

${body}
`;
}

// ---------------------------------------------------------------- generator

function generate(context: GenerateContext<HonoSettings>): void {
  const { model } = context;
  const groups = apiGroups(model);
  const typescript = typescriptVersion(context.target.language.version);
  const version = npmVersion(context.version);

  context.write('src/models.ts', modelsSource(model, groups, true));
  context.write('src/runtime.ts', RUNTIME_SOURCE);
  context.write('src/validation.ts', VALIDATION_SOURCE);
  context.write('src/schemas.ts', schemasSource(model, Object.keys(model.schemas)));
  context.write('src/api.ts', apiSource(model, groups));
  context.write('src/routes.ts', routesSource(groups));
  writeEvents(context, true, 'present');
  context.write('src/info.ts', apiInfoSource(context, version));
  context.write(
    'src/index.ts',
    `${GENERATED_NOTICE}\n\nexport * from './api.js';\n${model.events.length > 0 ? "export * from './events.js';\n" : ''}export * from './info.js';\nexport * from './models.js';\nexport * from './routes.js';\nexport { problem, type Awaitable, type FileContent, type OperationInfo, type RouteOptions } from './runtime.js';\nexport type { Violation } from './validation.js';\nexport { SCHEMAS, validate, type SchemaName } from './schemas.js';\n`,
  );
  context.write('package.json', packageJson(context, typescript));
  context.write('openapi.json', context.contract.openapi);
  context.write('tsconfig.json', TSCONFIG);
  context.write('tsconfig.test.json', TSCONFIG_TEST);
  context.write('README.md', readme(context, groups));
  context.write('test/server.test.ts', serverTests(model, groups));
  if (model.events.length > 0) context.write('test/events.test.ts', eventTests(model, true, '../src/index.js'));

  declareModelSymbols(context);
  for (const group of groups) {
    for (const view of group.operations) {
      context.symbol(`api:${group.name}.${view.operation.id}`, signature(view, 'Context'));
      declareResultSymbols(context, view, true);
      for (const parameter of view.optionParams) {
        context.symbol(`params:${view.paramsName}.${parameter.name}`, `${paramKey(parameter)}${optionalParam(parameter, true) ? '?' : ''}: ${tsBaseType(parameter.type)}`);
      }
    }
    context.symbol(`apis:${apiKey(group)}`, `${group.name}Api`);
  }
  declareEventSymbols(context, true);
  context.symbol('requires:hono', context.target.profile.settings.peer);
  context.artifact({
    ecosystem: 'npm',
    coordinates: { name: (context.target.artifact as { name: string }).name },
    version,
    toolchain: { node: NODE_VERSION, typescript },
    // A package, not a site: what ci-cd packs and publishes.
    env: { CICD_PACKAGE_KIND: 'library' },
  });
}

export const honoServer: Generator<HonoSettings> = {
  id: 'typescript-hono-server',
  kind: 'server',
  language: 'typescript',
  description: 'Hono server: one interface per tag to implement, routes with request validation against the contract, and an event publisher.',
  features: ['events'],
  profiles: [
    {
      id: 'hono4',
      description: 'Hono 4 (web-standard APIs only; verified on Node.js)',
      language: '>=5.5 <7.2',
      framework: { name: 'hono', versions: '>=4 <5' },
      settings: { hono: '4.13.23', peer: '^4.13.0' },
    },
  ],
  artifactSchema: NPM_ARTIFACT_SCHEMA,
  optionsSchema: { type: 'object', additionalProperties: false },
  generate,
};

