import { main } from '../../src/cli/main.js';
import { LIBRARY_API, tempDir } from './fixture.js';

/**
 * A module pack written the way a third party would: a plain JavaScript file that knows nothing
 * about the core beyond the module contract. It lives in the fixture project, outside the platform.
 */
export const TEXT_MODULE = `
const describe = (context) => [
  ...context.model.operations.map((operation) => operation.method.toUpperCase() + ' ' + operation.path + ' -> ' + operation.id),
  ...context.model.events.map((event) => 'EVENT ' + event.name + ' -> ' + event.id),
].join('\\n') + '\\n';

const generator = {
  id: 'text-summary',
  kind: 'client',
  language: 'text',
  description: 'Writes a plain text summary of the API.',
  features: ['events'],
  profiles: [
    { id: 'legacy', description: 'Format 1', language: '>=1 <2', settings: { banner: 'v1' } },
    { id: 'framed', description: 'Format 2 with a frame', language: '>=2', framework: { name: 'frame', versions: '>=3 <4' }, settings: { banner: 'v2-framed' } },
    { id: 'modern', description: 'Format 2', language: '>=2', settings: { banner: 'v2' } },
  ],
  artifactSchema: {
    type: 'object',
    required: ['name'],
    additionalProperties: false,
    properties: { name: { type: 'string', pattern: '^[a-z-]+$' } },
  },
  optionsSchema: {
    type: 'object',
    additionalProperties: false,
    properties: { title: { type: 'string', default: 'API summary' } },
  },
  generate(context) {
    context.write('summary.txt', context.target.options.title + ' (' + context.target.profile.settings.banner + ')\\n' + describe(context));
    context.write('meta/version.txt', context.version.semver + '\\n');
    for (const operation of context.model.operations) {
      context.symbol('api:' + operation.tag + '.' + operation.id, operation.id + '()');
    }
    for (const event of context.model.events) context.symbol('event:' + event.name, event.id + '()');
    context.artifact({
      ecosystem: 'text',
      coordinates: { name: context.target.artifact.name },
      version: context.version.semver,
      toolchain: { node: '26.15.0' },
      env: { CICD_NODE_PUBLISH_DIR: 'out' },
    });
  },
};

export default {
  apiVersion: 1,
  generators: [generator],
  rules: [{
    id: 'fixture-title-suffix',
    description: 'The API title must end with "API" (rule contributed by a module pack).',
    severity: 'error',
    check({ model, report }) {
      if (!model.info.title.endsWith('API')) report('/info/title', 'Title must end with "API".');
    },
  }],
};
`;

export const PROJECT_CONFIG = `
apiVersion: apifirst/v1
project:
  name: library-api
  contract: openapi.yaml
modules:
  - ./modules/text
targets:
  - id: summary
    generator: text-summary
    language: { name: text, version: "2" }
    artifact: { name: library-summary }
`;

/** A complete contract project in a temporary directory, using only the fixture module. */
export function fixtureProject(overrides: Record<string, string> = {}): string {
  return tempDir({
    'apifirst.yaml': PROJECT_CONFIG,
    'openapi.yaml': LIBRARY_API,
    'modules/text/package.json': JSON.stringify({ name: 'fixture-text-module', version: '0.3.0', type: 'module', main: 'index.js' }),
    'modules/text/index.js': TEXT_MODULE,
    ...overrides,
  });
}

export interface CliResult {
  code: number;
  out: string;
  err: string;
}

export async function cli(dir: string, ...args: string[]): Promise<CliResult> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main([...args, '--project', dir], { out: (text) => out.push(text), err: (text) => err.push(text) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}
