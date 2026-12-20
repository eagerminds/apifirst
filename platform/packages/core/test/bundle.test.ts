import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { bundleContract } from '../src/contract/bundle.js';
import { tempDir } from './support/fixture.js';

const ROOT = `
openapi: 3.1.0
info: { title: Pets, version: 1.0.0 }
paths:
  /pets:
    $ref: ./paths/pets.yaml
`;

const MODULAR = {
  'openapi.yaml': ROOT,
  'paths/pets.yaml': `
get:
  operationId: listPets
  parameters:
    - $ref: ../components/parameters/Limit.yaml
  responses:
    '200':
      description: Pets.
      content:
        application/json:
          schema:
            type: array
            items:
              $ref: ../components/schemas/Pet.yaml
`,
  'components/parameters/Limit.yaml': `
name: limit
in: query
schema: { type: integer }
`,
  'components/schemas/Pet.yaml': `
type: object
properties:
  name: { type: string }
  parent:
    $ref: ./Pet.yaml
  toy:
    $ref: ./Toy.yaml
`,
  'components/schemas/Toy.yaml': `
oneOf:
  - $ref: ./Ball.yaml
discriminator:
  propertyName: kind
  mapping:
    BALL: ./Ball.yaml
`,
  'components/schemas/Ball.yaml': `
type: object
properties:
  kind: { type: string }
`,
};

test('hoists external files into components named after the file', () => {
  const dir = tempDir(MODULAR);
  const { document, files } = bundleContract(path.join(dir, 'openapi.yaml'));
  const components = document.components as Record<string, Record<string, any>>;

  assert.deepEqual(Object.keys(components.schemas!), ['Ball', 'Pet', 'Toy']);
  assert.deepEqual(Object.keys(components.parameters!), ['Limit']);
  const operation = (document.paths as any)['/pets'].get;
  assert.equal(operation.parameters[0].$ref, '#/components/parameters/Limit');
  assert.equal(operation.responses['200'].content['application/json'].schema.items.$ref, '#/components/schemas/Pet');
  assert.equal(files.length, 6);
});

test('keeps recursive schemas as references and rewrites discriminator mappings', () => {
  const dir = tempDir(MODULAR);
  const { document } = bundleContract(path.join(dir, 'openapi.yaml'));
  const schemas = (document.components as any).schemas;
  assert.equal(schemas.Pet.properties.parent.$ref, '#/components/schemas/Pet');
  assert.deepEqual(schemas.Toy.discriminator.mapping, { BALL: '#/components/schemas/Ball' });
});

test('uses the name registered in the root document over the file name', () => {
  const dir = tempDir({
    ...MODULAR,
    'openapi.yaml': `${ROOT}components:\n  schemas:\n    Animal:\n      $ref: ./components/schemas/Pet.yaml\n`,
  });
  const { document } = bundleContract(path.join(dir, 'openapi.yaml'));
  const schemas = (document.components as any).schemas;
  assert.deepEqual(Object.keys(schemas), ['Animal', 'Ball', 'Toy']);
  assert.equal(schemas.Animal.properties.parent.$ref, '#/components/schemas/Animal');
});

test('is deterministic: the same contract always bundles to the same document', () => {
  const dir = tempDir(MODULAR);
  const first = JSON.stringify(bundleContract(path.join(dir, 'openapi.yaml')).document);
  const second = JSON.stringify(bundleContract(path.join(dir, 'openapi.yaml')).document);
  assert.equal(first, second);
});

test('maps bundled pointers back to the source file and line', () => {
  const dir = tempDir(MODULAR);
  const bundle = bundleContract(path.join(dir, 'openapi.yaml'));
  assert.deepEqual(bundle.locate('/components/schemas/Pet/properties/name'), { file: 'components/schemas/Pet.yaml', line: 4 });
  assert.deepEqual(bundle.locate('/paths/~1pets/get/operationId'), { file: 'paths/pets.yaml', line: 3 });
  assert.equal(bundle.locate('/info/title').file, 'openapi.yaml');
});

test('rejects two different files that would produce the same component name', () => {
  const dir = tempDir({
    ...MODULAR,
    'other/Pet.yaml': 'type: object\n',
    'components/schemas/Ball.yaml': 'type: object\nproperties:\n  owner:\n    $ref: ../../other/Pet.yaml\n',
  });
  assert.throws(() => bundleContract(path.join(dir, 'openapi.yaml')), /Component name clash in components\.schemas: "Pet"/);
});

test('reports unresolved references with the file that contains them', () => {
  const dir = tempDir({ ...MODULAR, 'components/schemas/Toy.yaml': 'oneOf:\n  - $ref: ./Missing.yaml\n' });
  assert.throws(() => bundleContract(path.join(dir, 'openapi.yaml')), /Cannot read contract file: .*Missing\.yaml/);
});

test('reports invalid YAML with its line', () => {
  const dir = tempDir({ ...MODULAR, 'components/schemas/Ball.yaml': 'type: object\n  bad: [unclosed\n' });
  assert.throws(() => bundleContract(path.join(dir, 'openapi.yaml')), /Invalid YAML in .*Ball\.yaml:\d+/);
});

test('no file of the contract may be outside the project directory, not even through a symbolic link', () => {
  const dir = tempDir({
    'outside.yaml': 'type: string\n',
    'project/openapi/openapi.yaml': ROOT.replace('./paths/pets.yaml', '../shared/pets.yaml'),
    'project/shared/pets.yaml': MODULAR['paths/pets.yaml'].replaceAll('../components/', '../openapi/components/'),
    ...Object.fromEntries(Object.entries(MODULAR).filter(([file]) => file.startsWith('components/')).map(([file, content]) => [`project/openapi/${file}`, content])),
  });
  const root = path.join(dir, 'project/openapi/openapi.yaml');
  // Inside the project, a file next to the contract directory is fine.
  assert.ok(bundleContract(root, path.join(dir, 'project')).document.components);
  // By default the boundary is the directory of the root file.
  assert.throws(() => bundleContract(root), /\$ref "\.\.\/shared\/pets\.yaml" in openapi\.yaml points outside the project directory/);

  const escape = path.join(dir, 'project/openapi/components/schemas/Pet.yaml');
  writeFileSync(escape, 'type: object\nproperties:\n  secret:\n    $ref: ../../../../outside.yaml\n');
  assert.throws(() => bundleContract(root, path.join(dir, 'project')), /points outside the project directory/);

  mkdirSync(path.join(dir, 'project/openapi/links'));
  symlinkSync(path.join(dir, 'outside.yaml'), path.join(dir, 'project/openapi/links/Secret.yaml'));
  writeFileSync(escape, 'type: object\nproperties:\n  secret:\n    $ref: ../../links/Secret.yaml\n');
  assert.throws(() => bundleContract(root, path.join(dir, 'project')), /points outside the project directory/);
  assert.throws(() => bundleContract(path.join(dir, 'outside.yaml'), path.join(dir, 'project')), /is outside the project directory/);
});
