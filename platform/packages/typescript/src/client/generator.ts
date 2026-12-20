import { apiGroups, camelCase, npmVersion, type ApiGroup, type GenerateContext, type Generator } from '@api-first/core/sdk';
import { declareEventSymbols, eventTests, writeEvents } from '../common/events.js';
import { apiSource, clientSource, clientTestsSource, indexSource } from '../common/fetch-client.js';
import { NPM_ARTIFACT_SCHEMA, TSCONFIG_TEST, apiInfoSource, apifirstMetadata, declareApiSymbols, declareModelSymbols, modelsSource, tsKey, typescriptVersion } from '../common/ts.js';
import { NODE_VERSION } from '../common/toolchain.js';

/**
 * TypeScript client for backends: Node.js and other runtimes with the standard fetch API. The models,
 * ApiClient and one class per tag, like the React client but without React or any other dependency.
 * As in the Java and PHP clients, redirections are never followed (a declared one is a result with
 * its Location), and requests can time out.
 */

interface ClientSettings {
  /** Node.js the package declares in engines: AbortSignal.any, Headers.getSetCookie and File. */
  node: string;
  typesNode: string;
}

/** Without the DOM library: the client only uses what Node.js declares (@types/node). */
const TSCONFIG_NODE = `{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022"],
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "types": ["node"],
    "strict": true,
    "noImplicitOverride": true,
    "verbatimModuleSyntax": true,
    "skipLibCheck": true,
    "declaration": true,
    "rootDir": "src",
    "outDir": "dist"
  },
  "include": ["src/**/*.ts"]
}
`;

function packageJson(context: GenerateContext<ClientSettings>, typescript: string): string {
  const settings = context.target.profile.settings;
  const manifest = {
    name: (context.target.artifact as { name: string }).name,
    version: npmVersion(context.version),
    description: `TypeScript client of ${context.model.info.title} ${context.contract.version} over the standard fetch API, for Node.js and other runtimes.`,
    license: context.license ?? 'UNLICENSED',
    type: 'module',
    sideEffects: false,
    engines: { node: settings.node },
    exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
    files: ['dist'],
    scripts: {
      build: 'tsc -p tsconfig.json',
      test: 'tsc -p tsconfig.test.json && node --test "build/test/test/**/*.test.js"',
      prepack: 'npm run build',
    },
    devDependencies: { '@types/node': settings.typesNode, typescript },
    apifirst: apifirstMetadata(context),
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function readme(context: GenerateContext<ClientSettings>, groups: ApiGroup[]): string {
  const name = (context.target.artifact as { name: string }).name;
  const group = groups[0];
  const scheme = Object.values(context.model.securitySchemes)[0];
  const node = context.target.profile.settings.node.replace(/^>=/, '');
  return `# ${context.model.info.title} — cliente TypeScript para backends

Librería generada por apifirst a partir del contrato \`${context.project}\` ${context.contract.version}. **No editar**: los cambios se pierden al regenerar.

- Paquete npm: \`${name}\` ${npmVersion(context.version)}
- Compatibilidad: Node.js ${node} o posterior y otros entornos con la API \`fetch\` estándar (perfil \`${context.target.profile.id}\`), TypeScript ${context.target.language.version}+. ESM y sin dependencias.

## Uso

\`\`\`ts
import { ApiClient, ApiError${group ? `, ${group.name}Api` : ''} } from '${name}';

const client = new ApiClient({
  baseUrl: process.env.API_URL ?? '${context.model.servers[0]?.url ?? 'https://api.example.com'}',${scheme ? `\n  credentials: { ${tsKey(scheme.name)}: () => tokens.current() },` : ''}
  timeout: 5_000,
});
${group ? `const ${camelCase(group.name)} = new ${group.name}Api(client);\n` : ''}\`\`\`

- Una clase por tag${group ? ` (\`${group.name}Api\`...)` : ''} con un método por operación que devuelve una promesa. Una respuesta de error es un \`ApiError\` con el estado, las cabeceras y el modelo de error del contrato.
- **Redirecciones:** no se siguen nunca, como en los clientes Java y PHP. Si la operación declara la redirección, es un resultado con su \`Location\`; si no, un \`ApiError\`.
- **Timeout:** \`timeout\` en el cliente o en cada llamada (\`{ timeout: 1_000 }\`), en milisegundos; al agotarse, la petición se aborta con \`TimeoutError\`. \`signal\` cancela una llamada.
- **Credenciales:** una cadena o una función, que se llama en cada petición, así que sirve para renovar tokens.
- \`fetch\` en la configuración sustituye al global, por ejemplo por uno con un agente de undici (proxy, keep-alive) o instrumentado.
- En los modelos, \`prop?: T\` es opcional, \`prop: T | null\` admite null y \`prop?: T | null\` distingue ausente / null / valor. Los binarios son \`Blob\` (\`new Blob([buffer])\` para enviar un \`Buffer\`).
`;
}

function generate(context: GenerateContext<ClientSettings>): void {
  const { model } = context;
  const groups = apiGroups(model);
  const typescript = typescriptVersion(context.target.language.version);
  const version = npmVersion(context.version);

  context.write('src/models.ts', modelsSource(model, groups));
  context.write('src/client.ts', clientSource(model, true));
  context.write('src/api.ts', apiSource(model, groups, true));
  context.write('src/info.ts', apiInfoSource(context, version));
  writeEvents(context, false, 'write');
  context.write('src/index.ts', indexSource(model));
  context.write('package.json', packageJson(context, typescript));
  context.write('tsconfig.json', TSCONFIG_NODE);
  context.write('tsconfig.test.json', TSCONFIG_TEST);
  context.write('README.md', readme(context, groups));
  context.write('test/client.test.ts', clientTestsSource(model, groups, true));
  if (model.events.length > 0) context.write('test/events.test.ts', eventTests(model, false, '../src/index.js'));

  declareModelSymbols(context);
  declareApiSymbols(context, groups, (result) => `Promise<${result}>`);
  declareEventSymbols(context, false);
  for (const scheme of Object.values(model.securitySchemes)) context.symbol(`client:credentials.${scheme.name}`, camelCase(scheme.name));
  context.symbol('requires:node', context.target.profile.settings.node);
  context.artifact({
    ecosystem: 'npm',
    coordinates: { name: (context.target.artifact as { name: string }).name },
    version,
    toolchain: { node: NODE_VERSION, typescript },
    // A package, not a site: what ci-cd packs and publishes.
    env: { CICD_PACKAGE_KIND: 'library' },
  });
}

export const typescriptClient: Generator<ClientSettings> = {
  id: 'typescript-client',
  kind: 'client',
  language: 'typescript',
  description:
    'TypeScript client for backends over the standard fetch API (Node.js and other runtimes), without dependencies: one class per tag, timeouts, redirections returned instead of followed, and an event dispatcher.',
  features: ['events'],
  profiles: [
    {
      id: 'fetch',
      description: 'Standard fetch API: Node.js 22 or later and other runtimes that provide it',
      language: '>=5.5 <7.2',
      settings: { node: '>=22', typesNode: '26.6.11' },
    },
  ],
  artifactSchema: NPM_ARTIFACT_SCHEMA,
  optionsSchema: { type: 'object', additionalProperties: false },
  generate,
};
