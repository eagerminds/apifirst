import {
  apiGroups,
  camelCase,
  compactJson,
  isTriState,
  mapPath,
  npmVersion,
  objectSchema,
  pascalCase,
  sampleOf,
  upperSnakeCase,
  type ApiGroup,
  type ApiModel,
  type GenerateContext,
  type Generator,
  type OperationView,
  type OutcomeView,
  type SecurityScheme,
} from '@api-first/core/sdk';
import {
  GENERATED_NOTICE,
  NPM_ARTIFACT_SCHEMA,
  apiInfoBody,
  apifirstMetadata,
  declareApiSymbols,
  declareModelSymbols,
  jsdoc,
  modelsBody,
  operationSpec,
  paramKey,
  sampleLiteral,
  sampleStrings,
  warnBrowserRedirects,
  headerText,
  outcomeAssertions,
  tsKey,
  typescriptVersion,
} from '../common/ts.js';
import { declareEventSymbols, eventSchemaNames, eventTests, eventsBody } from '../common/events.js';
import { VALIDATION_BODY, schemasBody } from '../common/validation.js';
import { NODE_VERSION } from '../common/toolchain.js';

interface AngularSettings {
  /** Version of the @angular/* packages the library is built and tested with. */
  angular: string;
  ngPackagr: string;
}

const PINS = { rxjs: '7.8.2', typesNode: '26.6.11' };

interface Names {
  /** Injection token of the configuration, e.g. ORDERS_API_CONFIG. */
  token: string;
  /** Configuration interface, e.g. OrdersApiConfig. */
  config: string;
  /** Provider function, e.g. provideOrdersApi. */
  provide: string;
}

function namesOf(project: string): Names {
  return { token: `${upperSnakeCase(project)}_CONFIG`, config: `${pascalCase(project)}Config`, provide: `provide${pascalCase(project)}` };
}

// ---------------------------------------------------------------- sources

function authorization(scheme: SecurityScheme): string {
  switch (scheme.type) {
    case 'http':
      if (scheme.scheme === 'basic') return "headers['Authorization'] = `Basic ${btoa(credential)}`;";
      return `headers['Authorization'] = \`${scheme.scheme.charAt(0).toUpperCase()}${scheme.scheme.slice(1)} \${credential}\`;`;
    case 'apiKey':
      if (scheme.in === 'query') return `query.push([${JSON.stringify(scheme.parameterName)}, credential]);`;
      if (scheme.in === 'cookie') return `headers['Cookie'] = \`${scheme.parameterName}=\${credential}\`;`;
      return `headers[${JSON.stringify(scheme.parameterName)}] = credential;`;
    default:
      return "headers['Authorization'] = `Bearer ${credential}`;";
  }
}

function configSource(context: GenerateContext, names: Names): string {
  const schemes = Object.values(context.model.securitySchemes);
  return `/** A credential, or a function returning it (called on every request, so tokens can be refreshed). */
export type Credential = string | (() => string);

export interface ${names.config} {
  /** Base URL of the API, e.g. https://api.example.com/orders/v1. */
  baseUrl: string;
  /** Credentials by security scheme of the contract. Leave them out when an HttpInterceptor adds them. */
  credentials?: {
${schemes.map((scheme) => `    ${jsdoc([scheme.description ?? `Security scheme "${scheme.name}".`]).join(' ')}\n    ${tsKey(scheme.name)}?: Credential;`).join('\n')}
  };
}

export const ${names.token} = new InjectionToken<${names.config}>(${JSON.stringify(`${context.project}.config`)});

/**
 * Configures the client of ${context.model.info.title}. Add it to the application providers
 * next to provideHttpClient().
 */
export function ${names.provide}(config: ${names.config}): EnvironmentProviders {
  return makeEnvironmentProviders([{ provide: ${names.token}, useValue: config }]);
}
`;
}

function httpSource(model: ApiModel, names: Names): string {
  const schemes = Object.values(model.securitySchemes);
  return `/** Per-call options accepted by every operation. */
export interface ApiRequestOptions {
  headers?: Record<string, string>;
}

type Scalar = string | number | boolean;

/** Description of one HTTP call, built by the generated services. */
interface RequestSpec {
  method: string;
  path: string;
  pathParams?: Record<string, Scalar>;
  query?: Array<[name: string, value: Scalar | Scalar[] | null | undefined, explode: boolean]>;
  headers?: Record<string, Scalar | Scalar[] | null | undefined>;
  body?:
    | { kind: 'json'; value: unknown; contentType: string }
    | { kind: 'multipart'; parts: Array<[name: string, value: unknown]> }
    | { kind: 'form'; parts: Array<[name: string, value: unknown]>; contentType: string }
    | { kind: 'binary' | 'text'; value: Blob | string | null | undefined; contentType: string };
  accept?: string;
  /** Security alternatives of the operation: each one lists the schemes applied together. */
  security: string[][];
  response: 'json' | 'blob' | 'text' | 'none';
  /** Success responses of an operation with a typed result: [status, body, headers]. */
  outcomes?: Array<[status: number, body: 'json' | 'blob' | 'text' | 'none', headers: Array<[name: string, key: string, type: 'string' | 'number' | 'boolean', multiple: boolean]>]>;
}

/** Sends the request with HttpClient, so interceptors and error handling work as usual. */
function sendRequest<T>(http: HttpClient, config: ${names.config}, spec: RequestSpec, options: ApiRequestOptions = {}): Observable<T> {
  const headers: Record<string, string> = {};
  if (spec.accept) headers['Accept'] = spec.accept;
  for (const [name, value] of Object.entries(spec.headers ?? {})) {
    if (value !== undefined && value !== null) headers[name] = Array.isArray(value) ? value.join(',') : String(value);
  }
  const query: Array<[string, string]> = [];
  for (const [name, value, explode] of spec.query ?? []) {
    if (value === undefined || value === null) continue;
    if (!Array.isArray(value)) query.push([name, String(value)]);
    else if (explode) for (const item of value) query.push([name, String(item)]);
    else if (value.length > 0) query.push([name, value.join(',')]);
  }
  authorize(spec.security, config, headers, query);

  let body: string | Blob | FormData | undefined;
  if (spec.body?.kind === 'json') {
    if (spec.body.value !== undefined) {
      body = JSON.stringify(spec.body.value);
      headers['Content-Type'] = spec.body.contentType;
    }
  } else if (spec.body?.kind === 'multipart') {
    // The Content-Type header is left to the browser, which adds the multipart boundary.
    const form = new FormData();
    for (const [name, value] of spec.body.parts) {
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item === undefined || item === null) continue;
        if (item instanceof Blob) form.append(name, item);
        else form.append(name, String(item));
      }
    }
    body = form;
  } else if (spec.body?.kind === 'form') {
    // application/x-www-form-urlencoded: name=value pairs, a repeated name per array item.
    const form = new URLSearchParams();
    for (const [name, value] of spec.body.parts) {
      for (const item of Array.isArray(value) ? value : [value]) if (item !== undefined && item !== null) form.append(name, String(item));
    }
    body = form.toString();
    headers['Content-Type'] = spec.body.contentType;
  } else if (spec.body && spec.body.value !== undefined && spec.body.value !== null) {
    body = spec.body.value;
    headers['Content-Type'] = spec.body.contentType;
  }

  // The URL is encoded here: HttpParams leaves characters such as "+" unescaped.
  const path = spec.path.replace(/\\{([^}]+)\\}/g, (_match, name: string) => encodeURIComponent(String(spec.pathParams?.[name] ?? '')));
  const search = query.map(([name, value]) => \`\${encodeURIComponent(name)}=\${encodeURIComponent(value)}\`).join('&');
  const url = \`\${config.baseUrl.replace(/\\/+$/, '')}\${path}\${search ? \`?\${search}\` : ''}\`;

  if (spec.outcomes !== undefined) return sendForResult<T>(http, spec.method, url, body, new HttpHeaders({ ...headers, ...options.headers }), spec.outcomes);
  return http.request(spec.method, url, {
    body,
    headers: new HttpHeaders({ ...headers, ...options.headers }),
    observe: 'body',
    responseType: spec.response === 'blob' ? 'blob' : spec.response === 'text' ? 'text' : 'json',
  }) as Observable<T>;
}

/**
 * Sends a request of an operation with a typed result and answers { status, body, headers }. A
 * declared success response that HttpClient reports as an error (a 304 or a redirection) is a result.
 */
function sendForResult<T>(http: HttpClient, method: string, url: string, body: unknown, headers: HttpHeaders, outcomes: NonNullable<RequestSpec['outcomes']>): Observable<T> {
  const read = (status: number, received: HttpHeaders, content: unknown): unknown => {
    const outcome = outcomes.find(([candidate]) => candidate === status);
    const result: Record<string, unknown> = { status };
    if (outcome === undefined || outcome[1] !== 'none') result['body'] = content;
    if (outcome !== undefined && outcome[2].length > 0) {
      const values: Record<string, unknown> = {};
      for (const [name, key, type, multiple] of outcome[2]) {
        const raw = received.getAll(name);
        if (raw === null || raw.length === 0) continue;
        const items = multiple ? raw.flatMap((item) => item.split(',').map((part) => part.trim())) : [raw[0]!];
        const converted = items.map((item) => (type === 'number' ? Number(item) : type === 'boolean' ? item === 'true' : item));
        values[key] = multiple ? converted : converted[0];
      }
      result['headers'] = values;
    }
    return result;
  };
  const kinds = new Set(outcomes.map(([, kind]) => kind));
  const responseType = kinds.has('blob') ? 'blob' : kinds.has('text') ? 'text' : 'json';
  const result: Observable<unknown> = http.request(method, url, { body, headers, observe: 'response', responseType }).pipe(
    map((response: { status: number; headers: HttpHeaders; body: unknown }) => read(response.status, response.headers, response.body)),
    catchError((error: unknown) =>
      error instanceof HttpErrorResponse && outcomes.some(([status]) => status === error.status) ? of(read(error.status, error.headers, error.error)) : throwError(() => error),
    ),
  );
  return result as Observable<T>;
}

/** Applies the first security alternative of the operation for which every credential is configured. */
function authorize(security: string[][], config: ${names.config}, headers: Record<string, string>, query: Array<[string, string]>): void {
  const configured = (config.credentials ?? {}) as Record<string, Credential | undefined>;
  const alternative = security.find((schemes) => schemes.every((scheme) => configured[scheme] !== undefined));
  for (const scheme of alternative ?? []) {
    const source = configured[scheme]!;
    const credential = typeof source === 'function' ? source() : source;
    switch (scheme) {
${schemes.map((scheme) => `      case ${JSON.stringify(scheme.name)}:\n        ${authorization(scheme)}\n        break;`).join('\n')}
      default:
        break;
    }
  }
}
`;
}

function apiSource(model: ApiModel, groups: ApiGroup[], names: Names): string {
  const classes = groups.map((group) => {
    const out = [
      ...jsdoc([group.description, `Client of the "${group.tag}" operations.`]),
      "@Injectable({ providedIn: 'root' })",
      `export class ${group.name}Api {`,
      '  private readonly http = inject(HttpClient);',
      `  private readonly config = inject(${names.token});`,
    ];
    for (const view of group.operations) {
      const { operation } = view;
      const { args, spec, result } = operationSpec(view, model);
      const parameters = [...args.map((arg) => (arg.name === 'params' && arg.optional ? `params: ${arg.type} = {}` : `${arg.name}${arg.optional ? '?' : ''}: ${arg.type}`)), 'options?: ApiRequestOptions'];
      out.push(
        '',
        ...jsdoc([operation.summary, operation.description, `${operation.method.toUpperCase()} ${operation.path}`, 'Errors are emitted as HttpErrorResponse, with the error model of the contract in its "error" property.', operation.deprecated ? '@deprecated' : undefined], '  '),
        `  ${operation.id}(${parameters.join(', ')}): Observable<${result}> {`,
        `    return sendRequest<${result}>(`,
        '      this.http,',
        '      this.config,',
        '      {',
        ...spec.map((line) => `        ${line}`),
        '      },',
        '      options,',
        '    );',
        '  }',
      );
    }
    out.push('}');
    return out.join('\n');
  });
  return classes.join('\n\n');
}

/**
 * The whole library is one source module. ng-packagr bundles it anyway, and a single file has no
 * relative imports, whose resolution differs between the Angular toolchains of each major.
 */
function publicApiSource(context: GenerateContext, groups: ApiGroup[], names: Names, version: string): string {
  const section = (title: string, body: string) => `// ${'-'.repeat(64)} ${title}\n\n${body.trim()}\n`;
  return `${GENERATED_NOTICE}

import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Injectable, InjectionToken, inject, makeEnvironmentProviders, type EnvironmentProviders } from '@angular/core';
import { catchError, map, of, throwError, type Observable } from 'rxjs';

${[
  section('library identity', apiInfoBody(context, version)),
  section('models', modelsBody(context.model, groups)),
  section('configuration', configSource(context, names)),
  section('HTTP plumbing', httpSource(context.model, names)),
  section('services', apiSource(context.model, groups, names)),
  ...(context.model.events.length > 0
    ? [
        // In a single module the helpers of the validation runtime are not part of the public API.
        section('validation', VALIDATION_BODY.replace(/^export function (child|isRecord|check)\b/gm, 'function $1')),
        section('schemas', schemasBody(context.model, eventSchemaNames(context.model))),
        section('events', eventsBody(context.model, false)),
      ]
    : []),
].join('\n')}`;
}

// ---------------------------------------------------------------- packaging

function packageJson(context: GenerateContext<AngularSettings>, typescript: string): string {
  const settings = context.target.profile.settings;
  const major = settings.angular.split('.')[0];
  const manifest = {
    name: (context.target.artifact as { name: string }).name,
    version: npmVersion(context.version),
    description: `Angular client of ${context.model.info.title} ${context.contract.version}.`,
    license: context.license ?? 'UNLICENSED',
    type: 'module',
    sideEffects: false,
    scripts: {
      build: 'ng-packagr -p ng-package.json -c tsconfig.json',
      test: 'tsc -p tsconfig.test.json && node --test "build/test/test/**/*.test.js"',
    },
    peerDependencies: { '@angular/common': `>=${major}.0.0`, '@angular/core': `>=${major}.0.0`, rxjs: '^7.4.0' },
    dependencies: { tslib: '^2.3.0' },
    devDependencies: {
      '@angular/common': settings.angular,
      '@angular/compiler': settings.angular,
      '@angular/compiler-cli': settings.angular,
      '@angular/core': settings.angular,
      '@types/node': PINS.typesNode,
      'ng-packagr': settings.ngPackagr,
      rxjs: PINS.rxjs,
      typescript,
    },
    apifirst: apifirstMetadata(context),
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

const NG_PACKAGE = `{
  "$schema": "./node_modules/ng-packagr/ng-package.schema.json",
  "dest": "dist",
  "lib": {
    "entryFile": "src/public-api.ts"
  }
}
`;

/** Library build: Angular compiles it in partial mode so applications of later versions can consume it. */
const TSCONFIG = `{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022", "DOM"],
    "module": "ES2022",
    "moduleResolution": "Bundler",
    "types": [],
    "strict": true,
    "noImplicitOverride": true,
    "skipLibCheck": true,
    "declaration": true,
    "experimentalDecorators": true,
    "importHelpers": true
  },
  "angularCompilerOptions": {
    "compilationMode": "partial",
    "strictInjectionParameters": true,
    "strictTemplates": true
  },
  "include": ["src/**/*.ts"]
}
`;

/** Test build: plain tsc; Angular decorators are resolved at runtime by the JIT compiler. */
const TSCONFIG_TEST = `{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022", "DOM"],
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "types": ["node"],
    "strict": true,
    "skipLibCheck": true,
    "experimentalDecorators": true,
    "rootDir": ".",
    "outDir": "build/test"
  },
  "include": ["src/**/*.ts", "test/**/*.ts"]
}
`;

function readme(context: GenerateContext<AngularSettings>, groups: ApiGroup[], names: Names): string {
  const name = (context.target.artifact as { name: string }).name;
  const first = groups[0]!;
  const operation = first.operations[0]!;
  return `# ${context.model.info.title} — cliente Angular

Librería generada por apifirst a partir del contrato \`${context.project}\` ${context.contract.version}. **No editar**: los cambios se pierden al regenerar.

- Paquete npm: \`${name}\` ${npmVersion(context.version)} (Angular Package Format, compilación parcial)
- Compatibilidad: Angular ${context.target.profile.settings.angular.split('.')[0]}+ (perfil \`${context.target.profile.id}\`, compilada con ${context.target.profile.settings.angular} y TypeScript ${context.target.language.version}).

## Uso

\`\`\`ts
// app.config.ts
import { provideHttpClient } from '@angular/common/http';
import { ${names.provide} } from '${name}';

export const appConfig: ApplicationConfig = {
  providers: [provideHttpClient(), ${names.provide}({ baseUrl: '${context.model.servers[0]?.url ?? 'https://api.example.com'}' })],
};
\`\`\`

\`\`\`ts
// en un componente o servicio
private readonly api = inject(${first.name}Api);
// this.api.${operation.operation.id}(...) devuelve un Observable
\`\`\`

- Un servicio \`providedIn: 'root'\` por tag (\`${groups.map((group) => `${group.name}Api`).join('`, `')}\`), un método por operación.
- Las peticiones pasan por \`HttpClient\`: los interceptores (autenticación, trazas...) y \`HttpErrorResponse\` funcionan como siempre.
- En los modelos, \`prop?: T\` es opcional, \`prop: T | null\` admite null y \`prop?: T | null\` distingue ausente / null / valor.
`;
}

// ---------------------------------------------------------------- tests

function apiTests(model: ApiModel, groups: ApiGroup[], names: Names): string {
  const schemes = Object.values(model.securitySchemes);
  const credential = (scheme: string) => `test-${scheme}`;
  const tests: string[] = [];

  const callArguments = (view: OperationView, body?: string): string[] => {
    const list = view.pathParams.map((parameter) => sampleLiteral(model, parameter.type, parameter.name));
    if (view.body) {
      if (body !== undefined) list.push(body);
      else if (view.body.kind === 'json') list.push(compactJson(sampleOf(model, view.body.type, 'full')));
      else if (view.body.kind === 'multipart' || view.body.kind === 'form') {
        const form = objectSchema(model, view.body.type.type)!;
        list.push(`{ ${form.properties.map((property) => `${tsKey(property.name)}: ${property.type.type.kind === 'binary' ? "new File(['sample-content'], 'sample.txt', { type: 'text/plain' })" : sampleLiteral(model, property.type, property.name)}`).join(', ')} }`);
      } else list.push(view.body.kind === 'text' ? "'sample'" : "new Blob(['sample-content'])");
    }
    if (view.paramsName) list.push(`{ ${view.optionParams.map((parameter) => `${paramKey(parameter)}: ${sampleLiteral(model, parameter.type, parameter.name)}`).join(', ')} }`);
    return list;
  };

  const answer = (view: OperationView): string => {
    if (view.result?.kind === 'json') return compactJson(sampleOf(model, view.result.type, 'full'));
    if (view.result?.kind === 'binary') return "new Blob(['sample-content'])";
    if (view.result?.kind === 'text') return "'sample'";
    return 'null';
  };

  /** Statements that make the fake HttpClient answer with a success response of a typed result. */
  const answerOutcome = (outcome: OutcomeView): string[] => {
    const body = outcome.result?.kind === 'json' ? compactJson(sampleOf(model, outcome.result.type, 'full')) : outcome.result?.kind === 'binary' ? "new Blob(['sample-content'])" : outcome.result?.kind === 'text' ? "'sample'" : 'null';
    return [`  answer = ${body};`, `  answerStatus = ${outcome.status};`, `  answerHeaders = ${compactJson(Object.fromEntries(outcome.headers.map((header) => [header.name, headerText(model, header)])))};`];
  };

  for (const group of groups) {
    for (const view of group.operations) {
      const { operation } = view;
      const path = `/base${mapPath(operation.path, (parameter) => encodeURIComponent(sampleStrings(model, view.pathParams.find((candidate) => candidate.name === parameter)!)[0] ?? ''))}`;
      const query = view.queryParams
        .flatMap((parameter) => {
          const values = sampleStrings(model, parameter);
          return parameter.explode ? values.map((value) => `${parameter.name}=${value}`) : [`${parameter.name}=${values.join(',')}`];
        })
        .join('&');
      const kinds = view.resultForm ? view.outcomes.map((outcome) => outcome.result?.kind) : [view.result?.kind];
      const responseType = kinds.includes('binary') ? 'blob' : kinds.includes('text') ? 'text' : 'json';
      const lines = [
        `test('${group.name}Api.${operation.id}', async () => {`,
        ...(view.resultForm ? answerOutcome(view.outcomes[0]!) : [`  answer = ${answer(view)};`]),
        `  ${view.result || view.resultForm ? 'const result = ' : ''}await firstValueFrom(create(${group.name}Api).${operation.id}(${callArguments(view).join(', ')}));`,
        '',
        `  assert.equal(last.method, ${JSON.stringify(operation.method.toUpperCase())});`,
        `  assert.equal(last.url.pathname, ${JSON.stringify(path)});`,
        `  assert.equal(decodeURIComponent(last.url.search), ${JSON.stringify(query ? `?${query}` : '')});`,
        `  assert.equal(last.responseType, ${JSON.stringify(responseType)});`,
      ];
      for (const parameter of view.headerParams) lines.push(`  assert.equal(last.headers.get(${JSON.stringify(parameter.name)}), ${JSON.stringify(sampleStrings(model, parameter).join(','))});`);
      for (const schemeName of Object.keys(operation.security[0] ?? {})) {
        const scheme = model.securitySchemes[schemeName];
        if (scheme?.type === 'http' && scheme.scheme === 'bearer') lines.push(`  assert.equal(last.headers.get('Authorization'), ${JSON.stringify(`Bearer ${credential(schemeName)}`)});`);
        else if (scheme?.type === 'apiKey' && scheme.in === 'header') lines.push(`  assert.equal(last.headers.get(${JSON.stringify(scheme.parameterName)}), ${JSON.stringify(credential(schemeName))});`);
      }
      if (operation.security.length === 0) lines.push("  assert.equal(last.headers.get('Authorization'), null);");

      if (view.body?.kind === 'json') {
        lines.push(`  assert.equal(last.headers.get('Content-Type'), ${JSON.stringify(view.body.mediaType)});`, `  assert.deepEqual(JSON.parse(last.body as string), ${compactJson(sampleOf(model, view.body.type, 'full'))});`);
      } else if (view.body?.kind === 'form') {
        lines.push(`  assert.equal(last.headers.get('Content-Type'), ${JSON.stringify(view.body.mediaType)});`, '  const form = new URLSearchParams(last.body as string);');
        for (const property of objectSchema(model, view.body.type.type)!.properties) {
          lines.push(`  assert.equal(form.get(${JSON.stringify(property.name)}), ${JSON.stringify(String(sampleOf(model, property.type, 'full', property.name)))});`);
        }
      } else if (view.body?.kind === 'multipart') {
        lines.push('  assert.ok(last.body instanceof FormData);', "  assert.equal(last.headers.get('Content-Type'), null, 'the browser adds the multipart boundary itself');");
        for (const property of objectSchema(model, view.body.type.type)!.properties) {
          if (property.type.type.kind === 'binary') lines.push(`  assert.equal((last.body.get(${JSON.stringify(property.name)}) as File).name, 'sample.txt');`);
          else lines.push(`  assert.equal(last.body.get(${JSON.stringify(property.name)}), ${JSON.stringify(String(sampleOf(model, property.type, 'full', property.name)))});`);
        }
      } else if (!view.body) {
        lines.push('  assert.equal(last.body, undefined);');
      }

      if (view.resultForm) lines.push(...outcomeAssertions(model, view.outcomes[0]!));
      else if (view.result?.kind === 'json') lines.push(`  assert.deepEqual(result, ${compactJson(sampleOf(model, view.result.type, 'full'))});`);
      else if (view.result?.kind === 'binary') lines.push("  assert.equal(await result.text(), 'sample-content');");
      else if (view.result?.kind === 'text') lines.push("  assert.equal(result, 'sample');");
      lines.push('});');
      tests.push(lines.join('\n'));

      // Every other declared success response is a result too (a 304 or a redirection included).
      if (view.resultForm) {
        for (const outcome of view.outcomes.slice(1)) {
          tests.push(
            [
              `test('${group.name}Api.${operation.id} returns the ${outcome.status} response as a result', async () => {`,
              ...answerOutcome(outcome),
              `  const result = await firstValueFrom(create(${group.name}Api).${operation.id}(${callArguments(view).join(', ')}));`,
              ...outcomeAssertions(model, outcome),
              '});',
            ].join('\n'),
          );
        }
      }

      const schema = view.body?.kind === 'json' ? objectSchema(model, view.body.type.type) : undefined;
      const triState = schema?.properties.find(isTriState);
      if (schema && triState && !schema.properties.some((property) => property.required)) {
        tests.push(
          [
            `test('${group.name}Api.${operation.id} sends an explicit null apart from an absent property', async () => {`,
            `  answer = ${answer(view)};`,
            `  await firstValueFrom(create(${group.name}Api).${operation.id}(${callArguments(view, `{ ${tsKey(triState.name)}: null }`).join(', ')}));`,
            `  assert.equal(last.body, ${JSON.stringify(compactJson({ [triState.name]: null }))});`,
            '',
            `  await firstValueFrom(create(${group.name}Api).${operation.id}(${callArguments(view, '{}').join(', ')}));`,
            "  assert.equal(last.body, '{}');",
            '});',
          ].join('\n'),
        );
      }
    }
  }

  return `${GENERATED_NOTICE}

// The JIT compiler must be loaded first: Angular packages are published partially compiled.
import '@angular/compiler';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpClient, HttpErrorResponse, HttpHeaders, HttpResponse } from '@angular/common/http';
import { Injector, runInInjectionContext } from '@angular/core';
import { firstValueFrom, of, throwError } from 'rxjs';
import { ${names.token}, ${names.provide}, ${groups.map((group) => `${group.name}Api`).join(', ')}, type ${names.config} } from '../src/public-api.js';

/** Last request received by the fake HttpClient, and the body it will answer with. */
let last: { method: string; url: URL; headers: HttpHeaders; body: unknown; responseType: string };
let answer: unknown;
/** Status and headers of the answer to an operation with a typed result (observe: 'response'). */
let answerStatus = 200;
let answerHeaders: Record<string, string | string[]> = {};

const http = {
  request(method: string, url: string, options: { body?: unknown; headers: HttpHeaders; responseType: string; observe?: string }) {
    last = { method, url: new URL(url), headers: options.headers, body: options.body, responseType: options.responseType };
    if (options.observe !== 'response') return of(answer);
    const headers = new HttpHeaders(answerHeaders);
    // Like HttpClient: a status outside 2xx is an error.
    return answerStatus >= 200 && answerStatus < 300 ? of(new HttpResponse({ status: answerStatus, headers, body: answer })) : throwError(() => new HttpErrorResponse({ status: answerStatus, headers, error: answer }));
  },
};
const config: ${names.config} = {
  baseUrl: 'http://localhost/base/',
  credentials: { ${schemes.map((scheme) => `${tsKey(scheme.name)}: ${JSON.stringify(credential(scheme.name))}`).join(', ')} },
};
const injector = Injector.create({
  providers: [
    { provide: HttpClient, useValue: http },
    { provide: ${names.token}, useValue: config },
  ],
});

/** Creates a service the way Angular does: inside an injection context. */
function create<T>(type: new () => T): T {
  return runInInjectionContext(injector, () => new type());
}

${tests.join('\n\n')}

test('${names.provide} registers the configuration', () => {
  assert.equal(typeof ${names.provide}(config), 'object');
});
`;
}

// ---------------------------------------------------------------- generator

function generate(context: GenerateContext<AngularSettings>): void {
  warnBrowserRedirects(context);
  const { model } = context;
  const groups = apiGroups(model);
  const names = namesOf(context.project);
  const typescript = typescriptVersion(context.target.language.version);
  const version = npmVersion(context.version);

  context.write('src/public-api.ts', publicApiSource(context, groups, names, version));
  context.write('package.json', packageJson(context, typescript));
  context.write('ng-package.json', NG_PACKAGE);
  context.write('tsconfig.json', TSCONFIG);
  context.write('tsconfig.test.json', TSCONFIG_TEST);
  context.write('README.md', readme(context, groups, names));
  context.write('test/api.test.ts', apiTests(model, groups, names));
  if (model.events.length > 0) {
    context.write('test/events.test.ts', eventTests(model, false, '../src/public-api.js', ['// The JIT compiler must be loaded first: Angular packages are published partially compiled.', "import '@angular/compiler';"]));
  }

  declareModelSymbols(context);
  declareApiSymbols(context, groups, (result) => `Observable<${result}>`);
  declareEventSymbols(context, false);
  context.symbol('config:token', names.token);
  context.symbol('config:provider', `${names.provide}(${names.config})`);
  for (const scheme of Object.values(model.securitySchemes)) context.symbol(`client:credentials.${scheme.name}`, camelCase(scheme.name));
  context.symbol('requires:angular', `>=${context.target.profile.settings.angular.split('.')[0]}`);
  context.artifact({
    ecosystem: 'npm',
    coordinates: { name: (context.target.artifact as { name: string }).name },
    version,
    toolchain: { node: NODE_VERSION, typescript },
    // A package, not a site; ng-packagr builds it in dist/: that is what is packed and published.
    env: { CICD_PACKAGE_KIND: 'library', CICD_NODE_PUBLISH_DIR: 'dist' },
  });
}

const profile = (major: number, typescript: string, angular: string, ngPackagr: string) => ({
  id: `angular${major}`,
  description: `Angular ${major} with TypeScript ${typescript}`,
  language: typescript,
  framework: { name: 'angular', versions: `>=${major} <${major + 1}` },
  settings: { angular, ngPackagr },
});

export const angularClient: Generator<AngularSettings> = {
  id: 'typescript-angular-client',
  kind: 'client',
  language: 'typescript',
  description: 'Angular client library (Angular Package Format): one injectable service per tag over HttpClient, and an event dispatcher.',
  features: ['events'],
  // Each Angular major only compiles with a narrow range of TypeScript versions.
  profiles: [
    profile(19, '>=5.5 <5.9', '19.2.25', '19.2.2'),
    profile(20, '>=5.8 <6.0', '20.3.35', '20.3.2'),
    profile(21, '>=5.9 <6.1', '21.2.26', '21.2.7'),
    profile(22, '>=6.0 <6.1', '22.3.0', '22.3.0'),
  ],
  artifactSchema: NPM_ARTIFACT_SCHEMA,
  optionsSchema: { type: 'object', additionalProperties: false },
  generate,
};
