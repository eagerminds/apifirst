import {
  apiGroups,
  camelCase,
  compactJson,
  npmVersion,
  pascalCase,
  sampleOf,
  type ApiGroup,
  type ApiModel,
  type GenerateContext,
  type Generator,
  type OperationView,
} from '@api-first/core/sdk';
import {
  GENERATED_NOTICE,
  NPM_ARTIFACT_SCHEMA,
  apiInfoSource,
  apifirstMetadata,
  declareApiSymbols,
  declareModelSymbols,
  jsdoc,
  modelsSource,
  operationSpec,
  referencedTypes,
  sampleLiteral,
  warnBrowserRedirects,
  tsKey,
  typescriptVersion,
  TSCONFIG,
  TSCONFIG_TEST,
} from '../common/ts.js';
import { apiSource, clientSource, clientTestsSource, indexSource } from '../common/fetch-client.js';
import { declareEventSymbols, eventTests, writeEvents } from '../common/events.js';
import { NODE_VERSION } from '../common/toolchain.js';

interface ReactSettings {
  react: string;
  reactDom: string;
  typesReact: string;
  typesReactDom: string;
  /** React 19 renders a context object directly as its provider; earlier versions need Context.Provider. */
  contextAsProvider: boolean;
}

const TEST_PINS = { jsdom: '31.0.0', typesNode: '26.6.11' };

// ---------------------------------------------------------------- hooks

function hookName(view: OperationView): string {
  return `use${pascalCase(view.operation.id)}`;
}

function reactSource(model: ApiModel, groups: ApiGroup[], settings: ReactSettings): string {
  const hooks: string[] = [];
  for (const group of groups) {
    for (const view of group.operations) {
      const { args, result } = operationSpec(view, model);
      const call = (names: string[]) => `new ${group.name}Api(client).${view.operation.id}(${names.join(', ')})`;
      const docs = jsdoc([view.operation.summary, `${view.operation.method.toUpperCase()} ${view.operation.path}`, view.operation.deprecated ? '@deprecated' : undefined]);
      if (view.operation.method === 'get') {
        const parameters = [...args.map((arg) => (arg.name === 'params' && arg.optional ? `params: ${arg.type} = {}` : `${arg.name}${arg.optional ? '?' : ''}: ${arg.type}`)), 'options?: QueryOptions'];
        hooks.push(
          [
            ...docs,
            `export function ${hookName(view)}(${parameters.join(', ')}): QueryResult<${result}> {`,
            `  return useApiQuery(\`${view.operation.id}:\${JSON.stringify([${args.map((arg) => arg.name).join(', ')}])}\`, (client, signal) => ${call([...args.map((arg) => arg.name), '{ signal }'])}, options);`,
            '}',
          ].join('\n'),
        );
      } else {
        const tuple = args.map((arg) => `${arg.name}${arg.optional ? '?' : ''}: ${arg.type}`).join(', ');
        const lambda = args.map((arg) => `${arg.name}${arg.optional ? '?' : ''}: ${arg.type}`);
        hooks.push(
          [
            ...docs,
            `export function ${hookName(view)}(): MutationResult<[${tuple}], ${result}> {`,
            `  return useApiMutation((${['client', ...lambda].join(', ')}) => ${call(args.map((arg) => arg.name))});`,
            '}',
          ].join('\n'),
        );
      }
    }
  }
  const body = hooks.join('\n\n');
  const types = referencedTypes(body, model, groups);
  const provider = settings.contextAsProvider ? 'createElement(ApiClientContext, { value: client }, children)' : 'createElement(ApiClientContext.Provider, { value: client }, children)';
  return `'use client';

${GENERATED_NOTICE}

import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { ${groups.map((group) => `${group.name}Api`).join(', ')} } from './api.js';
import type { ApiClient } from './client.js';
${types.length > 0 ? `import type { ${types.join(', ')} } from './models.js';\n` : ''}
const ApiClientContext = createContext<ApiClient | undefined>(undefined);

export interface ApiProviderProps {
  client: ApiClient;
  children?: ReactNode;
}

/** Makes an ApiClient available to the hooks of this module. */
export function ApiProvider({ client, children }: ApiProviderProps): ReactElement {
  return ${provider};
}

export function useApiClient(): ApiClient {
  const client = useContext(ApiClientContext);
  if (!client) throw new Error('ApiProvider is missing: wrap the component tree in <ApiProvider client={...}>.');
  return client;
}

export interface QueryOptions {
  /** Set to false to postpone the request. */
  enabled?: boolean;
}

export interface QueryResult<T> {
  data: T | undefined;
  /** ApiError for error responses; whatever fetch threw otherwise. */
  error: unknown;
  loading: boolean;
  /** Runs the request again. */
  refetch: () => void;
}

interface State<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
}

/** Runs \`load\` on mount and whenever \`key\` changes; the request is aborted when the component unmounts. */
export function useApiQuery<T>(key: string, load: (client: ApiClient, signal: AbortSignal) => Promise<T>, options: QueryOptions = {}): QueryResult<T> {
  const client = useApiClient();
  const enabled = options.enabled !== false;
  const [state, setState] = useState<State<T>>({ data: undefined, error: undefined, loading: enabled });
  const [version, setVersion] = useState(0);
  const loader = useRef(load);
  loader.current = load;

  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    setState((previous) => ({ ...previous, loading: true }));
    loader.current(client, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setState({ data, error: undefined, loading: false });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ data: undefined, error, loading: false });
      },
    );
    return () => controller.abort();
  }, [client, key, enabled, version]);

  const refetch = useCallback(() => setVersion((current) => current + 1), []);
  return { ...state, refetch };
}

export interface MutationResult<Args extends unknown[], T> {
  /** Sends the request; resolves with the result and rejects with the error. */
  mutate: (...args: Args) => Promise<T>;
  data: T | undefined;
  error: unknown;
  loading: boolean;
  reset: () => void;
}

/** Wraps a call that changes data, tracking its progress. */
export function useApiMutation<Args extends unknown[], T>(run: (client: ApiClient, ...args: Args) => Promise<T>): MutationResult<Args, T> {
  const client = useApiClient();
  const [state, setState] = useState<State<T>>({ data: undefined, error: undefined, loading: false });
  const runner = useRef(run);
  runner.current = run;

  const mutate = useCallback(
    async (...args: Args): Promise<T> => {
      setState({ data: undefined, error: undefined, loading: true });
      try {
        const data = await runner.current(client, ...args);
        setState({ data, error: undefined, loading: false });
        return data;
      } catch (error) {
        setState({ data: undefined, error, loading: false });
        throw error;
      }
    },
    [client],
  );
  const reset = useCallback(() => setState({ data: undefined, error: undefined, loading: false }), []);
  return { ...state, mutate, reset };
}

${body}
`;
}

// ---------------------------------------------------------------- packaging

function packageJson(context: GenerateContext<ReactSettings>, typescript: string): string {
  const settings = context.target.profile.settings;
  const manifest = {
    name: (context.target.artifact as { name: string }).name,
    version: npmVersion(context.version),
    description: `TypeScript client and React hooks of ${context.model.info.title} ${context.contract.version}.`,
    license: context.license ?? 'UNLICENSED',
    type: 'module',
    sideEffects: false,
    exports: {
      '.': { types: './dist/index.d.ts', default: './dist/index.js' },
      './react': { types: './dist/react.d.ts', default: './dist/react.js' },
    },
    files: ['dist'],
    scripts: {
      build: 'tsc -p tsconfig.json',
      test: 'tsc -p tsconfig.test.json && node --test "build/test/test/**/*.test.js"',
      prepack: 'npm run build',
    },
    peerDependencies: { react: context.target.profile.framework!.versions.replace(/\s+/g, ' ') },
    devDependencies: {
      '@types/node': TEST_PINS.typesNode,
      '@types/react': settings.typesReact,
      '@types/react-dom': settings.typesReactDom,
      jsdom: TEST_PINS.jsdom,
      react: settings.react,
      'react-dom': settings.reactDom,
      typescript,
    },
    apifirst: apifirstMetadata(context),
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function readme(context: GenerateContext<ReactSettings>, groups: ApiGroup[]): string {
  const name = (context.target.artifact as { name: string }).name;
  const query = groups.flatMap((group) => group.operations).find((view) => view.operation.method === 'get');
  const scheme = Object.values(context.model.securitySchemes)[0];
  return `# ${context.model.info.title} — cliente TypeScript / React

Librería generada por apifirst a partir del contrato \`${context.project}\` ${context.contract.version}. **No editar**: los cambios se pierden al regenerar.

- Paquete npm: \`${name}\` ${npmVersion(context.version)}
- Compatibilidad: React ${context.target.profile.framework?.versions} (perfil \`${context.target.profile.id}\`), TypeScript ${context.target.language.version}+. ESM.

## Uso

\`\`\`tsx
import { ApiClient } from '${name}';
import { ApiProvider${query ? `, ${hookName(query)}` : ''} } from '${name}/react';

const client = new ApiClient({ baseUrl: '${context.model.servers[0]?.url ?? 'https://api.example.com'}'${scheme ? `, credentials: { ${tsKey(scheme.name)}: () => session.token }` : ''} });

export function App() {
  return (
    <ApiProvider client={client}>
      <Screen />
    </ApiProvider>
  );
}
\`\`\`

- \`${name}\`: \`ApiClient\`, una clase por tag (\`${groups[0]?.name}Api\`...), modelos y \`ApiError\`. No depende de React.
- \`${name}/react\`: \`ApiProvider\` y un hook por operación (\`useXxx\`): consultas para GET (\`data\`, \`error\`, \`loading\`, \`refetch\`) y mutaciones para el resto (\`mutate\`).
- En los modelos, \`prop?: T\` es opcional, \`prop: T | null\` admite null y \`prop?: T | null\` distingue ausente / null / valor.
`;
}

// ---------------------------------------------------------------- tests

const JSDOM_TYPES = `// Minimal typing of the part of jsdom the tests use.
declare module 'jsdom' {
  export class JSDOM {
    constructor(html?: string, options?: { url?: string });
    readonly window: Window & typeof globalThis;
  }
}
`;

const SETUP_DOM = `// Gives React DOM a browser-like environment. Import this module before react-dom.
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
const target = globalThis as Record<string, unknown>;
for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Element']) {
  Object.defineProperty(target, name, { value: (dom.window as unknown as Record<string, unknown>)[name], configurable: true, writable: true });
}
// Tells React that state updates are wrapped in act().
target['IS_REACT_ACT_ENVIRONMENT'] = true;
`;

function reactTests(model: ApiModel, groups: ApiGroup[]): string {
  const operations = groups.flatMap((group) => group.operations.map((view) => ({ group, view })));
  const query = operations.find(({ view }) => view.operation.method === 'get' && view.result?.kind === 'json');
  const mutation = operations.find(({ view }) => view.operation.method !== 'get' && view.result?.kind === 'json' && view.body?.kind === 'json');
  const args = (view: OperationView): string[] => {
    const list = view.pathParams.map((parameter) => sampleLiteral(model, parameter.type, parameter.name));
    if (view.body) list.push(compactJson(sampleOf(model, view.body.type, 'full')));
    return list;
  };
  const hooks = [query, mutation].flatMap((entry) => (entry ? [hookName(entry.view)] : []));
  const tests: string[] = [];

  if (query) {
    const sample = compactJson(sampleOf(model, query.view.result!.type, 'full'));
    const result = operationSpec(query.view, model).result;
    tests.push(`test('${hookName(query.view)} loads the data, exposes loading and refetches', async () => {
  const { client, calls } = fakeClient(200, ${JSON.stringify(sample)});
  let latest!: QueryResult<${result}>;
  function Probe(): null {
    latest = ${hookName(query.view)}(${args(query.view).join(', ')});
    return null;
  }

  const root = createRoot(document.createElement('div'));
  await act(async () => {
    root.render(createElement(ApiProvider, { client }, createElement(Probe)));
  });
  await flush();
  assert.equal(latest.loading, false);
  assert.equal(latest.error, undefined);
  assert.deepEqual(latest.data, ${sample});
  assert.equal(calls.length, 1);

  await act(async () => {
    latest.refetch();
  });
  await flush();
  assert.equal(calls.length, 2);
  await act(async () => {
    root.unmount();
  });
});

test('${hookName(query.view)} reports error responses', async () => {
  const { client } = fakeClient(500, '{"title":"boom"}');
  let latest!: QueryResult<${result}>;
  function Probe(): null {
    latest = ${hookName(query.view)}(${args(query.view).join(', ')});
    return null;
  }

  const root = createRoot(document.createElement('div'));
  await act(async () => {
    root.render(createElement(ApiProvider, { client }, createElement(Probe)));
  });
  await flush();
  assert.equal(latest.loading, false);
  assert.equal(latest.data, undefined);
  assert.ok(latest.error instanceof ApiError);
  assert.equal(latest.error.status, 500);
  await act(async () => {
    root.unmount();
  });
});`);
  }

  if (mutation) {
    const sample = compactJson(sampleOf(model, mutation.view.result!.type, 'full'));
    tests.push(`test('${hookName(mutation.view)} sends the request and tracks its result', async () => {
  const { client, calls } = fakeClient(${mutation.view.successStatus}, ${JSON.stringify(sample)});
  let latest!: ReturnType<typeof ${hookName(mutation.view)}>;
  function Probe(): null {
    latest = ${hookName(mutation.view)}();
    return null;
  }

  const root = createRoot(document.createElement('div'));
  await act(async () => {
    root.render(createElement(ApiProvider, { client }, createElement(Probe)));
  });
  assert.equal(latest.loading, false);
  assert.equal(calls.length, 0, 'nothing is sent until mutate() is called');

  await act(async () => {
    assert.deepEqual(await latest.mutate(${args(mutation.view).join(', ')}), ${sample});
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.method, ${JSON.stringify(mutation.view.operation.method.toUpperCase())});
  assert.deepEqual(latest.data, ${sample});
  assert.equal(latest.loading, false);
  await act(async () => {
    root.unmount();
  });
});`);
  }

  tests.push(`test('hooks require an ApiProvider', async () => {
  function Probe(): null {
    useApiClient();
    return null;
  }
  const root = createRoot(document.createElement('div'));
  const report = console.error;
  console.error = () => undefined; // React logs the error it is about to throw
  try {
    await assert.rejects(async () => {
      await act(async () => {
        root.render(createElement(Probe));
      });
    }, /ApiProvider is missing/);
  } finally {
    console.error = report;
  }
});`);

  return `${GENERATED_NOTICE}

import './setup-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { ApiClient, ApiError } from '../src/index.js';
import { ApiProvider, useApiClient${hooks.map((hook) => `, ${hook}`).join('')}${query ? ', type QueryResult' : ''} } from '../src/react.js';
${(() => {
  const body = tests.join('\n');
  const types = referencedTypes(body, model, groups);
  return types.length > 0 ? `import type { ${types.join(', ')} } from '../src/index.js';\n` : '';
})()}
function fakeClient(status: number, body: string): { client: ApiClient; calls: Array<{ method: string; url: string }> } {
  const calls: Array<{ method: string; url: string }> = [];
  const client = new ApiClient({
    baseUrl: 'http://localhost/base',
    fetch: async (input, init) => {
      calls.push({ method: init?.method ?? 'GET', url: String(input) });
      return new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
    },
  });
  return { client, calls };
}

/** Lets pending promises and the effects they trigger settle. */
async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

${tests.join('\n\n')}
`;
}

// ---------------------------------------------------------------- generator

function generate(context: GenerateContext<ReactSettings>): void {
  warnBrowserRedirects(context);
  const { model } = context;
  const groups = apiGroups(model);
  const settings = context.target.profile.settings;
  const typescript = typescriptVersion(context.target.language.version);
  const version = npmVersion(context.version);

  context.write('src/models.ts', modelsSource(model, groups));
  context.write('src/client.ts', clientSource(model));
  context.write('src/api.ts', apiSource(model, groups));
  context.write('src/react.ts', reactSource(model, groups, settings));
  context.write('src/info.ts', apiInfoSource(context, version));
  writeEvents(context, false, 'write');
  context.write('src/index.ts', indexSource(model));
  context.write('package.json', packageJson(context, typescript));
  context.write('tsconfig.json', TSCONFIG);
  context.write('tsconfig.test.json', TSCONFIG_TEST);
  context.write('README.md', readme(context, groups));
  context.write('test/jsdom.d.ts', JSDOM_TYPES);
  context.write('test/setup-dom.ts', SETUP_DOM);
  context.write('test/client.test.ts', clientTestsSource(model, groups));
  context.write('test/react.test.ts', reactTests(model, groups));
  if (model.events.length > 0) context.write('test/events.test.ts', eventTests(model, false, '../src/index.js'));

  declareModelSymbols(context);
  declareApiSymbols(context, groups, (result) => `Promise<${result}>`);
  declareEventSymbols(context, false);
  for (const group of groups) {
    for (const view of group.operations) context.symbol(`hook:${hookName(view)}`, view.operation.method === 'get' ? 'query hook' : 'mutation hook');
  }
  for (const scheme of Object.values(model.securitySchemes)) context.symbol(`client:credentials.${scheme.name}`, camelCase(scheme.name));
  context.symbol('requires:react', context.target.profile.framework!.versions);
  context.artifact({
    ecosystem: 'npm',
    coordinates: { name: (context.target.artifact as { name: string }).name },
    version,
    toolchain: { node: NODE_VERSION, typescript },
    // A package, not a site: what ci-cd packs and publishes.
    env: { CICD_PACKAGE_KIND: 'library' },
  });
}

export const reactClient: Generator<ReactSettings> = {
  id: 'typescript-react-client',
  kind: 'client',
  language: 'typescript',
  description: 'TypeScript client over fetch with React hooks: one class per tag and one hook per operation, and an event dispatcher.',
  features: ['events'],
  profiles: [
    {
      id: 'react18',
      description: 'React 18 (provider rendered as Context.Provider)',
      language: '>=5.5 <7.2',
      framework: { name: 'react', versions: '>=18 <19' },
      settings: { react: '18.3.1', reactDom: '18.3.1', typesReact: '18.3.31', typesReactDom: '18.3.7', contextAsProvider: false },
    },
    {
      id: 'react19',
      description: 'React 19 (the context object itself is the provider)',
      language: '>=5.5 <7.2',
      framework: { name: 'react', versions: '>=19 <20' },
      settings: { react: '19.3.1', reactDom: '19.3.1', typesReact: '19.3.0', typesReactDom: '19.3.0', contextAsProvider: true },
    },
  ],
  artifactSchema: NPM_ARTIFACT_SCHEMA,
  optionsSchema: { type: 'object', additionalProperties: false },
  generate,
};
