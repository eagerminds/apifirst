import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Project } from '../src/config/project.js';
import type { LoadedContract } from '../src/contract/load.js';
import type { LoadedModules } from '../src/modules/loader.js';
import type { Generator } from '../src/modules/types.js';
import { checkTargets } from '../src/standards/targets.js';
import { fail } from '../src/util/errors.js';
import { libraryDocument, libraryModel } from './support/fixture.js';

/** A generator that, like the language modules, rejects a schema name its language reserves. */
const strict: Generator = {
  id: 'strict',
  kind: 'client',
  language: 'strict',
  description: 'Rejects a schema called Book.',
  features: ['events'],
  profiles: [{ id: 'any', description: 'Any version', language: '*', settings: {} }],
  artifactSchema: { type: 'object' },
  generate(context) {
    if (context.model.schemas.Book) fail('Schema name "Book" is reserved in this language; rename the schema.', { schema: 'Book' });
    context.artifact({ ecosystem: 'none', coordinates: {}, version: '0', toolchain: {} });
  },
};

test('validation finds what a target cannot generate, located at the schema it is about', async () => {
  const project = {
    dir: '/project',
    config: { apiVersion: 'apifirst/v1', project: { name: 'library-api', contract: 'openapi.yaml' }, modules: [], targets: [{ id: 'strict-client', generator: 'strict', language: { name: 'strict', version: '1' }, artifact: {} }] },
    configFile: '/project/apifirst.yaml',
    contractFile: '/project/openapi.yaml',
    releaseDir: '/project/release',
    changesDir: '/project/changes',
    buildDir: '/project/build',
  } as Project;
  const modules: LoadedModules = { packs: { strict: '1.0.0' }, generators: new Map([['strict', { generator: strict, module: 'strict', moduleVersion: '1.0.0' }]]), rules: [] };
  const contract = { bundle: { document: libraryDocument() }, model: libraryModel(), digest: 'sha256:test' } as LoadedContract;
  assert.deepEqual(await checkTargets(project, contract, modules), [
    { rule: 'target/strict-client', severity: 'error', pointer: '/components/schemas/Book', message: 'Schema name "Book" is reserved in this language; rename the schema.' },
  ]);
});
