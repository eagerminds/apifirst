import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SAMPLE_CONTRACT, generateForTest } from '@api-first/core/testing';
import pack from '../src/index.js';

const artifact = { scope: 'example', name: 'library-client' };
const client = (version = '6.4', extra: { contract?: string; prerelease?: string; artifact?: Record<string, string> } = {}) =>
  generateForTest({ pack, target: { generator: 'swift-client', language: { name: 'swift', version }, artifact: extra.artifact ?? artifact }, ...(extra.contract ? { contract: extra.contract } : {}), ...(extra.prerelease ? { prerelease: extra.prerelease } : {}) });
type Library = Awaited<ReturnType<typeof client>>;
const file = (library: Library, path: string): string => {
  const content = library.files.get(path);
  assert.ok(content !== undefined, `${path} was not generated; files: ${[...library.files.keys()].join(', ')}`);
  return content;
};

test('one profile for Swift 6, the oldest version the package builds with', async () => {
  for (const version of ['6.0', '6.4', '6.9']) assert.equal((await client(version)).target.profile.id, 'swift6');
  await assert.rejects(client('5.10'), /no profile for swift 5\.10/);
  const library = await client();
  assert.match(file(library, 'Package.swift'), /^\/\/ swift-tools-version:6\.0\n/);
  assert.equal(file(library, "VERSION"), `${library.artifact.version}\n`, 'the version of the package for CI/CD');
  assert.match(file(library, 'Package.swift'), /platforms: \[\.macOS\(\.v12\), \.iOS\(\.v15\), \.tvOS\(\.v15\), \.watchOS\(\.v8\)\]/);
  assert.match(file(library, 'Package.swift'), /\.library\(name: "LibraryClient", targets: \["LibraryClient"\]\)/);
});

test('the package is a Swift package of the registry scope and name, archived from its sources', async () => {
  const library = await client('6.4', { prerelease: 'dev.3' });
  assert.deepEqual(library.artifact.coordinates, { scope: 'example', name: 'library-client' });
  assert.equal(library.artifact.ecosystem, 'swift');
  assert.equal(library.artifact.version, '1.0.0-dev.3');
  assert.deepEqual(library.artifact.toolchain, { swift: '6.4' });
  assert.equal(library.files.get('.tool-versions'), 'swift 6.4\n', 'the Swift of the target, for the image of ci-cd');
  const custom = await client('6.4', { artifact: { ...artifact, module: 'Library' } });
  assert.ok(custom.files.has('Sources/Library/BooksApi.swift'));
  assert.equal(custom.surface.symbols.module, 'Library');
});

test('models: structs with explicit coding for the four cases of a property, enums and indirect unions', async () => {
  const models = file(await client(), 'Sources/LibraryClient/Models.swift');
  assert.match(models, /public struct Book: Codable, Hashable, Sendable \{/);
  assert.match(models, /public var subtitle: String\?\n/, 'optional and nullable in a response schema read leniently');
  assert.match(models, /public var cover: Cover\?/);
  assert.match(models, /subtitle = try container\.decodeIfPresent\(String\.self, forKey: \.subtitle\)/);
  assert.match(models, /public struct BookPatch[\s\S]*public var subtitle: Nullable<String>/, 'a PATCH tells absent from null');
  assert.match(models, /try container\.encodeNullable\(subtitle, forKey: \.subtitle\)/);
  assert.match(models, /public enum BookStatus: String, Codable, CaseIterable, Hashable, Sendable, ParameterValue \{\n {4}case draft = "DRAFT"/);
  assert.match(models, /public indirect enum Cover: Codable, Hashable, Sendable \{\n {4}case hardcover\(Hardcover\)/);
  assert.match(models, /case "HARD":\n {12}self = \.hardcover\(try Hardcover\(from: decoder\)\)/);
  assert.match(models, /public var kind: String \{ "HARD" \}/, 'the discriminator of a variant is fixed');
  assert.match(models, /public var withdrawnAt: Date/, 'date-time is a Date');
});

test('operations: one struct per tag with async methods, params and typed results', async () => {
  const library = await client();
  const api = file(library, 'Sources/LibraryClient/BooksApi.swift');
  assert.match(api, /public func listBooks\(params: ListBooksParams = ListBooksParams\(\)\) async throws -> BookPage \{/);
  assert.match(api, /public func getBook\(bookId: String\) async throws -> Book \{/);
  assert.match(api, /spec\.query\("status", params\.status\.map \{ \[\$0\.parameterText\] \} \?\? \[\], explode: true\)/);
  assert.match(api, /spec\.body = \.json\(try ApiClient\.makeEncoder\(\)\.encode\(body\), contentType: "application\/merge-patch\+json"\)/);
  assert.equal(library.surface.symbols['api:Books.getBook'], 'getBook(bookId: String) async throws -> Book');
  assert.equal(library.surface.symbols['params:ListBooksParams.size'], 'size: Int');
  assert.equal(library.surface.symbols['model:BookPatch.subtitle'], 'Nullable<String>');
  assert.equal(library.surface.symbols['union:Cover.HARD'], 'hardcover(Hardcover)');
  assert.equal(library.surface.symbols['requires:swift'], '>=6.0');
  for (const test of ['ModelJSONTests', 'BooksApiTests', 'EventsTests']) assert.ok(library.files.has(`Tests/LibraryClientTests/${test}.swift`), test);
});

test('events: catalog, handler protocol with empty default methods and a validating dispatcher', async () => {
  assert.deepEqual(pack.generators![0]!.features, ['events']);
  const library = await client();
  const events = file(library, 'Sources/LibraryClient/Events.swift');
  assert.match(events, /public enum Events: String, CaseIterable, Sendable \{[\s\S]*case bookPublished = "book\.published"/);
  assert.match(events, /public protocol EventHandler: Sendable \{[\s\S]*func bookWithdrawn\(_ payload: BookWithdrawal\) async throws\n\}/);
  assert.match(events, /extension EventHandler \{[\s\S]*public func bookWithdrawn\(_ payload: BookWithdrawal\) async throws \{\}/);
  assert.match(events, /"BookWithdrawal": \.object\(\[\n {12}PropertySpec\(name: "bookId", type: TypeSpec\("string", format: "uuid"\), required: true\),/);
  assert.doesNotMatch(events, /"BookPage":/, 'only the schemas of the events are validated');
  assert.equal(library.surface.symbols['event:book.withdrawn'], 'bookWithdrawn(_: BookWithdrawal) async throws');
  const withoutEvents = await client('6.4', { contract: SAMPLE_CONTRACT.replace(/\nwebhooks:[\s\S]*?\ncomponents:/, '\ncomponents:') });
  assert.ok(!withoutEvents.files.has('Sources/LibraryClient/Events.swift'));
});

test('a struct that holds itself and schemas named like the types of the library are rejected', async () => {
  const recursive = SAMPLE_CONTRACT.replace('        cover: { $ref: \'#/components/schemas/Cover\' }\n    BookCreate:', '        cover: { $ref: \'#/components/schemas/Cover\' }\n        sequel: { $ref: \'#/components/schemas/Book\' }\n    BookCreate:');
  await assert.rejects(client('6.4', { contract: recursive }), /Schema "Book" contains itself through Book -> Book/);
  const clash = SAMPLE_CONTRACT.replace(/\bProblem\b/g, 'Credentials');
  await assert.rejects(client('6.4', { contract: clash }), /Schema name "Credentials" collides with a type the Swift library uses/);
});
