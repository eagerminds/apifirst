import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SAMPLE_CONTRACT, generateForTest, publishedContractForTest } from '@api-first/core/testing';
import pack from '../src/index.js';

const artifact = { name: 'example/library-api', namespace: 'Example\\Library' };
const server = (php: string, framework?: { name: string; version: string }) =>
  generateForTest({ pack, target: { generator: 'php-server', language: { name: 'php', version: php }, ...(framework ? { framework } : {}), artifact } });
const client = (php: string, extra: { contract?: string; prerelease?: string } = {}) =>
  generateForTest({ pack, target: { generator: 'php-client', language: { name: 'php', version: php }, artifact }, ...extra });
type Library = Awaited<ReturnType<typeof client>>;
const file = (library: Library, path: string): string => {
  const content = library.files.get(path);
  assert.ok(content !== undefined, `${path} was not generated; files: ${[...library.files.keys()].join(', ')}`);
  return content;
};
const composer = (library: Library) => JSON.parse(file(library, 'composer.json')) as { type: string; version: string; require: Record<string, string>; 'require-dev': Record<string, string> };

test('profiles are selected from the PHP version and the framework', async () => {
  assert.equal((await server('7.4')).target.profile.id, 'php74-native');
  assert.equal((await server('8.0')).target.profile.id, 'php74-native');
  assert.equal((await server('8.3')).target.profile.id, 'php81-native');
  assert.equal((await server('7.4', { name: 'slim', version: '4' })).target.profile.id, 'php74-slim4');
  assert.equal((await server('8.2', { name: 'slim', version: '4.15' })).target.profile.id, 'php81-slim4');
  assert.equal((await server('7.4', { name: 'symfony', version: '5.4' })).target.profile.id, 'php74-symfony5');
  assert.equal((await server('8.1', { name: 'symfony', version: '6.4' })).target.profile.id, 'php81-symfony6');
  assert.equal((await server('8.3', { name: 'symfony', version: '7.4' })).target.profile.id, 'php82-symfony7');
  assert.equal((await server('8.4', { name: 'symfony', version: '8.0' })).target.profile.id, 'php84-symfony8');
  assert.equal((await client('7.4')).target.profile.id, 'php74-psr18');
  assert.equal((await client('8.5')).target.profile.id, 'php81-psr18');
});

test('framework versions that the PHP version cannot run are rejected', async () => {
  await assert.rejects(server('7.4', { name: 'symfony', version: '6.4' }), /no profile for php 7\.4 with symfony 6\.4/);
  await assert.rejects(server('8.1', { name: 'symfony', version: '7.0' }), /no profile for php 8\.1 with symfony 7\.0/);
  await assert.rejects(server('8.3', { name: 'symfony', version: '8.0' }), /no profile for php 8\.3 with symfony 8\.0/);
  await assert.rejects(server('8.3', { name: 'laravel', version: '11' }), /Available profiles:/);
  await assert.rejects(client('7.3'), /no profile for php 7\.3/);
});

test('enums are native from PHP 8.1 and classes with constants before', async () => {
  const legacy = await client('7.4');
  const modern = await client('8.1');
  assert.match(file(legacy, 'src/Model/BookStatus.php'), /final class BookStatus\n\{\n {4}public const DRAFT = 'DRAFT';/);
  assert.match(file(legacy, 'src/Model/Book.php'), /private \?string \$status = null;/);
  assert.match(file(legacy, 'src/Model/Book.php'), /Check::oneOf\(\$this->status, BookStatus::VALUES/);
  assert.match(file(modern, 'src/Model/BookStatus.php'), /enum BookStatus: string\n\{\n {4}case DRAFT = 'DRAFT';/);
  assert.match(file(modern, 'src/Model/Book.php'), /private \?BookStatus \$status = null;/);
  assert.match(file(modern, 'src/Model/Book.php'), /Read::enum\(BookStatus::class, \$data\['status'\]/);
  // A union is an interface its variants implement, so a schema can be a variant of several unions;
  // the Models support class builds the variant its discriminator selects.
  assert.match(file(legacy, 'src/Model/Cover.php'), /interface Cover extends \\JsonSerializable\n\{\n/);
  assert.match(file(legacy, 'src/Support/Unions.php'), /Cover::class => \['kind', \['HARD' => Hardcover::class, 'SOFT' => Paperback::class\]\],/);
  assert.match(file(legacy, 'src/Model/Hardcover.php'), /final class Hardcover implements Cover\n/);
  assert.match(file(legacy, 'src/Model/Book.php'), /Models::fromArray\(Cover::class, Read::object\(\$data\['cover'\]/);
  assert.match(file(legacy, 'src/Support/Models.php'), /public static function fromArray\(string \$class, array \$data, string \$path = ''\): object/);
  const twoUnions = await client('8.5', { contract: SAMPLE_CONTRACT.replace('    Hardcover:\n', "    PrintedCover:\n      description: Printed cover.\n      oneOf:\n        - $ref: '#/components/schemas/Hardcover'\n        - $ref: '#/components/schemas/Paperback'\n    Hardcover:\n") });
  assert.match(file(twoUnions, 'src/Model/Hardcover.php'), /final class Hardcover implements Cover, PrintedCover\n/);
  assert.match(file(legacy, 'src/Model/Book.php'), /#\[\\ReturnTypeWillChange\]\n {4}public function jsonSerialize\(\)/);
  assert.match(file(modern, 'src/Model/Book.php'), /public function jsonSerialize\(\): mixed/);
});

test('optional and nullable properties track presence; servers reject null where it is not allowed', async () => {
  const patch = file(await server('7.4'), 'src/Model/BookPatch.php');
  assert.match(patch, /private bool \$subtitlePresent = false;/);
  assert.match(patch, /public function hasSubtitle\(\): bool/);
  assert.match(patch, /if \(array_key_exists\('title', \$data\)\) \{\n {12}\$object->title = Read::string/, 'a null title reaches the reader and is rejected');
  assert.match(file(await client('7.4'), 'src/Model/BookPatch.php'), /if \(isset\(\$data\['title'\]\)\) \{/, 'clients are tolerant readers');
});

test('each framework gets its adapter on top of the same neutral controllers', async () => {
  const native = await server('7.4');
  const slim = await server('7.4', { name: 'slim', version: '4' });
  const symfony = await server('8.3', { name: 'symfony', version: '7.4' });

  for (const library of [native, slim, symfony]) {
    assert.match(file(library, 'src/Api/BooksApiInterface.php'), /public function listBooks\(ListBooksParams \$params\): BookPage;/);
    assert.match(file(library, 'src/Http/Routes.php'), /new Route\('getBook', 'GET', '\/books\/\{bookId\}', '~\^\/books\/\(\?P<bookId>\[\^\/\]\+\)\$~', BooksApiInterface::class, BooksController::class, 'Books', \[\['bearerAuth' => \[\]\]\]\)/);
  }
  assert.equal(file(native, 'src/Http/BooksController.php'), file(slim, 'src/Http/BooksController.php'));

  assert.ok(native.files.has('src/Http/NativeHttp.php'));
  assert.deepEqual(Object.keys(composer(native).require), ['ext-json', 'php'], 'plain PHP needs no package at all');
  assert.equal(composer(native).require.php, '>=7.4');

  assert.ok(slim.files.has('src/Slim/SlimRoutes.php') && slim.files.has('src/Http/Psr7Bridge.php'));
  assert.equal(composer(slim).require['slim/slim'], '^4.15');
  assert.ok(!slim.files.has('src/Http/NativeHttp.php'));

  assert.ok(symfony.files.has('src/Symfony/LibraryApiBundle.php') && symfony.files.has('src/Symfony/DependencyInjection/LibraryApiExtension.php'));
  assert.equal(composer(symfony).type, 'symfony-bundle');
  assert.equal(composer(symfony).require['symfony/http-kernel'], '^7.4');
  assert.match(file(symfony, 'src/Symfony/RouteLoader.php'), /'library_api_' \. \$route->getOperationId\(\)/);
});

test('the test framework is the newest PHPUnit the target PHP can run', async () => {
  const versions = await Promise.all(['7.4', '8.1', '8.2', '8.3', '8.4'].map(async (php) => composer(await client(php))['require-dev']['phpunit/phpunit']));
  assert.deepEqual(versions, ['9.6.38', '10.5.66', '11.5.57', '12.5.43', '13.4.6']);
});

test('the client depends only on PSR interfaces', async () => {
  const library = await client('7.4');
  assert.deepEqual(Object.keys(composer(library).require), ['php', 'ext-json', 'psr/http-client', 'psr/http-factory', 'psr/http-message']);
  assert.match(file(library, 'src/Api/BooksApi.php'), /public function listBooks\(\?ListBooksParams \$params = null\): BookPage/);
  assert.match(file(library, 'src/Client/SecurityScheme.php'), /public const BEARER_AUTH = 'bearerAuth';/);
  assert.deepEqual(library.artifact.coordinates, { name: 'example/library-api' });
  assert.equal(file(library, '.tool-versions'), 'php 7.4\n', 'the PHP of the target, for the image of ci-cd');
});

test('generation is deterministic and versions follow Composer conventions', async () => {
  const [first, second] = [await server('7.4'), await server('7.4')];
  assert.deepEqual([...first.files], [...second.files]);
  assert.equal(composer(await client('7.4', { prerelease: 'dev.3' })).version, '1.0.0-dev');
  assert.equal(composer(await client('7.4', { prerelease: 'rc.2' })).version, '1.0.0-RC2');
});

test('the public surface reflects names and types of the generated code', async () => {
  const { symbols } = (await client('8.1')).surface;
  assert.equal(symbols['api:Books.updateBook'], 'updateBook(string, BookPatch): Book');
  assert.equal(symbols['model:Book.status'], 'BookStatus');
  assert.equal((await client('7.4')).surface.symbols['model:Book.status'], 'string', 'before PHP 8.1 enum values are plain strings');
  assert.equal(symbols['requires:php'], '>=8.1');
  const renamed = await client('8.1', { contract: SAMPLE_CONTRACT.replace('operationId: getBook', 'operationId: fetchBook') });
  assert.equal(renamed.surface.symbols['api:Books.getBook'], undefined);
  assert.ok(renamed.surface.symbols['api:Books.fetchBook']);
});

test('the server package ships the bundled contract of its version at its root', async () => {
  assert.equal(file(await server('8.3'), 'openapi.json'), publishedContractForTest());
  assert.ok(!(await client('8.3')).files.has('openapi.json'), 'client libraries do not ship it');
});

test('composer.json declares project.license, or proprietary', async () => {
  const license = (library: Library) => (JSON.parse(file(library, 'composer.json')) as { license: string }).license;
  assert.equal(license(await client('8.5')), 'proprietary');
  assert.equal(license(await server('8.5')), 'proprietary');
  assert.equal(license(await generateForTest({ pack, target: { generator: 'php-client', language: { name: 'php', version: '8.5' }, artifact }, license: 'MIT' })), 'MIT');
  assert.equal(license(await generateForTest({ pack, target: { generator: 'php-server', language: { name: 'php', version: '8.5' }, artifact }, license: 'Apache-2.0' })), 'Apache-2.0');
});

test('events: catalog, handler with empty methods and a dispatcher that validates with the models; servers also publish', async () => {
  for (const generator of pack.generators!) assert.deepEqual(generator.features, ['events'], generator.id);
  const library = await client('7.4');
  assert.match(file(library, 'src/Events/Events.php'), /public const BOOK_PUBLISHED = 'book\.published';/);
  assert.match(file(library, 'src/Events/EventHandler.php'), /abstract class EventHandler\n\{[\s\S]*public function bookWithdrawn\(BookWithdrawal \$payload\): void\n {4}\{\n {4}\}/);
  assert.match(file(library, 'src/Events/EventDispatcher.php'), /BookWithdrawal::fromArray\(\$data\)/);
  assert.ok(!library.files.has('src/Events/EventPublisher.php'), 'clients do not publish');
  assert.equal(library.surface.symbols['event:book.published'], 'bookPublished(Book): void');
  const native = await server('8.5');
  assert.match(file(native, 'src/Events/EventPublisher.php'), /\$payload->validate\(\)/);
  assert.equal(native.surface.symbols['publisher:book.withdrawn'], 'bookWithdrawn(BookWithdrawal): void');
});
