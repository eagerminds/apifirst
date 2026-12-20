import {
  apiGroups,
  camelCase,
  compactJson,
  isTriState,
  mavenVersion,
  objectSchema,
  sampleObject,
  sampleOf,
  type ApiGroup,
  type ApiModel,
  type GenerateContext,
  type Generator,
  type OperationView,
  type OutcomeView,
  type Parameter,
  type TypeUse,
} from '@api-first/core/sdk';
import {
  JavaFile,
  MAVEN_ARTIFACT_SCHEMA,
  apiInfoFile,
  capitalize,
  compilerProperties,
  java8ReleaseProfile,
  javaClass,
  javaField,
  javaString,
  javaType,
  javadoc,
  libraryPlugins,
  pluginManagement,
  pomLicenses,
  sameJsonAssertion,
  xml,
  type JavaTypeOptions,
  type MavenCoordinates,
} from '../common/java.js';
import { jsonSchemas, writeModels } from '../common/models.js';
import { contentType, declareApiSymbols, javaValueOf, localName, methodArguments, paramsClass, parameterSamples, returnType } from '../common/operations.js';
import { declareResultSymbols, resultClass, sampleOfHeader } from '../common/results.js';
import { runtimeFiles } from './runtime.js';
import { writeEventTests, writeEvents, type EventLayout } from '../common/events.js';

interface ClientSettings {
  /** HTTP stack: java.net.http exists since Java 11; older versions need a library. */
  transport: 'jdk' | 'apache';
  jackson: string;
  junit: string;
  httpClient5: string;
}

interface Layout {
  coordinates: MavenCoordinates;
  java: number;
  settings: ClientSettings;
  base: string;
  model: string;
  api: string;
  client: string;
  types: JavaTypeOptions;
}

function layoutOf(context: GenerateContext<ClientSettings>): Layout {
  const coordinates = context.target.artifact as MavenCoordinates;
  const base = coordinates.package;
  return {
    coordinates,
    java: Number.parseInt(context.target.language.version, 10),
    settings: context.target.profile.settings,
    base,
    model: `${base}.model`,
    api: `${base}.api`,
    client: `${base}.client`,
    types: { modelPackage: `${base}.model`, binaryType: `${base}.client.FileContent` },
  };
}

/** Error models the client can deserialize: JSON bodies declared with a named schema. */
function errorModels(view: OperationView, model: ApiModel): Array<{ status: string; schema: string; mediaType: string }> {
  return view.errors.flatMap((response) => {
    const content = response.contents.find((candidate) => candidate.kind === 'json');
    const schema = content ? objectSchema(model, content.type.type) : undefined;
    return content && schema ? [{ status: response.status, schema: schema.name, mediaType: content.mediaType }] : [];
  });
}

function acceptHeader(view: OperationView, model: ApiModel): string {
  const types = new Set<string>();
  if (view.result) types.add(view.result.mediaType);
  for (const error of errorModels(view, model)) types.add(error.mediaType);
  return [...types].join(', ');
}

function apiClass(group: ApiGroup, model: ApiModel, layout: Layout): { file: JavaFile; content: string } {
  const name = `${group.name}Api`;
  const file = new JavaFile(layout.api, name);
  const client = file.use(`${layout.client}.ApiClient`);
  const request = file.use(`${layout.client}.ApiRequest`);
  const out = [...javadoc(`${group.description ?? `${group.tag} operations.`}\nClient of the "${group.tag}" operations.`), `public class ${name} {`, '', `    private final ${client} client;`, '', `    public ${name}(${client} client) {`, '        this.client = client;', '    }'];

  for (const view of group.operations) {
    const { operation } = view;
    const args = methodArguments(file, view, layout.types, layout.api);
    const result = returnType(file, view, layout.types, layout.api);
    const chain: string[] = [];
    for (const requirement of operation.security) chain.push(`.security(${Object.keys(requirement).map(javaString).join(', ')})`);
    for (const parameter of view.pathParams) chain.push(`.pathParameter(${javaString(parameter.name)}, ${localName(parameter.name)})`);
    for (const parameter of view.queryParams) chain.push(`.queryParameter(${javaString(parameter.name)}, params.get${capitalize(localName(parameter.name))}(), ${parameter.explode})`);
    for (const parameter of view.headerParams) chain.push(`.header(${javaString(parameter.name)}, params.get${capitalize(localName(parameter.name))}())`);
    const accept = acceptHeader(view, model);
    if (accept) chain.push(`.header("Accept", ${javaString(accept)})`);
    if (view.body) {
      if (view.body.kind === 'json') chain.push(`.jsonBody(body, ${javaString(view.body.mediaType)})`);
      else if (view.body.kind === 'text') chain.push(`.textBody(body, ${javaString(view.body.mediaType)})`);
      else if (view.body.kind === 'binary') chain.push(`.binaryBody(body, ${javaString(view.body.mediaType)})`);
      else if (view.body.kind === 'form') {
        chain.push(`.formBody(${javaString(view.body.mediaType)})`);
        for (const property of objectSchema(model, view.body.type.type)?.properties ?? []) chain.push(`.field(${javaString(property.name)}, body.get${capitalize(javaField(property.name))}())`);
      } else {
        const form = objectSchema(model, view.body.type.type);
        for (const property of form?.properties ?? []) chain.push(`.part(${javaString(property.name)}, body.get${capitalize(javaField(property.name))}())`);
      }
    }
    for (const error of errorModels(view, model)) chain.push(`.error(${javaString(error.status)}, ${file.use(`${layout.model}.${javaClass(error.schema)}`)}.class)`);

    if (view.resultForm) {
      for (const outcome of view.outcomes) {
        const bodyType = !outcome.result
          ? 'null'
          : outcome.result.kind === 'binary'
            ? `${file.use(layout.types.binaryType)}.class`
            : outcome.result.kind === 'text'
              ? 'String.class'
              : `new ${file.use('com.fasterxml.jackson.core.type.TypeReference')}<${contentType(file, outcome.result, layout.types)}>() { }`;
        chain.push(`.outcome(${outcome.status}, ${bodyType})`);
      }
    }
    let execution: string;
    if (view.resultForm) execution = `return client.executeForResult(request, ${result}::fromHttp);`;
    else if (!view.result) execution = 'client.execute(request);';
    else if (view.result.kind === 'binary') execution = 'return client.download(request);';
    else if (view.result.kind === 'text') execution = 'return client.executeText(request);';
    else execution = `return client.execute(request, new ${file.use('com.fasterxml.jackson.core.type.TypeReference')}<${result}>() { });`;

    const docs = [operation.summary, operation.description, `${operation.method.toUpperCase()} ${operation.path}`, `@throws ${file.use(`${layout.client}.ApiException`)} when the server answers with an error status`].filter(Boolean).join('\n');
    out.push(
      '',
      ...javadoc(docs, '    ').map((line) => line.replace('&#64;throws', '@throws')),
      ...(operation.deprecated ? ['    @Deprecated'] : []),
      `    public ${result} ${operation.id}(${args.map((arg) => `${arg.type} ${arg.name}`).join(', ')}) {`,
      `        ${request} request = new ${request}(${javaString(operation.method.toUpperCase())}, ${javaString(operation.path)})${chain.length === 0 ? ';' : ''}`,
      ...chain.map((line, index) => `                ${line}${index === chain.length - 1 ? ';' : ''}`),
      `        ${execution}`,
      '    }',
    );
    if (view.paramsName && !view.paramsRequired) {
      const rest = args.filter((arg) => arg.role !== 'params');
      out.push(
        '',
        `    /** Same as {@link #${operation.id}} without optional parameters. */`,
        ...(operation.deprecated ? ['    @Deprecated'] : []),
        `    public ${result} ${operation.id}(${rest.map((arg) => `${arg.type} ${arg.name}`).join(', ')}) {`,
        `        ${result === 'void' ? '' : 'return '}${operation.id}(${[...rest.map((arg) => arg.name), `new ${view.paramsName}()`].join(', ')});`,
        '    }',
      );
    }
  }
  out.push('}');
  return { file, content: file.render(out.join('\n')) };
}

function pom(context: GenerateContext<ClientSettings>, layout: Layout): string {
  const { coordinates, settings } = layout;
  const dependency = (groupId: string, artifactId: string, version: string, scope?: string) => [
    '    <dependency>',
    `      <groupId>${groupId}</groupId>`,
    `      <artifactId>${artifactId}</artifactId>`,
    `      <version>${version}</version>`,
    ...(scope ? [`      <scope>${scope}</scope>`] : []),
    '    </dependency>',
  ];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!-- Generated by apifirst. DO NOT EDIT. -->',
    '<project xmlns="http://maven.apache.org/POM/4.0.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">',
    '  <modelVersion>4.0.0</modelVersion>',
    '',
    `  <groupId>${coordinates.groupId}</groupId>`,
    `  <artifactId>${coordinates.artifactId}</artifactId>`,
    `  <version>${mavenVersion(context.version)}</version>`,
    '  <packaging>jar</packaging>',
    '',
    `  <name>${xml(context.model.info.title)} - Java client library</name>`,
    `  <description>HTTP client and models of ${xml(context.model.info.title)} ${context.contract.version} for Java ${layout.java}+.</description>`,
    ...pomLicenses(context.license),
    '',
    '  <properties>',
    '    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>',
    '    <project.build.outputTimestamp>2020-01-01T00:00:00Z</project.build.outputTimestamp>',
    ...compilerProperties(layout.java).map((line) => `    ${line}`),
    `    <jackson.version>${settings.jackson}</jackson.version>`,
    '  </properties>',
    '',
    '  <dependencies>',
    ...dependency('com.fasterxml.jackson.core', 'jackson-databind', '${jackson.version}'),
    ...dependency('com.fasterxml.jackson.datatype', 'jackson-datatype-jsr310', '${jackson.version}'),
    ...(settings.transport === 'apache' ? dependency('org.apache.httpcomponents.client5', 'httpclient5', settings.httpClient5) : []),
    ...dependency('org.junit.jupiter', 'junit-jupiter', settings.junit, 'test'),
    '  </dependencies>',
    '',
    '  <build>',
    ...pluginManagement(),
    ...libraryPlugins(context, layout.base),
    '  </build>',
    ...java8ReleaseProfile(layout.java),
    '</project>',
    '',
  ].join('\n');
}

function readme(context: GenerateContext<ClientSettings>, groups: ApiGroup[], layout: Layout): string {
  const first = groups[0]!;
  const schemes = Object.values(context.model.securitySchemes);
  const credentials = schemes.length > 0 ? `\n        .${camelCase(schemes[0]!.name)}(() -> tokenProvider.currentToken())` : '';
  return `# ${context.model.info.title} — cliente Java

Librería generada por apifirst a partir del contrato \`${context.project}\` ${context.contract.version}. **No editar**: los cambios se pierden al regenerar.

- Coordenadas: \`${layout.coordinates.groupId}:${layout.coordinates.artifactId}:${mavenVersion(context.version)}\`
- Compatibilidad: Java ${layout.java}+ (perfil \`${context.target.profile.id}\`: ${context.target.profile.description})

## Uso

\`\`\`java
ApiClient client = ApiClient.builder()
        .baseUrl("${context.model.servers[0]?.url ?? 'https://api.example.com'}")${credentials}
        .build();
${first.name}Api api = new ${first.name}Api(client);
\`\`\`

- \`${layout.api}\`: una clase por tag del contrato, un método por operación.
- \`${layout.model}\`: modelos. Las propiedades opcionales y anulables distinguen ausente / null / valor con \`hasX()\` y \`unsetX()\`.
- \`${layout.client}.ApiException\`: errores HTTP, con el modelo de error del contrato en \`getError()\`.
- \`${layout.client}.Transport\`: punto de extensión para usar otra pila HTTP.
`;
}

/** Percent-encoding of everything but RFC 3986 unreserved characters, as the runtime does. */
function rfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

// ---------------------------------------------------------------- tests

const TEST_SERVER = `
import com.sun.net.httpserver.HttpServer;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Local HTTP server that records the last request and answers what the test prepared. */
final class TestServer implements AutoCloseable {

    private final HttpServer server;

    private volatile int status = 200;
    private volatile String contentType;
    private volatile byte[] response = new byte[0];
    private volatile Map<String, List<String>> responseHeaders = new LinkedHashMap<>();

    volatile String method;
    volatile String path;
    volatile String query;
    volatile byte[] body;
    volatile Map<String, String> headers = new LinkedHashMap<>();

    TestServer() throws IOException {
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/", exchange -> {
            method = exchange.getRequestMethod();
            path = exchange.getRequestURI().getPath();
            query = exchange.getRequestURI().getQuery();
            Map<String, String> received = new LinkedHashMap<>();
            exchange.getRequestHeaders().forEach((name, values) -> received.put(name.toLowerCase(Locale.ROOT), String.join(",", values)));
            headers = received;
            body = readAll(exchange.getRequestBody());
            if (contentType != null) {
                exchange.getResponseHeaders().add("Content-Type", contentType);
            }
            responseHeaders.forEach((name, values) -> values.forEach(value -> exchange.getResponseHeaders().add(name, value)));
            exchange.sendResponseHeaders(status, response.length == 0 ? -1 : response.length);
            if (response.length > 0) {
                try (OutputStream out = exchange.getResponseBody()) {
                    out.write(response);
                }
            }
            exchange.close();
        });
        server.start();
    }

    /** Base URL with a path prefix, as a real deployment would have. */
    String url() {
        return "http://127.0.0.1:" + server.getAddress().getPort() + "/base";
    }

    void respond(int status, String contentType, String response) {
        respond(status, contentType, response.getBytes(StandardCharsets.UTF_8));
    }

    void respond(int status, String contentType, byte[] response) {
        this.status = status;
        this.contentType = contentType;
        this.response = response;
        this.responseHeaders = new LinkedHashMap<>();
    }

    void responseHeader(String name, String value) {
        responseHeaders.computeIfAbsent(name, key -> new ArrayList<>()).add(value);
    }

    String bodyText() {
        return new String(body, StandardCharsets.UTF_8);
    }

    @Override
    public void close() {
        server.stop(0);
    }

    private static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        for (int read = in.read(buffer); read != -1; read = in.read(buffer)) {
            out.write(buffer, 0, read);
        }
        return out.toByteArray();
    }
}`;

function sampleExpression(file: JavaFile, use: TypeUse, model: ApiModel, layout: Layout, hint: string): string {
  const sample = sampleOf(model, use, 'full', hint);
  if (use.type.kind === 'array') {
    const items = use.type.items;
    return `${file.use('java.util.Arrays')}.asList(${(sample as unknown[]).map((value) => javaValueOf(file, items, String(value), layout.types, model)).join(', ')})`;
  }
  return javaValueOf(file, use, String(sample), layout.types, model);
}

function testSources(context: GenerateContext<ClientSettings>, groups: ApiGroup[], layout: Layout): void {
  const { model } = context;
  const root = 'src/test/java';
  const schemes = Object.values(model.securitySchemes);
  const credential = (scheme: string) => `test-${scheme}`;

  const server = new JavaFile(layout.base, 'TestServer', root);
  context.write(server.path, server.render(TEST_SERVER.trim()).replace(`package ${layout.base};\n\n\n`, `package ${layout.base};\n\n`));

  // --- model round trips with the mapper of the client
  const models = new JavaFile(layout.base, 'ModelJsonTest', root);
  const reference = models.use('com.fasterxml.jackson.core.type.TypeReference');
  const cases: string[] = [];
  for (const schema of jsonSchemas(model)) {
    const type = models.use(`${layout.model}.${javaClass(schema.name)}`);
    for (const mode of ['full', 'minimal', 'nulls'] as const) {
      cases.push(
        '',
        `    @${models.use('org.junit.jupiter.api.Test')}`,
        `    void ${javaField(schema.name)}${mode === 'full' ? 'Full' : mode === 'minimal' ? 'Minimal' : 'WithNulls'}() throws Exception {`,
        `        assertRoundTrip(${javaString(compactJson(sampleObject(model, schema.name, mode)))}, new ${reference}<${type}>() { });`,
        '    }',
      );
    }
  }
  context.write(
    models.path,
    models.render(`/**
 * Every model must read and write the JSON the contract describes: optional properties are
 * omitted when absent, nullable ones keep an explicit null, and nothing else is added.
 */
class ModelJsonTest {

    private final ${models.use('com.fasterxml.jackson.databind.ObjectMapper')} mapper = ${models.use(`${layout.client}.ApiClient`)}.builder().baseUrl("http://localhost").build().getObjectMapper();

    private <T> void assertRoundTrip(String json, ${reference}<T> type) throws Exception {
        T value = mapper.readValue(json, type);
        assertSameJson(mapper.readTree(json), mapper.readTree(mapper.writeValueAsString(value)));
    }

${sameJsonAssertion(models)}
${cases.join('\n')}
}`),
  );

  for (const group of groups) {
    const name = `${group.name}ApiContractTest`;
    const file = new JavaFile(layout.base, name, root);
    const test = file.use('org.junit.jupiter.api.Test');
    const assertions = file.use('org.junit.jupiter.api.Assertions');
    const typeReference = file.use('com.fasterxml.jackson.core.type.TypeReference');
    const api = file.use(`${layout.api}.${group.name}Api`);
    const apiClient = file.use(`${layout.client}.ApiClient`);
    const utf8 = `${file.use('java.nio.charset.StandardCharsets')}.UTF_8`;
    const out = [
      ...javadoc(`Checks that ${group.name}Api builds the requests and reads the responses the contract describes, against a local HTTP server.`),
      `class ${name} {`,
      '',
      '    private static TestServer server;',
      `    private static ${apiClient} client;`,
      `    private static ${api} api;`,
      '',
      `    @${file.use('org.junit.jupiter.api.BeforeAll')}`,
      '    static void start() throws Exception {',
      '        server = new TestServer();',
      `        client = ${apiClient}.builder()`,
      '                .baseUrl(server.url())',
      ...schemes.map((scheme) => `                .${camelCase(scheme.name)}(() -> ${javaString(credential(scheme.name))})`),
      '                .build();',
      `        api = new ${api}(client);`,
      '    }',
      '',
      `    @${file.use('org.junit.jupiter.api.AfterAll')}`,
      '    static void stop() {',
      '        server.close();',
      '    }',
      '',
      '    private static void assertJson(String expected, String actual) throws Exception {',
      '        assertSameJson(client.getObjectMapper().readTree(expected), client.getObjectMapper().readTree(actual));',
      '    }',
      '',
      sameJsonAssertion(file),
    ];

    const callArguments = (view: OperationView, body?: string): string[] => {
      const list = view.pathParams.map((parameter) => sampleExpression(file, parameter.type, model, layout, parameter.name));
      if (view.body) {
        if (body !== undefined) {
          list.push(body);
        } else if (view.body.kind === 'json') {
          list.push(`client.getObjectMapper().readValue(${javaString(compactJson(sampleOf(model, view.body.type, 'full')))}, new ${typeReference}<${contentType(file, view.body, layout.types)}>() { })`);
        } else if (view.body.kind === 'text') {
          list.push('"sample"');
        } else if (view.body.kind === 'binary') {
          list.push(`new ${file.use(`${layout.client}.FileContent`)}("sample.txt", "text/plain", "sample-content".getBytes(${utf8}))`);
        } else {
          const form = objectSchema(model, view.body.type.type)!;
          const setters = form.properties.map((property) => {
            const kind = property.type.type;
            const fileContent = () => `new ${file.use(`${layout.client}.FileContent`)}("sample.txt", "text/plain", "sample-content".getBytes(${utf8}))`;
            const value = kind.kind === 'binary' ? fileContent() : kind.kind === 'array' && kind.items.type.kind === 'binary' ? `${file.use('java.util.Arrays')}.asList(${fileContent()})` : sampleExpression(file, property.type, model, layout, property.name);
            return `.${javaField(property.name)}(${value})`;
          });
          list.push(`new ${javaType(file, view.body.type, layout.types)}()${setters.join('')}`);
        }
      }
      if (view.paramsName) {
        const setters = view.optionParams.map((parameter: Parameter) => `.${localName(parameter.name)}(${sampleExpression(file, parameter.type, model, layout, parameter.name)})`);
        list.push(`new ${file.use(`${layout.api}.${view.paramsName}`)}()${setters.join('')}`);
      }
      return list;
    };

    /** Prepares the test server to answer with a success response of a typed result. */
    const respondOutcome = (outcome: OutcomeView): string[] => {
      const lines: string[] = [];
      if (outcome.result?.kind === 'json') lines.push(`        server.respond(${outcome.status}, ${javaString(outcome.result.mediaType)}, ${javaString(compactJson(sampleOf(model, outcome.result.type, 'full')))});`);
      else if (outcome.result) lines.push(`        server.respond(${outcome.status}, ${javaString(outcome.result.mediaType)}, ${outcome.result.kind === 'text' ? '"sample"' : `"sample-content".getBytes(${utf8})`});`);
      else lines.push(`        server.respond(${outcome.status}, null, new byte[0]);`);
      for (const header of outcome.headers) for (const value of sampleOfHeader(model, header)) lines.push(`        server.responseHeader(${javaString(header.name)}, ${javaString(value)});`);
      return lines;
    };
    const outcomeAssertions = (outcome: OutcomeView): string[] => {
      const lines = [`        ${assertions}.assertEquals(${outcome.status}, result.getStatus());`];
      if (outcome.result?.kind === 'json') lines.push(`        assertJson(${javaString(compactJson(sampleOf(model, outcome.result.type, 'full')))}, client.getObjectMapper().writeValueAsString(result.getBody()));`);
      else if (!outcome.result) lines.push(`        ${assertions}.assertNull(result.getBody());`);
      for (const header of outcome.headers) {
        lines.push(`        ${assertions}.assertEquals(${file.use('java.util.Arrays')}.asList(${sampleOfHeader(model, header).map(javaString).join(', ')}), result.getHeaders().get(${javaString(header.name)}));`);
      }
      return lines;
    };

    const expectedPath = (view: OperationView) =>
      `/base${view.operation.path.replace(/\{([^}]+)\}/g, (_match, parameter: string) => parameterSamples(model, view.pathParams.find((candidate) => candidate.name === parameter)!)[0] ?? '')}`;

    for (const view of group.operations) {
      const { operation } = view;
      const resultJson = view.result?.kind === 'json' ? compactJson(sampleOf(model, view.result.type, 'full')) : undefined;
      const call = `api.${operation.id}(${callArguments(view).join(', ')})`;
      out.push('', `    @${test}`, `    void ${operation.id}() throws Exception {`);
      if (view.resultForm) {
        out.push(...respondOutcome(view.outcomes[0]!), `        ${returnType(file, view, layout.types, layout.api)} result = ${call};`);
      } else if (resultJson !== undefined) {
        out.push(`        server.respond(${view.successStatus}, ${javaString(view.result!.mediaType)}, ${javaString(resultJson)});`, `        ${returnType(file, view, layout.types)} result = ${call};`);
      } else if (view.result?.kind === 'binary') {
        out.push(
          `        server.respond(${view.successStatus}, ${javaString(view.result.mediaType)}, "sample-content".getBytes(${utf8}));`,
          '        server.responseHeader("Content-Disposition", "attachment; filename=\\"sample.bin\\"");',
          `        ${returnType(file, view, layout.types)} result = ${call};`,
        );
      } else if (view.result?.kind === 'text') {
        out.push(`        server.respond(${view.successStatus}, ${javaString(view.result.mediaType)}, "sample");`, `        String result = ${call};`);
      } else {
        out.push(`        server.respond(${view.successStatus}, null, new byte[0]);`, `        ${call};`);
      }

      out.push(`        ${assertions}.assertEquals(${javaString(operation.method.toUpperCase())}, server.method);`, `        ${assertions}.assertEquals(${javaString(expectedPath(view))}, server.path);`);
      const query = view.queryParams.flatMap((parameter) => {
        const values = parameterSamples(model, parameter);
        return parameter.explode ? values.map((value) => `${parameter.name}=${value}`) : [`${parameter.name}=${values.join(',')}`];
      });
      out.push(query.length > 0 ? `        ${assertions}.assertEquals(${javaString(query.join('&'))}, server.query);` : `        ${assertions}.assertNull(server.query);`);
      for (const parameter of view.headerParams) {
        out.push(`        ${assertions}.assertEquals(${javaString(parameterSamples(model, parameter).join(','))}, server.headers.get(${javaString(parameter.name.toLowerCase())}));`);
      }
      // Credentials of the first security alternative are applied.
      for (const schemeName of Object.keys(operation.security[0] ?? {})) {
        const scheme = model.securitySchemes[schemeName];
        if (scheme?.type === 'http' && scheme.scheme === 'bearer') out.push(`        ${assertions}.assertEquals(${javaString(`Bearer ${credential(schemeName)}`)}, server.headers.get("authorization"));`);
        else if (scheme?.type === 'apiKey' && scheme.in === 'header') out.push(`        ${assertions}.assertEquals(${javaString(credential(schemeName))}, server.headers.get(${javaString(scheme.parameterName.toLowerCase())}));`);
      }
      if (operation.security.length === 0) out.push(`        ${assertions}.assertNull(server.headers.get("authorization"));`);

      if (view.body?.kind === 'json') {
        out.push(
          `        ${assertions}.assertEquals(${javaString(view.body.mediaType)}, server.headers.get("content-type"));`,
          `        assertJson(${javaString(compactJson(sampleOf(model, view.body.type, 'full')))}, server.bodyText());`,
        );
      } else if (view.body?.kind === 'form') {
        out.push(`        ${assertions}.assertEquals(${javaString(view.body.mediaType)}, server.headers.get("content-type"));`);
        for (const property of objectSchema(model, view.body.type.type)!.properties) {
          if (property.type.type.kind === 'array') continue;
          const field = `${rfc3986(property.name)}=${rfc3986(String(sampleOf(model, property.type, 'full', property.name)))}`;
          out.push(`        ${assertions}.assertTrue(("&" + server.bodyText() + "&").contains(${javaString(`&${field}&`)}), server.bodyText());`);
        }
      } else if (view.body?.kind === 'multipart') {
        out.push(`        ${assertions}.assertTrue(server.headers.get("content-type").startsWith("multipart/form-data; boundary="));`);
        for (const property of objectSchema(model, view.body.type.type)!.properties) {
          const kind = property.type.type;
          const isFile = kind.kind === 'binary' || (kind.kind === 'array' && kind.items.type.kind === 'binary');
          const expected = isFile ? `name=\\"${property.name}\\"; filename=\\"sample.txt\\"` : `name=\\"${property.name}\\"`;
          out.push(`        ${assertions}.assertTrue(server.bodyText().contains("${expected}"));`);
          if (!isFile && kind.kind !== 'array') out.push(`        ${assertions}.assertTrue(server.bodyText().contains(${javaString(String(sampleOf(model, property.type, 'full', property.name)))}));`);
        }
        out.push(`        ${assertions}.assertTrue(server.bodyText().contains("sample-content"));`);
      } else if (view.body) {
        out.push(`        ${assertions}.assertEquals(${view.body.kind === 'text' ? '"sample"' : '"sample-content"'}, server.bodyText());`);
      } else {
        out.push(`        ${assertions}.assertEquals(0, server.body.length);`);
      }

      if (view.resultForm) out.push(...outcomeAssertions(view.outcomes[0]!));
      else if (resultJson !== undefined) out.push(`        assertJson(${javaString(resultJson)}, client.getObjectMapper().writeValueAsString(result));`);
      else if (view.result?.kind === 'binary') {
        out.push(`        ${assertions}.assertEquals("sample-content", new String(result.getContent(), ${utf8}));`, `        ${assertions}.assertEquals("sample.bin", result.getFilename());`);
      } else if (view.result?.kind === 'text') out.push(`        ${assertions}.assertEquals("sample", result);`);
      out.push('    }');
    }

    // --- every declared success response is a result: a 304 or a redirection is not followed
    for (const view of group.operations.filter((candidate) => candidate.resultForm)) {
      for (const outcome of view.outcomes.slice(1)) {
        out.push(
          '',
          `    @${test}`,
          `    void ${view.operation.id}Returns${outcome.status}() throws Exception {`,
          ...respondOutcome(outcome),
          `        ${returnType(file, view, layout.types, layout.api)} result = api.${view.operation.id}(${callArguments(view).join(', ')});`,
          ...outcomeAssertions(outcome),
          '    }',
        );
      }
    }

    // --- absent, null and value are three different things on the wire
    for (const view of group.operations) {
      const schema = view.body?.kind === 'json' ? objectSchema(model, view.body.type.type) : undefined;
      const triState = schema?.properties.find(isTriState);
      if (!schema || !triState || schema.properties.some((property) => property.required)) continue;
      const type = javaType(file, view.body!.type, layout.types);
      const respond = view.result?.kind === 'json' ? `server.respond(${view.successStatus}, ${javaString(view.result.mediaType)}, ${javaString(compactJson(sampleOf(model, view.result.type, 'full')))});` : `server.respond(${view.successStatus}, null, new byte[0]);`;
      out.push(
        '',
        '    /** Only what was set is sent: an explicit null is written, an untouched property is not. */',
        `    @${test}`,
        `    void ${view.operation.id}SendsExplicitNullApartFromAbsent() throws Exception {`,
        `        ${respond}`,
        `        api.${view.operation.id}(${callArguments(view, `new ${type}().${javaField(triState.name)}(null)`).join(', ')});`,
        `        assertJson(${javaString(compactJson({ [triState.name]: null }))}, server.bodyText());`,
        '',
        `        ${respond}`,
        `        api.${view.operation.id}(${callArguments(view, `new ${type}()`).join(', ')});`,
        '        assertJson("{}", server.bodyText());',
        '    }',
      );
    }

    // --- error responses become ApiException carrying the error model of the contract
    const failing = group.operations.find((view) => errorModels(view, model).length > 0);
    if (failing) {
      const error = errorModels(failing, model)[0]!;
      const status = /^\d+$/.test(error.status) ? Number(error.status) : 500;
      const errorType = file.use(`${layout.model}.${javaClass(error.schema)}`);
      const errorJson = compactJson(sampleObject(model, error.schema, 'full'));
      out.push(
        '',
        `    @${test}`,
        '    void errorResponsesCarryTheErrorModel() throws Exception {',
        `        server.respond(${status}, ${javaString(error.mediaType)}, ${javaString(errorJson)});`,
        `        ${file.use(`${layout.client}.ApiException`)} exception = ${assertions}.assertThrows(ApiException.class, () -> api.${failing.operation.id}(${callArguments(failing).join(', ')}));`,
        `        ${assertions}.assertEquals(${status}, exception.getStatus());`,
        `        ${assertions}.assertNotNull(exception.getError(${errorType}.class));`,
        `        assertJson(${javaString(errorJson)}, client.getObjectMapper().writeValueAsString(exception.getError()));`,
        `        assertJson(${javaString(errorJson)}, exception.getBody());`,
        '    }',
      );
    }
    out.push('}');
    context.write(file.path, file.render(out.join('\n')));
  }
}

// ---------------------------------------------------------------- generator

function generate(context: GenerateContext<ClientSettings>): void {
  const { model } = context;
  const layout = layoutOf(context);
  const groups = apiGroups(model);
  const version = mavenVersion(context.version);

  writeModels(context, { ...layout.types, strictNulls: false, sealed: layout.java >= 17 });
  for (const group of groups) {
    const api = apiClass(group, model, layout);
    context.write(api.file.path, api.content);
    for (const view of group.operations) {
      if (view.resultForm) {
        const response = resultClass(view, layout.api, layout.types);
        context.write(response.file.path, response.content);
      }
      if (!view.paramsName) continue;
      const params = paramsClass(view, model, layout.api, layout.types);
      context.write(params.file.path, params.content);
    }
  }
  for (const runtime of runtimeFiles(layout.client, model, `${layout.coordinates.artifactId}/${version}`, layout.settings.transport)) context.write(runtime.path, runtime.content);
  const info = apiInfoFile(context, layout.base, version);
  context.write(info.path, info.content);
  context.write('pom.xml', pom(context, layout));
  context.write('README.md', readme(context, groups, layout));
  testSources(context, groups, layout);
  const events: EventLayout = {
    pkg: `${layout.base}.events`,
    model: layout.model,
    mapper: 'com.fasterxml.jackson.databind.ObjectMapper',
    defaultMapper: { use: `${layout.client}.ApiClient`, expression: 'defaultObjectMapper()' },
    server: false,
  };
  writeEvents(context, events);
  writeEventTests(context, {
    ...events,
    testPkg: layout.base,
    mapperSetup: (java) => ({ annotations: [], field: `    private final ${java.use(events.mapper)} mapper = ${java.use(`${layout.client}.ApiClient`)}.defaultObjectMapper();` }),
  });

  declareApiSymbols(context, groups, layout.types.binaryType);
  for (const view of groups.flatMap((group) => group.operations)) declareResultSymbols(context, view, layout.types.binaryType);
  for (const scheme of Object.values(model.securitySchemes)) context.symbol(`client:ApiClient.Builder.${camelCase(scheme.name)}`, `Builder ${camelCase(scheme.name)}(Supplier<String>)`);
  context.symbol('requires:java', `>=${layout.java}`);
  context.symbol('package', layout.base);
  context.artifact({
    ecosystem: 'maven',
    coordinates: { groupId: layout.coordinates.groupId, artifactId: layout.coordinates.artifactId },
    version,
    toolchain: { java: String(layout.java), maven: '>=3.9' },
  });
}

const PINS = { jackson: '2.23.0', junit: '5.14.4', httpClient5: '5.6.5' };

export const javaClient: Generator<ClientSettings> = {
  id: 'java-client',
  kind: 'client',
  language: 'java',
  description: 'Java HTTP client library: one class per tag, typed models and errors, and an event dispatcher.',
  features: ['events'],
  profiles: [
    {
      id: 'java8-apache-httpclient',
      description: 'Java 8 to 10: no java.net.http and HttpURLConnection cannot send PATCH, so Apache HttpClient 5 is used.',
      language: '>=8 <11',
      settings: { transport: 'apache', ...PINS },
    },
    {
      id: 'java11-jdk-httpclient',
      description: 'Java 11 to 25: java.net.http.HttpClient, without any HTTP dependency.',
      language: '>=11 <26',
      settings: { transport: 'jdk', ...PINS },
    },
  ],
  artifactSchema: MAVEN_ARTIFACT_SCHEMA,
  optionsSchema: { type: 'object', additionalProperties: false },
  generate,
};
