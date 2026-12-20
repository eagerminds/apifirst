import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SAMPLE_CONTRACT, generateForTest, publishedContractForTest } from '@api-first/core/testing';
import pack from '../src/index.js';

const artifact = { groupId: 'com.example.library', artifactId: 'library-api', package: 'com.example.library' };
const server = (java: string, springBoot: string) =>
  generateForTest({ pack, target: { generator: 'java-spring-server', language: { name: 'java', version: java }, framework: { name: 'spring-boot', version: springBoot }, artifact } });
const client = (java: string, extra: { contract?: string; prerelease?: string } = {}) =>
  generateForTest({ pack, target: { generator: 'java-client', language: { name: 'java', version: java }, artifact }, ...extra });
const file = (library: Awaited<ReturnType<typeof client>>, suffix: string): string => {
  const path = [...library.files.keys()].find((candidate) => candidate.endsWith(suffix));
  assert.ok(path, `no generated file ends with ${suffix}`);
  return library.files.get(path)!;
};

test('profiles are selected from the Java and Spring Boot versions', async () => {
  assert.equal((await server('8', '2.7')).target.profile.id, 'spring-boot-2');
  assert.equal((await server('17', '2.7')).target.profile.id, 'spring-boot-2');
  assert.equal((await server('17', '3.5')).target.profile.id, 'spring-boot-3');
  assert.equal((await server('21', '3.4')).target.profile.id, 'spring-boot-3');
  assert.equal((await server('25', '4.1')).target.profile.id, 'spring-boot-4');
  for (const java of ['8', '9', '10']) assert.equal((await client(java)).target.profile.id, 'java8-apache-httpclient');
  for (const java of ['11', '17', '21', '25']) assert.equal((await client(java)).target.profile.id, 'java11-jdk-httpclient');
});

test('incompatible Java and Spring Boot combinations are rejected', async () => {
  await assert.rejects(server('8', '3.5'), /no profile for java 8 with spring-boot 3\.5/);
  await assert.rejects(server('11', '4.0'), /no profile for java 11 with spring-boot 4\.0/);
  await assert.rejects(server('17', '1.5'), /Available profiles:\n {2}- spring-boot-2/);
  await assert.rejects(client('7'), /no profile for java 7/);
  await assert.rejects(client('26'), /no profile for java 26/);
});

test('Spring Boot 2 uses javax.* and Spring Boot 3+ jakarta.*', async () => {
  const boot2 = await server('8', '2.7');
  const boot3 = await server('17', '3.5');
  assert.match(file(boot2, 'model/BookCreate.java'), /import javax\.validation\.constraints\.NotNull;/);
  assert.match(file(boot3, 'model/BookCreate.java'), /import jakarta\.validation\.constraints\.NotNull;/);
  assert.doesNotMatch(file(boot3, 'model/BookCreate.java'), /javax\./);
  assert.match(file(boot2, 'pom.xml'), /<spring-boot\.version>2\.7\.18<\/spring-boot\.version>/);
  assert.match(file(boot2, 'pom.xml'), /<maven\.compiler\.source>1\.8<\/maven\.compiler\.source>/);
  assert.match(file(boot3, 'pom.xml'), /<maven\.compiler\.release>17<\/maven\.compiler\.release>/);
  // The ObjectMapper of Spring Boot 4 is Jackson 3; only the tests refer to it.
  assert.match(file(await server('25', '4.1'), 'ContractTestSupport.java'), /import tools\.jackson\.databind\.ObjectMapper;/);
  assert.match(file(boot3, 'ContractTestSupport.java'), /import com\.fasterxml\.jackson\.databind\.ObjectMapper;/);
});

test('an exact framework version in the target pins the build; otherwise the tested default is used', async () => {
  const pinned = await generateForTest({ pack, target: { generator: 'java-spring-server', language: { name: 'java', version: '17' }, framework: { name: 'spring-boot', version: '3.4.5' }, artifact } });
  assert.match(file(pinned, 'pom.xml'), /<spring-boot\.version>3\.4\.5<\/spring-boot\.version>/);
});

test('unions are sealed interfaces from Java 17 and plain interfaces before', async () => {
  assert.match(file(await client('17'), 'model/Cover.java'), /public sealed interface Cover permits Hardcover, Paperback \{/);
  assert.match(file(await client('17'), 'model/Hardcover.java'), /public final class Hardcover implements Cover \{/);
  assert.match(file(await client('11'), 'model/Cover.java'), /public interface Cover \{/);
  assert.match(file(await client('11'), 'model/Hardcover.java'), /public class Hardcover implements Cover \{/);
  assert.match(file(await client('8'), 'model/Hardcover.java'), /private String kind = "HARD";/);
});

test('the HTTP transport depends on the Java version', async () => {
  const java8 = await client('8');
  const java11 = await client('11');
  assert.match(file(java8, 'client/DefaultTransport.java'), /org\.apache\.hc\.client5/);
  assert.match(file(java8, 'pom.xml'), /<artifactId>httpclient5<\/artifactId>/);
  assert.match(file(java11, 'client/DefaultTransport.java'), /java\.net\.http\.HttpClient/);
  assert.doesNotMatch(file(java11, 'pom.xml'), /httpclient5/);
  assert.equal(file(java8, 'api/BooksApi.java'), file(java11, 'api/BooksApi.java'), 'API classes do not depend on the transport');
});

test('optional and nullable properties track presence; servers reject null where it is not allowed', async () => {
  const patch = file(await server('17', '3.5'), 'model/BookPatch.java');
  assert.match(patch, /private boolean subtitlePresent;/);
  assert.match(patch, /public boolean hasSubtitle\(\)/);
  assert.match(patch, /@JsonAnyGetter/);
  assert.match(patch, /@JsonSetter\(value = "title", nulls = Nulls\.FAIL\)/, 'title is optional but not nullable');
  assert.doesNotMatch(file(await client('17'), 'model/BookPatch.java'), /Nulls\.FAIL/, 'clients are tolerant readers');
  assert.doesNotMatch(file(await client('17'), 'model/BookPatch.java'), /validation/, 'clients carry no validation annotations');
});

test('server libraries are libraries: interfaces, controllers and auto-configuration, no application', async () => {
  const library = await server('17', '3.5');
  assert.match(file(library, 'api/BooksApi.java'), /BookPage listBooks\(ListBooksParams params\);/);
  assert.match(file(library, 'api/BooksApi.java'), /Book updateBook\(UUID bookId, BookPatch body\);/);
  assert.match(file(library, 'web/BooksApiController.java'), /@RequestMapping\(method = RequestMethod\.PATCH, path = "\/books\/\{bookId\}", consumes = "application\/merge-patch\+json"\)/);
  assert.match(file(library, 'web/ApiAutoConfiguration.java'), /@ConditionalOnBean\(BooksApi\.class\)/);
  assert.equal(file(library, 'AutoConfiguration.imports'), 'com.example.library.web.ApiAutoConfiguration\n');
  assert.match(file(library, 'ApiOperation.java'), /LIST_BOOKS\("listBooks", "GET", "\/books", "Books"/);
  assert.ok(![...library.files.values()].some((content) => /public static void main|spring-boot-maven-plugin/.test(content)));
  assert.deepEqual(library.artifact.coordinates, { groupId: 'com.example.library', artifactId: 'library-api' });
  assert.deepEqual(library.artifact.toolchain, { java: '17', maven: '>=3.9' });
  assert.equal(file(library, '.tool-versions'), 'java 17\n', 'the JDK of the target, for the image of ci-cd');
});

test('the server jar ships the bundled contract of its version in its base package', async () => {
  const library = await server('17', '3.5');
  assert.equal(library.files.get('src/main/resources/com/example/library/openapi.json'), publishedContractForTest());
  assert.ok(library.files.has('src/main/java/com/example/library/ApiInfo.java'), 'next to ApiInfo: ApiInfo.class.getResource("openapi.json")');
  assert.ok(![...(await client('17')).files.keys()].some((path) => path.endsWith('openapi.json')), 'client libraries do not ship it');
});

test('generation is deterministic', async () => {
  const [first, second] = [await server('17', '3.5'), await server('17', '3.5')];
  assert.deepEqual([...first.files], [...second.files]);
  assert.deepEqual(first.surface, second.surface);
});

test('versions follow Maven conventions', async () => {
  assert.match(file(await client('17'), 'pom.xml'), /<version>1\.0\.0<\/version>/);
  const snapshot = await client('17', { prerelease: 'dev.12' });
  assert.match(file(snapshot, 'pom.xml'), /<version>1\.0\.0-SNAPSHOT<\/version>/);
  assert.equal(snapshot.artifact.version, '1.0.0-SNAPSHOT');
  assert.match(file(snapshot, 'ApiInfo.java'), /ARTIFACT_VERSION = "1\.0\.0-SNAPSHOT"/);
});

test('the public surface reflects names and types of the generated code', async () => {
  const { symbols } = (await client('17')).surface;
  assert.equal(symbols['api:Books.listBooks'], 'BookPage listBooks(ListBooksParams)');
  assert.equal(symbols['api:Books.updateBook'], 'Book updateBook(UUID, BookPatch)');
  assert.equal(symbols['model:Book.pages'], 'Integer');
  assert.equal(symbols['params:ListBooksParams.size'], 'Integer');
  assert.equal(symbols['enum:BookStatus.DRAFT'], 'DRAFT');
  assert.equal(symbols['requires:java'], '>=17');

  // Renaming an operationId or widening an integer changes signatures in Java.
  const changed = await client('17', { contract: SAMPLE_CONTRACT.replace('operationId: getBook', 'operationId: fetchBook').replace('pages: { type: integer, format: int32, minimum: 1 }\n        status', 'pages: { type: integer, format: int64, minimum: 1 }\n        status') });
  assert.equal(changed.surface.symbols['api:Books.getBook'], undefined);
  assert.equal(changed.surface.symbols['api:Books.fetchBook'], 'Book fetchBook(UUID)');
  assert.equal(changed.surface.symbols['model:Book.pages'], 'Long');
});

test('schema names that would shadow core Java types are rejected', async () => {
  await assert.rejects(client('17', { contract: SAMPLE_CONTRACT.replaceAll('Problem', 'Object') }), /collides with a core Java type/);
});

test('the pom declares project.license, and no license when the library is proprietary', async () => {
  assert.doesNotMatch(file(await client('25'), 'pom.xml'), /<licenses>/);
  const single = await generateForTest({ pack, target: { generator: 'java-client', language: { name: 'java', version: '25' }, artifact }, license: 'Apache-2.0' });
  assert.match(file(single, 'pom.xml'), /<licenses>\n {4}<license>\n {6}<name>Apache-2\.0<\/name>\n {6}<url>https:\/\/spdx\.org\/licenses\/Apache-2\.0\.html<\/url>\n {4}<\/license>\n {2}<\/licenses>/);
  // An SPDX expression has no single text to link to.
  const expression = await generateForTest({ pack, target: { generator: 'java-spring-server', language: { name: 'java', version: '25' }, framework: { name: 'spring-boot', version: '4.1' }, artifact }, license: 'MIT OR Apache-2.0' });
  assert.match(file(expression, 'pom.xml'), /<name>MIT OR Apache-2\.0<\/name>\n {4}<\/license>/);
});

test('events: catalog, handler with default methods and a validating dispatcher; Spring also publishes', async () => {
  for (const generator of pack.generators!) assert.deepEqual(generator.features, ['events'], generator.id);
  const library = await client('8');
  assert.match(file(library, 'events/Events.java'), /BOOK_PUBLISHED\("book\.published", "bookPublished", Book\.class, "Book", "application\/json", false\),/);
  assert.match(file(library, 'events/EventHandler.java'), /default void bookWithdrawn\(BookWithdrawal payload\) \{\n {4}\}/);
  assert.match(file(library, 'events/EventDispatcher.java'), /public EventDispatcher\(EventHandler handler\) \{\n {8}this\(handler, ApiClient\.defaultObjectMapper\(\), UnknownEvents\.IGNORE\);/);
  assert.ok(![...library.files.keys()].some((path) => path.endsWith('EventPublisher.java')), 'clients do not publish');
  assert.match(file(library, 'events/EventSchemas.java'), /schemas\.put\("BookWithdrawal", schema\d+\(\)\);/);
  assert.equal(library.surface.symbols['event:book.withdrawn'], 'void bookWithdrawn(BookWithdrawal)');

  const spring = await server('25', '4.2');
  assert.match(file(spring, 'events/EventPublisher.java'), /import tools\.jackson\.databind\.ObjectMapper;/);
  assert.match(file(spring, 'pom.xml'), /<groupId>tools\.jackson\.core<\/groupId>\n {6}<artifactId>jackson-databind<\/artifactId>/);
  assert.equal(spring.surface.symbols['publisher:book.published'], 'void bookPublished(Book)');
  assert.match(file(await server('8', '2.7'), 'pom.xml'), /<groupId>com\.fasterxml\.jackson\.core<\/groupId>\n {6}<artifactId>jackson-databind<\/artifactId>/);
});

test('generated tests compare JSON numbers by value: a float written as 21.0 matches an example of 21', async () => {
  const library = await client('25');
  for (const suffix of ['ModelJsonTest.java', 'BooksApiContractTest.java', 'EventsTest.java']) {
    const test = file(library, suffix);
    assert.match(test, /a\.decimalValue\(\)\.compareTo\(b\.decimalValue\(\)\)/, suffix);
    assert.doesNotMatch(test, /assertEquals\(\w+(\.getObjectMapper\(\))?\.readTree/, suffix);
  }
  assert.match(file(await server('25', '4.2'), 'EventsTest.java'), /import tools\.jackson\.databind\.JsonNode;/);
  assert.match(file(await server('8', '2.7'), 'EventsTest.java'), /import com\.fasterxml\.jackson\.databind\.JsonNode;/);
});
