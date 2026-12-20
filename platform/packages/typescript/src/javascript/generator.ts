import {
  apiGroups,
  camelCase,
  compactJson,
  fail,
  npmVersion,
  pascalCase,
  type ApiGroup,
  type ApiModel,
  type GenerateContext,
  type Generator,
  type OperationView,
} from '@api-first/core/sdk';
import { clientTestCases, sampleArguments } from '../common/client-tests.js';
import { declareEventSymbols, eventTests } from '../common/events.js';
import {
  GENERATED_NOTICE,
  NPM_ARTIFACT_SCHEMA,
  apifirstMetadata,
  declareApiSymbols,
  declareModelSymbols,
  enumKey,
  jsdoc,
  operationSpec,
  tsKey,
  tsTypeName,
  typescriptVersion,
  warnBrowserRedirects,
} from '../common/ts.js';
import { operationDocs, declarationsSource } from './declarations.js';
import { block, clientRuntime, eventsRuntime, validationRuntime } from './runtime.js';
import { NODE_VERSION } from '../common/toolchain.js';

/**
 * JavaScript client: one UMD file in ECMAScript 2017 without dependencies, for pages and WebViews
 * without a bundler (a <script> defines a global), CommonJS, AMD and bundlers. Same API as the
 * TypeScript clients (one class per tag, one method per operation, promises over fetch, ApiError,
 * credentials per security scheme, events) plus a request timeout, with a .d.ts for editors.
 */

interface JavaScriptSettings {
  /** ECMAScript edition the library is written in: the tests parse it with acorn at that version. */
  ecmaVersion: number;
  acorn: string;
  /** TypeScript that checks the .d.ts of the library. */
  typescript: string;
}

interface JavaScriptArtifact {
  name: string;
  /** Global a <script> defines; derived from the package name when omitted. */
  global?: string;
}

const ARTIFACT_SCHEMA = {
  ...NPM_ARTIFACT_SCHEMA,
  properties: {
    ...NPM_ARTIFACT_SCHEMA.properties,
    global: { description: 'Global variable a <script> defines (default: the package name in PascalCase).', type: 'string', pattern: '^[A-Za-z_$][A-Za-z0-9_$]*$' },
  },
};

/** Globals of browsers, Node.js and module loaders the library must not replace. */
const RESERVED_GLOBALS = new Set(
  'Array Blob Boolean Date Error FormData Headers JSON Map Math Number Object Promise Reflect RegExp Request Response Set String Symbol URL URLSearchParams AbortController document define exports fetch globalThis module navigator require self window'.split(' '),
);

const RESERVED_WORDS = new Set('break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof let new null return static super switch this throw true try typeof var void while with yield await'.split(' '));

/** Names the runtime of the library exports; a schema with one of them would collide. */
const RUNTIME_NAMES = ['ApiClient', 'ApiClientConfig', 'ApiError', 'TimeoutError', 'RequestOptions', 'RequestSpec', 'OutcomeSpec', 'Credential', 'API_INFO'];

function artifactOf(context: GenerateContext): JavaScriptArtifact {
  return context.target.artifact as unknown as JavaScriptArtifact;
}

/** Base name of the library files: the package name without its scope. */
function fileName(artifact: JavaScriptArtifact): string {
  return artifact.name.replace(/^@[^/]+\//, '');
}

function globalName(artifact: JavaScriptArtifact): string {
  const name = artifact.global ?? pascalCase(fileName(artifact));
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) || RESERVED_WORDS.has(name)) fail(`"${name}" is not a valid name for the global of the library; set artifact.global.`);
  if (RESERVED_GLOBALS.has(name)) fail(`The global "${name}" would replace a global of the platform; set artifact.global to another name.`);
  return name;
}

function checkCollisions(model: ApiModel, groups: ApiGroup[]): void {
  const taken = new Set([...RUNTIME_NAMES, ...groups.map((group) => `${group.name}Api`)]);
  for (const schema of Object.keys(model.schemas)) {
    if (taken.has(tsTypeName(schema))) fail(`Schema name "${schema}" collides with a declaration of the JavaScript client; rename the schema.`, { schema });
  }
}

// ---------------------------------------------------------------- library

function enumsSource(model: ApiModel): string[] {
  return Object.values(model.schemas).flatMap((schema) => {
    if (schema.kind !== 'enum') return [];
    return [[...jsdoc([schema.description]), `const ${tsTypeName(schema.name)} = Object.freeze({`, ...schema.values.map((value) => `  ${enumKey(value)}: ${JSON.stringify(value)},`), '});'].join('\n')];
  });
}

function methodSource(view: OperationView, model: ApiModel): string {
  const { args, spec, result } = operationSpec(view, model);
  const params = [...args.map((arg) => `@param {${arg.type}} ${arg.optional ? `[${arg.name}]` : arg.name}`), '@param {RequestOptions} [options] signal, headers and timeout of this call', `@returns {Promise<${result}>}`];
  // Path parameters come first; a required body or params object follows them.
  const checks = args
    .filter((arg, index) => index < view.pathParams.length || ((arg.name === 'body' || arg.name === 'params') && !arg.optional))
    .map((arg) => `    required(${JSON.stringify(view.operation.id)}, ${JSON.stringify(arg.name)}, ${arg.name});`);
  const parameters = [...args.map((arg) => (arg.name === 'params' && arg.optional ? 'params = {}' : arg.name)), 'options'];
  return [
    ...operationDocs(view, '  ', params),
    `  async ${view.operation.id}(${parameters.join(', ')}) {`,
    ...checks,
    '    return this.client.request(',
    '      {',
    ...spec.map((line) => `        ${line}`),
    '      },',
    '      options,',
    '    );',
    '  }',
  ].join('\n');
}

function apiSource(model: ApiModel, groups: ApiGroup[]): string[] {
  return groups.map((group) => {
    const methods = group.operations.map((view) => methodSource(view, model));
    return [...jsdoc([group.description, `Client of the "${group.tag}" operations.`]), `class ${group.name}Api {`, '  /** @param {ApiClient} client */', '  constructor(client) {', '    this.client = client;', '  }', '', methods.join('\n\n'), '}'].join('\n');
  });
}

function infoSource(context: GenerateContext, artifactVersion: string): string {
  const metadata = apifirstMetadata(context);
  return `/** Identity of this generated library: the contract it implements and what generated it. */
const API_INFO = Object.freeze({
  contract: ${JSON.stringify(metadata.contract)},
  contractTitle: ${JSON.stringify(context.model.info.title)},
  contractVersion: ${JSON.stringify(metadata.contractVersion)},
  contractDigest: ${JSON.stringify(metadata.contractDigest)},
  artifactVersion: ${JSON.stringify(artifactVersion)},
  generator: ${JSON.stringify(metadata.generator)},
});`;
}

/** Names the library exports, in order. */
function exportNames(model: ApiModel, groups: ApiGroup[]): string[] {
  const enums = Object.values(model.schemas).filter((schema) => schema.kind === 'enum').map((schema) => tsTypeName(schema.name));
  const events = model.events.length > 0 ? ['EVENTS', 'EventDispatcher', 'InvalidEventError', 'UnknownEventError'] : [];
  return ['ApiClient', 'ApiError', 'TimeoutError', ...groups.map((group) => `${group.name}Api`), ...enums, ...events, 'API_INFO'];
}

function section(title: string, body: string): string {
  return `// ${'-'.repeat(64)} ${title}\n\n${body}`;
}

function indent(source: string): string {
  return source
    .split('\n')
    .map((line) => (line === '' ? '' : `  ${line}`))
    .join('\n');
}

function librarySource(context: GenerateContext, groups: ApiGroup[], global: string, file: string, version: string): string {
  const { model } = context;
  const enums = enumsSource(model);
  const sections = [
    section('runtime', clientRuntime(model)),
    ...(enums.length > 0 ? [section('models', enums.join('\n\n'))] : []),
    section('api', apiSource(model, groups).join('\n\n')),
    ...(model.events.length > 0 ? [section('validation', validationRuntime(model)), section('events', eventsRuntime(model))] : []),
    section('info', infoSource(context, version)),
  ];
  const names = exportNames(model, groups);
  const factory = [`'use strict';`, '', ...sections.flatMap((part) => [part, '']), `return {\n${names.map((name) => `  ${name}: ${name},`).join('\n')}\n};`].join('\n');
  return `${GENERATED_NOTICE}
${block([
  `${model.info.title} ${context.contract.version}: JavaScript client generated by apifirst (${artifactOf(context).name} ${version}).`,
  '',
  `UMD module in ECMAScript 2017 without dependencies. A <script> without a module loader defines the`,
  `global ${global}; CommonJS (require) and AMD (define) get the same object as a module. Types: ${file}.d.ts.`,
])}
(function (root, factory) {
  if (typeof define === 'function' && define.amd) define([], factory);
  else if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.${global} = factory();
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this, function () {
${indent(factory)}
});
`;
}

// ---------------------------------------------------------------- packaging

function packageJson(context: GenerateContext<JavaScriptSettings>, file: string): string {
  const settings = context.target.profile.settings;
  const manifest = {
    name: artifactOf(context).name,
    version: npmVersion(context.version),
    description: `JavaScript client of ${context.model.info.title} ${context.contract.version} (UMD, ECMAScript 2017, no dependencies).`,
    license: context.license ?? 'UNLICENSED',
    type: 'commonjs',
    main: `dist/${file}.js`,
    browser: `dist/${file}.js`,
    types: `dist/${file}.d.ts`,
    files: ['dist'],
    scripts: {
      test: 'tsc -p tsconfig.json && node --test "test/**/*.test.js"',
    },
    devDependencies: {
      acorn: settings.acorn,
      typescript: settings.typescript,
    },
    apifirst: apifirstMetadata(context),
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** Checks the declarations alone: no types of Node.js, the DOM of browsers. */
function tsconfig(file: string): string {
  return `${JSON.stringify(
    {
      compilerOptions: { target: 'ES2017', lib: ['ES2017', 'DOM'], module: 'NodeNext', moduleResolution: 'NodeNext', types: [], strict: true, noEmit: true, skipLibCheck: false },
      files: [`dist/${file}.d.ts`],
    },
    null,
    2,
  )}\n`;
}

function readme(context: GenerateContext, groups: ApiGroup[], global: string, file: string): string {
  const name = artifactOf(context).name;
  const scheme = Object.values(context.model.securitySchemes)[0];
  const group = groups[0];
  const view = group?.operations.find((candidate) => candidate.operation.method === 'get') ?? group?.operations[0];
  const call = view ? `new ${global}.${group!.name}Api(client).${view.operation.id}(${sampleArguments(context.model, view).join(', ')})` : 'Promise.resolve()';
  const credentials = scheme ? `,\n  credentials: { ${tsKey(scheme.name)}: function () { return session.token; } }` : '';
  return `# ${context.model.info.title} — cliente JavaScript

Librería generada por apifirst a partir del contrato \`${context.project}\` ${context.contract.version}. **No editar**: los cambios se pierden al regenerar.

- Paquete npm: \`${name}\` ${npmVersion(context.version)}
- Un único fichero, \`dist/${file}.js\`: UMD en ECMAScript 2017 sin dependencias (perfil \`${context.target.profile.id}\`). Necesita \`fetch\` (navegadores, WebViews de Android e iOS, Node.js 18+); el timeout usa \`AbortController\` si existe.
- Tipos para el editor en \`dist/${file}.d.ts\`.

## Uso con \`<script>\` (sin bundler: páginas, Cordova, Capacitor)

Copia \`dist/${file}.js\` (y, si quieres autocompletado, \`dist/${file}.d.ts\`) a la carpeta de librerías de la aplicación y cárgalo antes que tu código. Define la variable global \`${global}\`:

\`\`\`html
<script src="libs/${file}/${file}.js"></script>
\`\`\`

\`\`\`js
var client = new ${global}.ApiClient({
  baseUrl: '${context.model.servers[0]?.url ?? 'https://api.example.com'}',
  timeout: 30000${credentials}
});

${call}
  .then(function (result) { /* ... */ })
  .catch(function (error) {
    if (error instanceof ${global}.ApiError) { /* error.status, error.body (modelo de error del contrato) */ }
    else if (error instanceof ${global}.TimeoutError) { /* error.timeout */ }
  });
\`\`\`

En un proyecto Cordova, un script de \`package.json\` puede copiar la librería a \`www/\` tras instalarla:

\`\`\`json
"scripts": {
  "postinstall": "node -e \\"const fs=require('fs');fs.mkdirSync('www/libs/${file}',{recursive:true});for(const f of ['${file}.js','${file}.d.ts'])fs.copyFileSync(require.resolve('${name}/dist/'+f),'www/libs/${file}/'+f)\\""
}
\`\`\`

Para que el editor use los tipos con el global, añade un \`jsconfig.json\` que incluya \`www/**/*\` (el \`.d.ts\` declara \`${global}\` con \`export as namespace\`).

## Uso como módulo

\`\`\`js
const { ApiClient${group ? `, ${group.name}Api` : ''} } = require('${name}');   // CommonJS; también AMD y bundlers (import)
\`\`\`

## API

- \`ApiClient\`: \`baseUrl\`, \`credentials\` por esquema de seguridad (texto o función que lo devuelve, o una promesa: se llama en cada petición), \`headers\`, \`timeout\` (ms) y \`fetch\`.
- Una clase por tag (\`${group?.name ?? 'Tag'}Api\`...), un método por operación con el \`operationId\` como nombre: parámetros de path, cuerpo, objeto de parámetros de query y cabecera y, al final, \`{ signal, headers, timeout }\` de esa llamada. Devuelven promesas.
- Errores: \`ApiError\` (\`status\`, \`headers\`, \`body\`) para respuestas de error, \`TimeoutError\` cuando vence el timeout y \`TypeError\` si falta un argumento obligatorio.
- Los enums del contrato son objetos congelados (\`${global}.NombreEnum.Valor\`); \`API_INFO\` identifica la librería.
${context.model.events.length > 0 ? '- Eventos: `EVENTS` y `EventDispatcher`, que valida cada payload contra el contrato y llama al método del manejador (`InvalidEventError`, `UnknownEventError`).\n' : ''}`;
}

// ---------------------------------------------------------------- tests

function clientTests(model: ApiModel, groups: ApiGroup[], file: string): string {
  const schemes = Object.values(model.securitySchemes);
  const credentials = `{ ${schemes.map((scheme) => `${tsKey(scheme.name)}: ${JSON.stringify(`test-${scheme.name}`)}`).join(', ')} }`;
  const operations = groups.flatMap((group) => group.operations.map((view) => ({ group, view })));
  const tests = clientTestCases(model, groups, true);
  const call = (entry: { group: ApiGroup; view: OperationView }, client: string, extra: string[] = []) => `new ${entry.group.name}Api(${client}).${entry.view.operation.id}(${[...sampleArguments(model, entry.view), ...extra].join(', ')})`;

  const respondLine = (view: OperationView): string => {
    const outcome = view.resultForm ? view.outcomes[0]! : undefined;
    const result = outcome ? outcome.result : view.result;
    return `respond(${outcome ? outcome.status : view.successStatus}, ${result?.kind === 'json' ? "'application/json', 'null'" : 'null, null'});`;
  };

  const first = operations[0];
  if (first) {
    tests.push(`test('a request slower than its timeout is aborted with a TimeoutError', async () => {
  let aborted = false;
  const slow = new ApiClient({ baseUrl: 'http://localhost/base', credentials: ${credentials}, timeout: 20, fetch: hang(() => (aborted = true)) });
  await assert.rejects(${call(first, 'slow')}, (error) => error instanceof TimeoutError && error.timeout === 20);
  assert.ok(aborted, 'the request is aborted');
});

test('the timeout of a call overrides the one of the client', async () => {
  const slow = new ApiClient({ baseUrl: 'http://localhost/base', credentials: ${credentials}, timeout: 5000, fetch: hang() });
  await assert.rejects(${call(first, 'slow', ['{ timeout: 10 }'])}, (error) => error instanceof TimeoutError && error.timeout === 10);
});

test('the signal of the caller still aborts a request that has a timeout', async () => {
  const controller = new AbortController();
  const slow = new ApiClient({ baseUrl: 'http://localhost/base', credentials: ${credentials}, timeout: 5000, fetch: hang() });
  const pending = ${call(first, 'slow', ['{ signal: controller.signal }'])};
  controller.abort();
  await assert.rejects(pending, (error) => !(error instanceof TimeoutError));
});`);
  }

  const secured = operations.find(({ view }) => {
    const names = Object.keys(view.operation.security[0] ?? {});
    return names.length === 1 && view.operation.security.length === 1 && ['bearer', 'header'].includes(headerKind(model, names[0]!) ?? '');
  });
  if (secured) {
    const schemeName = Object.keys(secured.view.operation.security[0]!)[0]!;
    const scheme = model.securitySchemes[schemeName]!;
    const header = scheme.type === 'apiKey' ? scheme.parameterName : 'Authorization';
    const expected = (token: string) => JSON.stringify(scheme.type === 'apiKey' ? token : `Bearer ${token}`);
    tests.push(`test('a credential may be a function, called on every request', async () => {
  let calls = 0;
  const dynamic = new ApiClient({ baseUrl: 'http://localhost/base', credentials: { ${tsKey(schemeName)}: async () => 'token-' + ++calls }, fetch: client.config.fetch });
  ${respondLine(secured.view)}
  await ${call(secured, 'dynamic')};
  assert.equal(last.headers[${JSON.stringify(header)}], ${expected('token-1')});
  ${respondLine(secured.view)}
  await ${call(secured, 'dynamic')};
  assert.equal(last.headers[${JSON.stringify(header)}], ${expected('token-2')});
});`);
  }

  const withPath = operations.find(({ view }) => view.pathParams.length > 0);
  if (withPath) {
    const args = sampleArguments(model, withPath.view);
    args[0] = 'undefined';
    tests.push(`test('a missing required argument rejects with a TypeError before anything is sent', async () => {
  last = undefined;
  await assert.rejects(new ${withPath.group.name}Api(client).${withPath.view.operation.id}(${args.join(', ')}), (error) => error instanceof TypeError && /${withPath.view.operation.id}: \\w+ is required/.test(error.message));
  assert.equal(last, undefined);
});`);
  }

  return `${GENERATED_NOTICE}
'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { ApiClient, ApiError, TimeoutError, ${groups.map((group) => `${group.name}Api`).join(', ')} } = require('../dist/${file}.js');

/** Last request received by the fake fetch, and the response it will answer with. */
let last;
let answer;

function respond(status, contentType, body, extra = {}) {
  answer = () => {
    const headers = new Headers(contentType ? { 'Content-Type': contentType } : {});
    for (const [name, value] of Object.entries(extra)) for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
    return new Response(body, { status, headers });
  };
}

/** A fetch that never answers: like fetch, it rejects when its request is aborted, even before it starts. */
function hang(onAbort = () => undefined) {
  return (input, init) =>
    new Promise((resolve, reject) => {
      const abort = () => {
        onAbort();
        reject(new Error('aborted'));
      };
      if (init.signal.aborted) abort();
      else init.signal.addEventListener('abort', abort);
    });
}

const client = new ApiClient({
  baseUrl: 'http://localhost/base/',
  credentials: ${credentials},
  fetch: async (input, init) => {
    last = { method: init.method || 'GET', url: new URL(String(input)), headers: init.headers || {}, body: init.body };
    return answer();
  },
});

${tests.join('\n\n')}
`;

}

function headerKind(model: ApiModel, schemeName: string): 'bearer' | 'header' | undefined {
  const scheme = model.securitySchemes[schemeName];
  if (scheme?.type === 'http' && scheme.scheme === 'bearer') return 'bearer';
  if (scheme?.type === 'apiKey' && scheme.in === 'header') return 'header';
  return undefined;
}

function scriptTests(model: ApiModel, groups: ApiGroup[], settings: JavaScriptSettings, global: string, file: string): string {
  const names = exportNames(model, groups);
  return `${GENERATED_NOTICE}
'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const acorn = require('acorn');

const source = readFileSync(path.join(__dirname, '..', 'dist', '${file}.js'), 'utf8');

test('the library is ECMAScript ${settings.ecmaVersion}: it parses as a classic script of that edition', () => {
  acorn.parse(source, { ecmaVersion: ${settings.ecmaVersion}, sourceType: 'script' });
});

test('a <script> without a module loader defines the global ${global}', () => {
  const page = vm.createContext({});
  vm.runInContext(source, page, { filename: '${file}.js' });
  const library = page.${global};
  assert.deepEqual(Object.keys(library), ${compactJson(names)});
  assert.equal(typeof library.ApiClient, 'function');
  assert.equal(library.API_INFO.contractTitle, ${JSON.stringify(model.info.title)});
});

test('an AMD loader gets the library as a module, without a global', () => {
  let factory;
  const define = (dependencies, value) => {
    factory = value;
  };
  define.amd = {};
  const page = vm.createContext({ define });
  vm.runInContext(source, page, { filename: '${file}.js' });
  assert.equal(page.${global}, undefined);
  assert.deepEqual(Object.keys(factory()), ${compactJson(names)});
});

test('CommonJS gets the same API', () => {
  assert.deepEqual(Object.keys(require('../dist/${file}.js')), ${compactJson(names)});
});
`;
}

// ---------------------------------------------------------------- generator

function generate(context: GenerateContext<JavaScriptSettings>): void {
  warnBrowserRedirects(context);
  const { model } = context;
  const groups = apiGroups(model);
  checkCollisions(model, groups);
  const artifact = artifactOf(context);
  const global = globalName(artifact);
  const file = fileName(artifact);
  const settings = context.target.profile.settings;
  const version = npmVersion(context.version);

  context.write(`dist/${file}.js`, librarySource(context, groups, global, file, version));
  context.write(`dist/${file}.d.ts`, declarationsSource(context, groups, global, file, version));
  context.write('package.json', packageJson(context, file));
  context.write('tsconfig.json', tsconfig(file));
  context.write('README.md', readme(context, groups, global, file));
  context.write('test/client.test.js', clientTests(model, groups, file));
  context.write('test/script.test.js', scriptTests(model, groups, settings, global, file));
  if (model.events.length > 0) context.write('test/events.test.js', eventTests(model, false, `../dist/${file}.js`, [], true));

  declareModelSymbols(context);
  declareApiSymbols(context, groups, (result) => `Promise<${result}>`);
  declareEventSymbols(context, false);
  for (const scheme of Object.values(model.securitySchemes)) context.symbol(`client:credentials.${scheme.name}`, camelCase(scheme.name));
  context.symbol('client:global', global);
  context.symbol('requires:ecmascript', String(settings.ecmaVersion));
  context.artifact({
    ecosystem: 'npm',
    coordinates: { name: artifact.name },
    version,
    toolchain: { node: NODE_VERSION },
    // A package, not a site: what ci-cd packs and publishes.
    env: { CICD_PACKAGE_KIND: 'library' },
  });
}

export const javascriptClient: Generator<JavaScriptSettings> = {
  id: 'javascript-client',
  kind: 'client',
  language: 'javascript',
  description: 'JavaScript client over fetch in one UMD file (ECMAScript 2017, no dependencies) with TypeScript declarations: one class per tag, request timeouts and an event dispatcher.',
  features: ['events'],
  profiles: [
    {
      id: 'es2017',
      description: 'ECMAScript 2017+ (async/await): browsers, Android and iOS WebViews, Node.js 18+',
      language: '>=2017',
      settings: { ecmaVersion: 2017, acorn: '8.19.2', typescript: typescriptVersion('6.0') },
    },
  ],
  artifactSchema: ARTIFACT_SCHEMA,
  optionsSchema: { type: 'object', additionalProperties: false },
  generate,
};
