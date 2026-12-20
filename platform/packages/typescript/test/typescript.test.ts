import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { SAMPLE_CONTRACT, generateForTest, publishedContractForTest } from '@api-first/core/testing';
import { parse as parseScript } from 'acorn';
import pack from '../src/index.js';

const react = (version: string, typescript = '6.0', extra: { contract?: string; prerelease?: string } = {}) =>
  generateForTest({ pack, target: { generator: 'typescript-react-client', language: { name: 'typescript', version: typescript }, framework: { name: 'react', version }, artifact: { name: '@example/library-react' } }, ...extra });
const angular = (version: string, typescript: string) =>
  generateForTest({ pack, target: { generator: 'typescript-angular-client', language: { name: 'typescript', version: typescript }, framework: { name: 'angular', version }, artifact: { name: '@example/library-angular' } } });
const javascript = (version = '2017', artifact: Record<string, string> = { name: '@example/library-js' }, extra: { contract?: string } = {}) =>
  generateForTest({ pack, target: { generator: 'javascript-client', language: { name: 'javascript', version }, artifact }, ...extra });
const hono = (version = '4', typescript = '6.0', extra: { contract?: string } = {}) =>
  generateForTest({ pack, target: { generator: 'typescript-hono-server', language: { name: 'typescript', version: typescript }, framework: { name: 'hono', version }, artifact: { name: '@example/library-hono' } }, ...extra });
const backend = (typescript = '6.0', extra: { contract?: string; prerelease?: string; license?: string } = {}) =>
  generateForTest({ pack, target: { generator: 'typescript-client', language: { name: 'typescript', version: typescript }, artifact: { name: '@example/library-client' } }, ...extra });
type Library = Awaited<ReturnType<typeof react>>;
const file = (library: Library, path: string): string => {
  const content = library.files.get(path);
  assert.ok(content !== undefined, `${path} was not generated; files: ${[...library.files.keys()].join(', ')}`);
  return content;
};
const manifest = (library: Library) => JSON.parse(file(library, 'package.json')) as { version: string; license: string; peerDependencies: Record<string, string>; devDependencies: Record<string, string> };

test('models express optional, nullable and tri-state properties in the type system', async () => {
  const models = file(await react('19'), 'src/models.ts');
  assert.match(models, /export interface BookPatch \{\n(?:.*\n)*? {2}title\?: string;\n(?:.*\n)*? {2}subtitle\?: string \| null;\n\}/);
  assert.match(models, /export interface Book \{\n(?:.*\n)*? {2}id: string;/);
  assert.match(models, /export const BookStatus = \{\n {2}Draft: "DRAFT",\n {2}Published: "PUBLISHED",\n\} as const;/);
  assert.match(models, /export type BookStatus = \(typeof BookStatus\)\[keyof typeof BookStatus\];/);
  assert.match(models, /export type Cover = Hardcover \| Paperback;/);
  assert.match(models, /export interface Hardcover \{\n {2}kind: "HARD";/, 'the discriminator is a literal type, so the union narrows');
  assert.match(models, /export interface ListBooksParams \{/);
});

test('React: the profile follows the React version and pins its toolchain', async () => {
  const react18 = await react('18', '5.9');
  const react19 = await react('19', '6.0');
  assert.equal(react18.target.profile.id, 'react18');
  assert.equal(react19.target.profile.id, 'react19');
  assert.match(file(react18, 'src/react.ts'), /createElement\(ApiClientContext\.Provider, \{ value: client \}, children\)/);
  assert.match(file(react19, 'src/react.ts'), /createElement\(ApiClientContext, \{ value: client \}, children\)/);
  assert.deepEqual(manifest(react18).peerDependencies, { react: '>=18 <19' });
  assert.equal(manifest(react18).devDependencies.react, '18.3.1');
  assert.equal(manifest(react18).devDependencies.typescript, '5.9.3');
  assert.equal(manifest(react19).devDependencies.react, '19.3.1');
  assert.equal(manifest(react19).devDependencies.typescript, '6.0.3');
  await assert.rejects(react('17'), /no profile for typescript 6\.0 with react 17/);
  await assert.rejects(react('19', '7.2'), /no profile for typescript 7\.2 with react 19/);
});

test('React: one hook per operation, queries for GET and mutations for the rest', async () => {
  const hooks = file(await react('19'), 'src/react.ts');
  assert.match(hooks, /^'use client';/);
  assert.match(hooks, /export function useListBooks\(params: ListBooksParams = \{\}, options\?: QueryOptions\): QueryResult<BookPage>/);
  assert.match(hooks, /export function useGetBook\(bookId: string, options\?: QueryOptions\): QueryResult<Book>/);
  assert.match(hooks, /export function useUpdateBook\(\): MutationResult<\[bookId: string, body: BookPatch\], Book>/);
  assert.match(file(await react('19'), 'src/api.ts'), /listBooks\(params: ListBooksParams = \{\}, options\?: RequestOptions\): Promise<BookPage>/);
});

test('Angular: each major only accepts the TypeScript versions it compiles with', async () => {
  assert.equal((await angular('22', '6.0')).target.profile.id, 'angular22');
  assert.equal((await angular('21', '5.9')).target.profile.id, 'angular21');
  assert.equal((await angular('20', '5.9')).target.profile.id, 'angular20');
  assert.equal((await angular('19', '5.8')).target.profile.id, 'angular19');
  await assert.rejects(angular('22', '5.9'), /no profile for typescript 5\.9 with angular 22/);
  await assert.rejects(angular('19', '6.0'), /no profile for typescript 6\.0 with angular 19/);
  await assert.rejects(angular('18', '5.5'), /Available profiles:\n {2}- angular19/);

  const library = await angular('20', '5.9');
  assert.deepEqual(manifest(library).peerDependencies, { '@angular/common': '>=20.0.0', '@angular/core': '>=20.0.0', rxjs: '^7.4.0' });
  assert.equal(manifest(library).devDependencies['@angular/core'], '20.3.35');
  assert.equal(manifest(library).devDependencies['ng-packagr'], '20.3.2');
  assert.equal(manifest(library).devDependencies.typescript, '5.9.3');
});

test('Angular: injectable services over HttpClient with a typed configuration provider', async () => {
  const library = await angular('22', '6.0');
  const api = file(library, 'src/public-api.ts');
  assert.match(api, /@Injectable\(\{ providedIn: 'root' \}\)\nexport class BooksApi \{\n {2}private readonly http = inject\(HttpClient\);\n {2}private readonly config = inject\(LIBRARY_API_CONFIG\);/);
  assert.match(api, /updateBook\(bookId: string, body: BookPatch, options\?: ApiRequestOptions\): Observable<Book>/);
  assert.match(api, /export function provideLibraryApi\(config: LibraryApiConfig\): EnvironmentProviders/);
  assert.match(api, /export interface BookPatch \{/);
  assert.doesNotMatch(api, /from '\.\//, 'one module without relative imports builds with every ng-packagr');
  assert.deepEqual([...library.files.keys()].filter((path) => path.startsWith('src/')), ['src/public-api.ts']);
  assert.match(file(library, 'tsconfig.json'), /"compilationMode": "partial"/);
  assert.deepEqual(library.artifact.env, { CICD_PACKAGE_KIND: 'library', CICD_NODE_PUBLISH_DIR: 'dist' }, 'ci-cd packs and publishes dist/, which ng-packagr builds');
});

test('generation is deterministic and versions follow npm conventions', async () => {
  const [first, second] = [await react('19'), await react('19')];
  assert.deepEqual([...first.files], [...second.files]);
  assert.equal(manifest(await react('19', '6.0', { prerelease: 'dev.5' })).version, '1.0.0-dev.5');
});

test('the public surface reflects names and types of the generated code', async () => {
  const { symbols } = (await react('19')).surface;
  assert.equal(symbols['api:Books.listBooks'], 'listBooks(params?: ListBooksParams): Promise<BookPage>');
  assert.equal(symbols['model:Book.pages'], 'number');
  assert.equal(symbols['hook:useListBooks'], 'query hook');
  assert.equal((await angular('22', '6.0')).surface.symbols['api:Books.listBooks'], 'listBooks(params?: ListBooksParams): Observable<BookPage>');

  // int32 to int64 changes nothing in TypeScript (both are number), unlike in Java.
  const widened = await react('19', '6.0', { contract: SAMPLE_CONTRACT.replace('pages: { type: integer, format: int32, minimum: 1 }\n        status', 'pages: { type: integer, format: int64, minimum: 1 }\n        status') });
  assert.equal(widened.surface.symbols['model:Book.pages'], 'number');
});

test('Hono: one interface per tag; implementations receive path parameters, body, params and the context', async () => {
  const library = await hono();
  assert.equal(library.target.profile.id, 'hono4');
  const api = file(library, 'src/api.ts');
  assert.match(api, /export interface BooksApi<E extends Env = Env> \{/);
  assert.match(api, /listBooks\(params: ListBooksParams, c: Context<E>\): Awaitable<BookPage>;/);
  assert.match(api, /updateBook\(bookId: string, body: BookPatch, c: Context<E>\): Awaitable<Book>;/);
  assert.match(api, /export interface Apis<E extends Env = Env> \{\n {2}books\?: BooksApi<E>;\n\}/);
  // The server fills in defaults: page and size are always there, status may be missing.
  const models = file(library, 'src/models.ts');
  assert.match(models, /export interface ListBooksParams \{\n(?:.*\n)*? {2}status\?: BookStatus;\n(?:.*\n)*? {2}page: number;\n(?:.*\n)*? {2}size: number;\n\}/);
});

test('Hono: routes and schemas are data interpreted by a fixed runtime', async () => {
  const library = await hono();
  const routes = file(library, 'src/routes.ts');
  const operations = [...routes.matchAll(/"operationId":"(\w+)"/g)].map((match) => match[1]);
  assert.deepEqual(operations, ['listBooks', 'createBook', 'getBook', 'updateBook'], 'static paths are registered before parameterised ones');
  assert.match(routes, /"routePath":"\/books\/:bookId"/);
  assert.match(routes, /\{"name":"size","key":"size","in":"query","required":false,"explode":true,"type":\{"kind":"integer","minimum":1,"maximum":100\},"default":20\}/);
  assert.match(routes, /"security":\[\{"bearerAuth":\[\]\}\]/);
  const schemas = file(library, 'src/schemas.ts');
  assert.match(schemas, /"isbn",\{"kind":"string","pattern":"\^\[0-9\]\{13\}\$"\},true\]/);
  assert.match(schemas, /"kind":"string","values":\["HARD"\]/, 'the discriminator of a variant only accepts its own value');
  assert.match(schemas, /"subtitle",\{"kind":"string","maxLength":200,"nullable":true\},false\]/);
  assert.equal(file(library, 'src/runtime.ts'), file(await hono('4', '6.0', { contract: SAMPLE_CONTRACT.replace('title: Library API', 'title: Other API') }), 'src/runtime.ts'), 'the runtime does not depend on the contract');
  assert.match(file(library, 'test/server.test.ts'), /test\('BooksApi\.createBook: a body without its required properties is rejected'/);
});

test('Hono: toolchain, compatibility range and public surface', async () => {
  const library = await hono();
  assert.deepEqual(manifest(library).peerDependencies, { hono: '^4.13.0' });
  assert.equal(manifest(library).devDependencies.hono, '4.13.23');
  assert.equal(manifest(library).devDependencies.typescript, '6.0.3');
  assert.equal((await hono('4', '5.5')).target.profile.id, 'hono4');
  await assert.rejects(hono('3'), /no profile for typescript 6\.0 with hono 3/);
  const { symbols } = library.surface;
  assert.equal(symbols['api:Books.listBooks'], 'listBooks(params: ListBooksParams, c: Context): Awaitable<BookPage>');
  assert.equal(symbols['params:ListBooksParams.size'], 'size: number');
  assert.equal(symbols['params:ListBooksParams.status'], 'status?: BookStatus');
  assert.equal(symbols['apis:books'], 'BooksApi');
  assert.equal(symbols['requires:hono'], '^4.13.0');
  assert.deepEqual([...(await hono()).files], [...library.files], 'generation is deterministic');
});

test('Hono: the package ships the bundled contract of its version as openapi.json', async () => {
  const library = await hono();
  assert.equal(file(library, 'openapi.json'), publishedContractForTest());
  assert.equal(JSON.parse(file(library, 'openapi.json')).info.version, '1.0.0');
  const pkg = JSON.parse(file(library, 'package.json')) as { exports: Record<string, unknown>; files: string[] };
  assert.equal(pkg.exports['./openapi.json'], './openapi.json', 'require.resolve("<package>/openapi.json") finds it');
  assert.deepEqual(pkg.files, ['dist', 'openapi.json'], 'npm pack includes it');
  const prerelease = await generateForTest({ pack, target: { generator: 'typescript-hono-server', language: { name: 'typescript', version: '6.0' }, framework: { name: 'hono', version: '4' }, artifact: { name: '@example/library-hono' } }, version: '1.4.0', prerelease: 'dev.3' });
  assert.equal(JSON.parse(file(prerelease, 'openapi.json')).info.version, '1.4.0-dev.3', 'the contract carries the version of the library');
  assert.ok(!(await backend()).files.has('openapi.json'), 'client libraries do not ship it');
});

test('TypeScript 7 (native compiler): 7.0 and the 7.1 beta for React and Hono, not for Angular', async () => {
  assert.equal(manifest(await react('19', '7.0')).devDependencies.typescript, '7.0.2');
  assert.equal(manifest(await react('18', '7.1')).devDependencies.typescript, '7.1.0-beta');
  assert.equal(manifest(await hono('4', '7.1')).devDependencies.typescript, '7.1.0-beta');
  assert.equal(manifest(await hono('4', '7.1.0-rc')).devDependencies.typescript, '7.1.0-rc', 'an exact version, prerelease included, is used as is');
  await assert.rejects(angular('22', '7.0'), /no profile for typescript 7\.0 with angular 22/, 'the Angular compiler still needs TypeScript 6.0');
});

test('package.json declares project.license, or UNLICENSED', async () => {
  const license = (library: Library) => (JSON.parse(file(library, 'package.json')) as { license: string }).license;
  assert.equal(license(await react('19')), 'UNLICENSED');
  assert.equal(license(await hono()), 'UNLICENSED');
  const targets = [
    ['typescript-react-client', { name: 'react', version: '19' }],
    ['typescript-angular-client', { name: 'angular', version: '22' }],
    ['typescript-hono-server', { name: 'hono', version: '4' }],
  ] as const;
  for (const [generator, framework] of targets) {
    const library = await generateForTest({ pack, target: { generator, language: { name: 'typescript', version: '6.0' }, framework, artifact: { name: '@example/library' } }, license: 'MIT' });
    assert.equal(license(library), 'MIT', generator);
  }
  assert.equal(license(await javascript()), 'UNLICENSED');
  assert.equal(license(await generateForTest({ pack, target: { generator: 'javascript-client', language: { name: 'javascript', version: '2017' }, artifact: { name: '@example/library' } }, license: 'MIT' })), 'MIT');
});

test('events: catalog, optional handler methods and a validating dispatcher in every library; a publisher in Hono', async () => {
  for (const generator of pack.generators!) assert.deepEqual(generator.features, ['events'], generator.id);
  const client = await react('19');
  const events = file(client, 'src/events.ts');
  assert.match(events, /"book\.published": \{ operationId: "bookPublished", schema: "Book", contentType: "application\/json", deprecated: false \}/);
  assert.match(events, /bookPublished\?\(payload: Book\): void \| Promise<void>;/);
  assert.match(events, /export class EventDispatcher/);
  assert.doesNotMatch(events, /EventPublisher/, 'clients do not publish');
  assert.match(file(client, 'src/schemas.ts'), /BookWithdrawal:/);
  assert.doesNotMatch(file(client, 'src/schemas.ts'), /BookPage:/, 'clients only validate the schemas of the events');
  assert.match(file(client, 'src/index.ts'), /export \* from '\.\/events\.js';/);
  assert.ok(client.files.has('test/events.test.ts'));
  assert.equal(client.surface.symbols['event:book.withdrawn'], 'bookWithdrawn?(payload: BookWithdrawal): void | Promise<void>');

  const server = await hono();
  assert.match(file(server, 'src/events.ts'), /export class EventPublisher/);
  assert.equal(server.surface.symbols['publisher:book.published'], 'bookPublished(payload: Book): Promise<void>');
  assert.match(file(server, 'src/schemas.ts'), /BookPage:/, 'the server validates requests with every schema');

  const single = file(await angular('22', '6.0'), 'src/public-api.ts');
  assert.match(single, /-{64} events/);
  assert.match(single, /^function check\(/m, 'the helpers of the validation runtime stay private in a single module');
});

// ---------------------------------------------------------------- JavaScript client

/** Loads the UMD file as a classic <script> does: no module loader, the library becomes a global. */
function loadScript(source: string, global: string): Record<string, any> {
  // What a browser page provides besides ECMAScript; fetch comes from the configuration of each client.
  const context = vm.createContext({ setTimeout, clearTimeout, AbortController, Blob, FormData, URLSearchParams });
  vm.runInContext(source, context);
  return (context as Record<string, any>)[global];
}

/**
 * Syntax newer than ECMAScript 2017 in a JavaScript source, as "line: error": acorn parses it as a
 * classic script of ECMAScript 2017, as the tests of the generated library do (test/script.test.js).
 */
function newerThanEs2017(source: string): string[] {
  try {
    parseScript(source, { ecmaVersion: 2017, sourceType: 'script' });
    return [];
  } catch (error) {
    const { loc, message } = error as { loc?: { line: number }; message: string };
    return [`${loc?.line ?? '?'}: ${message}`];
  }
}

/**
 * Type-checks TypeScript sources against the declarations, as a consumer of the library would: the
 * files (absolute paths) are written to a temporary directory and checked with the tsc of the
 * platform. Returns "<file>: <message>" for each error.
 */
function typeCheck(files: Record<string, string>): string[] {
  const dir = mkdtempSync(path.join(tmpdir(), 'typescript-check-'));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
  // The declarations are a root too: a script only sees the UMD global of files in the program.
  const compilerOptions = { strict: true, noEmit: true, target: 'es2017', lib: ['es2017', 'dom'], types: [], module: 'esnext', moduleResolution: 'bundler', skipLibCheck: false };
  writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions, files: Object.keys(files).map((name) => `.${name}`) }));
  const tsc = path.join(path.dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin/tsc');
  const result = spawnSync(process.execPath, [tsc, '-p', 'tsconfig.json', '--pretty', 'false'], { cwd: dir, encoding: 'utf8' });
  if (result.status !== 0 && !/error TS\d+/.test(result.stdout)) throw new Error(`tsc failed: ${result.stdout}${result.stderr}`);
  return [...result.stdout.matchAll(/^(.+?)\(\d+,\d+\): error (TS\d+: .*)$/gm)].map((match) => `/${match[1]!.replace(/^\.?\//, '')}: ${match[2]}`);
}

test('JavaScript: the profile follows the ECMAScript edition; one UMD file, its declarations and tests', async () => {
  for (const version of ['2017', '2022', '2025']) assert.equal((await javascript(version)).target.profile.id, 'es2017', version);
  await assert.rejects(javascript('2015'), /no profile for javascript 2015/);
  const library = await javascript();
  assert.deepEqual([...library.files.keys()].sort(), ['.tool-versions', 'README.md', 'dist/library-js.d.ts', 'dist/library-js.js', 'package.json', 'test/client.test.js', 'test/events.test.js', 'test/script.test.js', 'tsconfig.json']);
  const pkg = JSON.parse(file(library, 'package.json')) as Record<string, unknown>;
  assert.equal(pkg.main, 'dist/library-js.js');
  assert.equal(pkg.browser, 'dist/library-js.js');
  assert.equal(pkg.types, 'dist/library-js.d.ts');
  assert.equal(pkg.dependencies, undefined, 'the library has no dependencies');
  assert.deepEqual(pkg.devDependencies, { acorn: '8.19.2', typescript: '6.0.3' });
  assert.deepEqual(library.artifact.toolchain, { node: '26.15.0' });
  assert.equal(file(library, '.tool-versions'), 'nodejs 26.15.0\n');
  assert.match(file(library, 'tsconfig.json'), /"skipLibCheck": false/, 'the declarations are what tsc checks');
  assert.match(file(library, 'test/script.test.js'), /acorn\.parse\(source, \{ ecmaVersion: 2017, sourceType: 'script' \}\)/);
});

test('JavaScript: the library is ECMAScript 2017 and a <script> defines its global', async () => {
  const source = file(await javascript(), 'dist/library-js.js');
  assert.deepEqual(newerThanEs2017(source), []);
  const library = loadScript(source, 'LibraryJs');
  assert.deepEqual(Object.keys(library), ['ApiClient', 'ApiError', 'TimeoutError', 'BooksApi', 'Availability', 'BookStatus', 'SortOrder', 'EVENTS', 'EventDispatcher', 'InvalidEventError', 'UnknownEventError', 'API_INFO']);
  assert.equal(library.BookStatus.Draft, 'DRAFT');
  assert.ok(Object.isFrozen(library.BookStatus));

  const custom = await javascript('2017', { name: '@example/library-js', global: 'Library' });
  assert.equal(typeof loadScript(file(custom, 'dist/library-js.js'), 'Library').ApiClient, 'function');
  assert.match(file(custom, 'dist/library-js.d.ts'), /^export as namespace Library;$/m);
  await assert.rejects(javascript('2017', { name: '@example/library-js', global: 'window' }), /would replace a global of the platform/);
  await assert.rejects(javascript('2017', { name: '@example/library-js', global: 'not-valid' }), /must match pattern/);
  await assert.rejects(javascript('2017', { name: '@example/library-js' }, { contract: SAMPLE_CONTRACT.replace(/\bBookPage\b/g, 'ApiClient') }), /Schema name "ApiClient" collides with a declaration of the JavaScript client/);
});

test('JavaScript: the client sends the request the contract describes, with timeouts and argument checks', async () => {
  const library = loadScript(file(await javascript(), 'dist/library-js.js'), 'LibraryJs');
  const sent: Array<{ url: string; init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal } }> = [];
  const client = new library.ApiClient({
    baseUrl: 'https://api.example.com/v1/',
    credentials: { bearerAuth: () => Promise.resolve('secret') },
    fetch: async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
      sent.push({ url, init });
      return new Response(JSON.stringify({ items: [], page: 0, size: 20, totalItems: 0 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  const books = new library.BooksApi(client);
  assert.deepEqual(await books.listBooks({ status: 'DRAFT', size: 20 }), { items: [], page: 0, size: 20, totalItems: 0 });
  assert.equal(sent[0]!.url, 'https://api.example.com/v1/books?status=DRAFT&size=20');
  assert.equal(sent[0]!.init.method, 'GET');
  assert.equal(sent[0]!.init.headers['Authorization'], 'Bearer secret');
  await books.updateBook('b 1', { subtitle: null });
  assert.equal(sent[1]!.url, 'https://api.example.com/v1/books/b%201');
  assert.equal(sent[1]!.init.body, '{"subtitle":null}');
  assert.equal(sent[1]!.init.headers['Content-Type'], 'application/merge-patch+json');
  // Errors come from the realm of the script (another TypeError constructor): compare by name.
  await assert.rejects(books.getBook(undefined), (error: Error) => error.name === 'TypeError' && error.message === 'getBook: bookId is required');
  assert.equal(sent.length, 2, 'nothing is sent without a required argument');

  const failing = new library.BooksApi(new library.ApiClient({ baseUrl: 'https://api.example.com', fetch: async () => new Response('{"title":"Not found","status":404}', { status: 404, headers: { 'Content-Type': 'application/problem+json' } }) }));
  await assert.rejects(failing.getBook('x'), (error: { status: number; body: unknown }) => error instanceof library.ApiError && error.status === 404 && (error.body as { title: string }).title === 'Not found');

  let aborted = false;
  const hanging = (_url: string, init: { signal: AbortSignal }) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error(String((aborted = true))))));
  const slow = new library.BooksApi(new library.ApiClient({ baseUrl: 'https://api.example.com', timeout: 5, fetch: hanging }));
  await assert.rejects(slow.getBook('x'), (error: { timeout: number }) => error instanceof library.TimeoutError && error.timeout === 5);
  assert.ok(aborted, 'the request is aborted when the timeout expires');
});

test('JavaScript: the declarations type a module import and the global of a <script>', async () => {
  const library = await javascript();
  const declarations = file(library, 'dist/library-js.d.ts');
  assert.match(declarations, /^export as namespace LibraryJs;$/m);
  assert.match(declarations, /export declare const BookStatus: \{\n {2}readonly Draft: "DRAFT";\n {2}readonly Published: "PUBLISHED";\n\};/);
  assert.match(declarations, /listBooks\(params\?: ListBooksParams, options\?: RequestOptions\): Promise<BookPage>;/);
  assert.match(declarations, /export declare class EventDispatcher \{/);
  const usage = {
    '/app/library-js.d.ts': declarations,
    '/app/module.ts': `import { ApiClient, BooksApi, BookStatus, TimeoutError, type Book } from './library-js';
const client = new ApiClient({ baseUrl: 'https://api.example.com', timeout: 1000, credentials: { bearerAuth: () => 'token' } });
const book: Promise<Book> = new BooksApi(client).getBook('id', { timeout: 10 });
const status: BookStatus = BookStatus.Draft;
export { book, status, TimeoutError };
`,
    '/app/script.ts': `const client = new LibraryJs.ApiClient({ baseUrl: 'https://api.example.com' });
new LibraryJs.BooksApi(client).listBooks({ status: LibraryJs.BookStatus.Published }).then((page) => page.items.length);
new LibraryJs.EventDispatcher({ bookPublished: (book) => void book.title });
`,
    '/app/wrong.ts': `import { ApiClient, BooksApi } from './library-js';
new BooksApi(new ApiClient({ baseUrl: 'x' })).getBook(42);
`,
  };
  const errors = typeCheck(usage);
  assert.deepEqual(errors.filter((error) => !error.startsWith('/app/wrong.ts')), []);
  assert.equal(errors.filter((error) => error.startsWith('/app/wrong.ts')).length, 1, 'a wrong argument is a type error');
});

test('JavaScript: public surface, determinism and the event tests without types', async () => {
  const library = await javascript();
  const { symbols } = library.surface;
  assert.equal(symbols['api:Books.listBooks'], 'listBooks(params?: ListBooksParams): Promise<BookPage>');
  assert.equal(symbols['model:Book.pages'], 'number');
  assert.equal(symbols['event:book.published'], 'bookPublished?(payload: Book): void | Promise<void>');
  assert.equal(symbols['client:global'], 'LibraryJs');
  assert.equal(symbols['requires:ecmascript'], '2017');
  assert.equal(symbols['client:credentials.bearerAuth'], 'bearerAuth');
  assert.deepEqual([...(await javascript()).files], [...library.files], 'generation is deterministic');
  const events = file(library, 'test/events.test.js');
  assert.match(events, /^'use strict';$/m);
  assert.match(events, /require\('\.\.\/dist\/library-js\.js'\)/);
  assert.doesNotMatch(events, /: unknown/);
  assert.doesNotMatch(file(library, 'test/client.test.js'), / as (string|File|Blob|\{)/);
});

test('TypeScript client for backends: the client of React without React, compiled against Node.js', async () => {
  const library = await backend();
  assert.equal(library.target.profile.id, 'fetch');
  const pkg = JSON.parse(file(library, 'package.json')) as Record<string, unknown>;
  assert.deepEqual(Object.keys(pkg.exports as object), ['.']);
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.peerDependencies, undefined);
  assert.deepEqual(pkg.devDependencies, { '@types/node': '26.6.11', typescript: '6.0.3' });
  assert.deepEqual(pkg.engines, { node: '>=22' });
  const { compilerOptions } = JSON.parse(file(library, 'tsconfig.json')) as { compilerOptions: { lib: string[]; types: string[] } };
  assert.deepEqual(compilerOptions.lib, ['ES2022'], 'without the DOM library');
  assert.deepEqual(compilerOptions.types, ['node']);
  assert.deepEqual([...library.files.keys()].filter((path) => /react|jsdom|dom/.test(path)), []);
  // The same models, API classes and request cases as the client of React.
  const browser = await react('19');
  assert.equal(file(library, 'src/models.ts'), file(browser, 'src/models.ts'));
  assert.match(file(library, 'src/api.ts'), /listBooks\(params: ListBooksParams = \{\}, options\?: RequestOptions\): Promise<BookPage>/);
  assert.ok(file(library, 'test/client.test.ts').includes(file(browser, 'test/client.test.ts').split("test('BooksApi.listBooks'")[1]!.split('\ntest(')[0]!));
  assert.equal(manifest(await backend('7.0')).devDependencies.typescript, '7.0.2');
  await assert.rejects(backend('7.2'), /no profile for typescript 7\.2/);
});

test('TypeScript client for backends: redirections are not followed and requests time out', async () => {
  const library = await backend();
  const client = file(library, 'src/client.ts');
  assert.match(client, /redirect: 'manual',/);
  assert.match(client, /export class TimeoutError extends Error/);
  assert.match(client, /export interface ApiClientConfig \{(?:\n.*)*?\n {2}timeout\?: number;\n\}/);
  assert.match(client, /export interface RequestOptions \{(?:\n.*)*?\n {2}timeout\?: number;\n\}/);
  assert.match(client, /AbortSignal\.any\(\[options\.signal, expiry\]\)/);
  assert.match(file(library, 'src/api.ts'), /@throws TimeoutError when the request takes longer than its timeout/);
  assert.doesNotMatch(file(await react('19'), 'src/client.ts'), /redirect: 'manual'|TimeoutError|timeout/, 'in a browser fetch follows redirections and hides them');
  const tests = file(library, 'test/client.test.ts');
  assert.match(tests, /redirections are never followed: one the operation does not declare is an ApiError/);
  assert.match(tests, /assert\.equal\(last\.redirect, 'manual'\);/);
  assert.match(tests, /a request that takes longer than its timeout is aborted with a TimeoutError/);
});

test('TypeScript client for backends: public surface, license and determinism', async () => {
  const library = await backend();
  const { symbols } = library.surface;
  assert.equal(symbols['api:Books.listBooks'], 'listBooks(params?: ListBooksParams): Promise<BookPage>');
  assert.equal(symbols['model:Book.pages'], 'number');
  assert.equal(symbols['event:book.published'], 'bookPublished?(payload: Book): void | Promise<void>');
  assert.equal(symbols['client:credentials.bearerAuth'], 'bearerAuth');
  assert.equal(symbols['requires:node'], '>=22');
  assert.deepEqual(Object.keys(symbols).filter((symbol) => symbol.startsWith('hook:')), []);
  assert.ok(library.files.has('test/events.test.ts'));
  assert.deepEqual([...(await backend()).files], [...library.files], 'generation is deterministic');
  assert.equal(manifest(await backend('6.0', { prerelease: 'dev.5' })).version, '1.0.0-dev.5');
  assert.equal(manifest(library).license, 'UNLICENSED');
  assert.equal(manifest(await backend('6.0', { license: 'MIT' })).license, 'MIT');
});
