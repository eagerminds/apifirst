import {
  apiGroups,
  compactJson,
  fail,
  isTriState,
  mavenVersion,
  objectSchema,
  sampleObject,
  sampleOf,
  statusName,
  upperSnakeCase,
  type ApiGroup,
  type ApiModel,
  type GenerateContext,
  type Generator,
  type ObjectSchema,
  type OperationView,
  type OutcomeView,
  type TypeUse,
} from '@api-first/core/sdk';
import { writeEventTests, writeEvents, type EventLayout } from '../common/events.js';
import {
  JavaFile,
  MAVEN_ARTIFACT_SCHEMA,
  apiInfoFile,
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
  xml,
  type JavaTypeOptions,
  type MavenCoordinates,
} from '../common/java.js';
import { jsonSchemas, writeModels, type ModelOptions } from '../common/models.js';
import { contentType, declareApiSymbols, javaValueOf, localName, methodArguments, paramsClass, parameterSamples, returnType } from '../common/operations.js';
import { declareResultSymbols, headerSampleExpression, resultClass, resultClassName, sampleOfHeader } from '../common/results.js';

interface SpringSettings {
  /** Spring Boot version the library is compiled and tested against unless the target pins another. */
  springBoot: string;
  /** Bean Validation root package: the javax to jakarta move is the main incompatibility between lines. */
  validation: 'javax.validation' | 'jakarta.validation';
  /** Package of the ObjectMapper Spring Boot configures (Jackson 2 or 3); only tests refer to it. */
  jackson: 'com.fasterxml.jackson' | 'tools.jackson';
}

const RESOURCE = 'org.springframework.core.io.Resource';
const WEB = 'org.springframework.web.bind.annotation';
const HTTP = 'org.springframework.http';

interface Layout {
  coordinates: MavenCoordinates;
  java: number;
  settings: SpringSettings;
  springBoot: string;
  base: string;
  model: string;
  api: string;
  web: string;
  /** Package of the generated tests; kept apart so their application does not scan the library. */
  tests: string;
  types: JavaTypeOptions;
}

function layoutOf(context: GenerateContext<SpringSettings>): Layout {
  const coordinates = context.target.artifact as MavenCoordinates;
  const settings = context.target.profile.settings;
  const requested = context.target.framework?.version ?? '';
  const base = coordinates.package;
  return {
    coordinates,
    java: Number.parseInt(context.target.language.version, 10),
    settings,
    springBoot: /^\d+\.\d+\.\d+$/.test(requested) ? requested : settings.springBoot,
    base,
    model: `${base}.model`,
    api: `${base}.api`,
    web: `${base}.web`,
    tests: `${base}.contracttest`,
    types: { modelPackage: `${base}.model`, binaryType: RESOURCE },
  };
}

/**
 * The bundled contract, in the base package of the library rather than at the root of the class
 * path, where the contracts of two libraries would collide: `ApiInfo.class.getResource("openapi.json")`.
 */
function contractResource(layout: Layout): string {
  return `src/main/resources/${layout.base.replace(/\./g, '/')}/openapi.json`;
}

function dateFormat(file: JavaFile, use: TypeUse): string {
  const inner = use.type.kind === 'array' ? use.type.items.type : use.type;
  if (inner.kind !== 'string' || (inner.format !== 'date' && inner.format !== 'date-time')) return '';
  const annotation = file.use('org.springframework.format.annotation.DateTimeFormat');
  return `@${annotation}(iso = ${annotation}.ISO.${inner.format === 'date' ? 'DATE' : 'DATE_TIME'}) `;
}

function mediaTypeExpression(file: JavaFile, mediaType: string): string {
  const type = file.use(`${HTTP}.MediaType`);
  return mediaType === 'application/json' ? `${type}.APPLICATION_JSON` : `${type}.parseMediaType(${javaString(mediaType)})`;
}

// ---------------------------------------------------------------- main sources

function apiInterface(group: ApiGroup, layout: Layout): { file: JavaFile; content: string } {
  const name = `${group.name}Api`;
  const file = new JavaFile(layout.api, name);
  const out = [
    ...javadoc(`${group.description ?? `${group.tag} operations.`}\nImplement this interface as a Spring bean with the business logic; ${group.name}ApiController exposes it over HTTP as the contract defines.`),
    `public interface ${name} {`,
  ];
  for (const view of group.operations) {
    const { operation } = view;
    const args = methodArguments(file, view, layout.types, layout.api);
    out.push(
      '',
      ...javadoc([operation.summary, operation.description, `${operation.method.toUpperCase()} ${operation.path}`].filter(Boolean).join('\n'), '    '),
      ...(operation.deprecated ? ['    @Deprecated'] : []),
      `    ${returnType(file, view, layout.types, layout.api)} ${operation.id}(${args.map((arg) => `${arg.type} ${arg.name}`).join(', ')});`,
    );
  }
  out.push('}');
  return { file, content: file.render(out.join('\n')) };
}

function controllerMethod(file: JavaFile, view: OperationView, model: ApiModel, layout: Layout): string[] {
  const { operation } = view;
  const types = layout.types;
  const names = new Set<string>();
  const unique = (name: string) => {
    let candidate = localName(name);
    while (names.has(candidate)) candidate += 'Value';
    names.add(candidate);
    return candidate;
  };
  const signature: string[] = [];
  const before: string[] = [];
  const call: string[] = [];

  for (const parameter of view.pathParams) {
    const name = unique(parameter.name);
    signature.push(`@${file.use(`${WEB}.PathVariable`)}(${javaString(parameter.name)}) ${dateFormat(file, parameter.type)}${javaType(file, parameter.type, types)} ${name}`);
    call.push(name);
  }

  if (view.body) {
    const required = view.body.required ? '' : '(required = false)';
    const requestBody = () => file.use(`${WEB}.RequestBody`);
    if (view.body.kind === 'json') {
      signature.push(`@${file.use(`${layout.settings.validation}.Valid`)} @${requestBody()}${required} ${contentType(file, view.body, types)} body`);
    } else if (view.body.kind === 'multipart' || view.body.kind === 'form') {
      const form = objectSchema(model, view.body.type.type);
      if (!form) fail(`Operation ${operation.id}: the form body must be a named object schema.`);
      const formType = javaType(file, view.body.type, types);
      const setters: string[] = [];
      for (const property of form.properties) {
        const name = unique(property.name);
        const optional = property.required ? '' : ', required = false';
        const kind = property.type.type;
        if (kind.kind === 'binary') {
          signature.push(`@${file.use(`${WEB}.RequestPart`)}(name = ${javaString(property.name)}${optional}) ${file.use('org.springframework.web.multipart.MultipartFile')} ${name}`);
          setters.push(`.${javaField(property.name)}(${name} == null ? null : ${name}.getResource())`);
        } else if (kind.kind === 'array' && kind.items.type.kind === 'binary') {
          const multipart = file.use('org.springframework.web.multipart.MultipartFile');
          signature.push(`@${file.use(`${WEB}.RequestPart`)}(name = ${javaString(property.name)}${optional}) ${file.use('java.util.List')}<${multipart}> ${name}`);
          setters.push(`.${javaField(property.name)}(${name} == null ? null : ${name}.stream().map(${multipart}::getResource).collect(${file.use('java.util.stream.Collectors')}.toList()))`);
        } else {
          signature.push(`@${file.use(`${WEB}.RequestParam`)}(name = ${javaString(property.name)}${optional}) ${dateFormat(file, property.type)}${javaType(file, property.type, types)} ${name}`);
          setters.push(`.${javaField(property.name)}(${name})`);
        }
      }
      before.push(`${formType} body = new ${formType}()`, ...setters.map((setter, index) => `        ${setter}${index === setters.length - 1 ? ';' : ''}`), 'validate(body);');
    } else {
      signature.push(`@${requestBody()}${required} ${contentType(file, view.body, types)} body`);
    }
    call.push('body');
  }

  if (view.paramsName) {
    const paramsType = file.use(`${layout.api}.${view.paramsName}`);
    const setters: string[] = [];
    for (const parameter of view.optionParams) {
      const name = unique(parameter.name);
      const annotation = file.use(`${WEB}.${parameter.in === 'query' ? 'RequestParam' : 'RequestHeader'}`);
      const fallback = parameter.type.default !== undefined && parameter.in === 'query' ? `, defaultValue = ${javaString(String(parameter.type.default))}` : '';
      const required = parameter.required ? '' : ', required = false';
      signature.push(`@${annotation}(name = ${javaString(parameter.name)}${required}${fallback}) ${dateFormat(file, parameter.type)}${javaType(file, parameter.type, types)} ${name}`);
      setters.push(`.${localName(parameter.name)}(${name})`);
    }
    before.push(`${paramsType} params = new ${paramsType}()`, ...setters.map((setter, index) => `        ${setter}${index === setters.length - 1 ? ';' : ''}`), 'validate(params);');
    call.push('params');
  }

  const responseEntity = file.use(`${HTTP}.ResponseEntity`);
  const invocation = `api.${operation.id}(${call.join(', ')})`;
  const result = returnType(file, view, types, layout.api);
  const body: string[] = [...before];
  if (view.resultForm) {
    const list = file.use('java.util.List');
    body.push(
      `${result} result = ${invocation};`,
      'String breach = result == null ? "returned no response" : result.contractBreach();',
      'if (breach != null) {',
      `    return contractBreach(${javaString(operation.id)}, breach);`,
      '}',
      `${responseEntity}.BodyBuilder response = ${responseEntity}.status(result.getStatus());`,
      `for (${file.use('java.util.Map')}.Entry<String, ${list}<String>> header : result.getHeaders().entrySet()) {`,
      '    response.header(header.getKey(), header.getValue().toArray(new String[0]));',
      '}',
      'switch (result.getStatus()) {',
    );
    for (const outcome of view.outcomes) {
      if (!outcome.result) continue;
      body.push(`    case ${outcome.status}:`);
      if (outcome.result.kind === 'binary') {
        const resource = file.use(RESOURCE);
        body.push(
          `        ${resource} file = (${resource}) result.getBody();`,
          '        if (file != null && file.getFilename() != null) {',
          `            response.header(${file.use(`${HTTP}.HttpHeaders`)}.CONTENT_DISPOSITION, ${file.use(`${HTTP}.ContentDisposition`)}.builder("attachment").filename(file.getFilename()).build().toString());`,
          '        }',
          `        return response.contentType(${mediaTypeExpression(file, outcome.result.mediaType)}).body(file);`,
        );
      } else {
        body.push(`        return response.contentType(${mediaTypeExpression(file, outcome.result.mediaType)}).body(result.getBody());`);
      }
    }
    body.push('    default:', '        return response.build();', '}');
  } else if (!view.result) {
    body.push(`${invocation};`, `return ${responseEntity}.status(${view.successStatus}).build();`);
  } else if (view.result.kind === 'binary') {
    body.push(
      `${result} result = ${invocation};`,
      `${responseEntity}.BodyBuilder response = ${responseEntity}.status(${view.successStatus}).contentType(${mediaTypeExpression(file, view.result.mediaType)});`,
      'if (result.getFilename() != null) {',
      `    response.header(${file.use(`${HTTP}.HttpHeaders`)}.CONTENT_DISPOSITION, ${file.use(`${HTTP}.ContentDisposition`)}.builder("attachment").filename(result.getFilename()).build().toString());`,
      '}',
      'return response.body(result);',
    );
  } else {
    body.push(`${result} result = ${invocation};`, `return ${responseEntity}.status(${view.successStatus}).contentType(${mediaTypeExpression(file, view.result.mediaType)}).body(result);`);
  }

  const method = `${file.use(`${WEB}.RequestMethod`)}.${operation.method.toUpperCase()}`;
  const consumes = view.body ? `, consumes = ${javaString(view.body.mediaType)}` : '';
  return [
    ...(operation.deprecated ? ['    @Deprecated'] : []),
    `    @${file.use(`${WEB}.RequestMapping`)}(method = ${method}, path = ${javaString(operation.path)}${consumes})`,
    `    public ${responseEntity}<${view.resultForm ? 'Object' : result === 'void' ? 'Void' : result}> ${operation.id}(`,
    signature.map((line) => `            ${line}`).join(',\n') + (signature.length > 0 ? ') {' : ''),
    ...(signature.length === 0 ? ['            ) {'] : []),
    ...body.map((line) => `        ${line}`),
    '    }',
  ].filter((line) => line !== '');
}

function controller(group: ApiGroup, model: ApiModel, layout: Layout): { file: JavaFile; content: string } {
  const name = `${group.name}ApiController`;
  const file = new JavaFile(layout.web, name);
  const api = file.use(`${layout.api}.${group.name}Api`);
  const validator = file.use(`${layout.settings.validation}.Validator`);
  const needsValidation = group.operations.some((view) => view.paramsName || view.body?.kind === 'multipart' || view.body?.kind === 'form');
  const out = [
    ...javadoc(`HTTP adapter of ${group.name}Api: maps requests to the interface as the contract defines and applies its validation rules.`),
    `@${file.use(`${WEB}.RestController`)}`,
    `public class ${name} {`,
    '',
    `    private final ${api} api;`,
    `    private final ${validator} validator;`,
    '',
    `    public ${name}(${api} api, ${validator} validator) {`,
    '        this.api = api;',
    '        this.validator = validator;',
    '    }',
  ];
  for (const view of group.operations) out.push('', ...controllerMethod(file, view, model, layout));
  if (group.operations.some((view) => view.resultForm)) {
    const map = file.use('java.util.Map');
    out.push(
      '',
      '    /** A result that breaks the contract (a required header left out) is a server error: 500 problem+json. */',
      `    private ${file.use(`${HTTP}.ResponseEntity`)}<Object> contractBreach(String operation, String detail) {`,
      `        ${map}<String, Object> problem = new ${file.use('java.util.LinkedHashMap')}<>();`,
      '        problem.put("type", "about:blank");',
      '        problem.put("title", "Internal Server Error");',
      '        problem.put("status", 500);',
      '        problem.put("detail", "The implementation of " + operation + " " + detail + ".");',
      `        return ${file.use(`${HTTP}.ResponseEntity`)}.status(500).contentType(${file.use(`${HTTP}.MediaType`)}.APPLICATION_PROBLEM_JSON).body(problem);`,
      '    }',
    );
  }
  if (needsValidation) {
    const violation = file.use(`${layout.settings.validation}.ConstraintViolation`);
    out.push(
      '',
      '    private void validate(Object value) {',
      `        ${file.use('java.util.Set')}<${violation}<Object>> violations = validator.validate(value);`,
      '        if (!violations.isEmpty()) {',
      '            throw new RequestValidationException(violations);',
      '        }',
      '    }',
    );
  }
  out.push('}');
  return { file, content: file.render(out.join('\n')) };
}

function validationException(layout: Layout): { file: JavaFile; content: string } {
  const file = new JavaFile(layout.web, 'RequestValidationException');
  const violation = file.use(`${layout.settings.validation}.ConstraintViolation`);
  const set = file.use('java.util.Set');
  const body = `/**
 * Thrown when request parameters or form parts break the constraints of the contract.
 * It answers 400 by default; handle it in a controller advice to render the error body of your API.
 */
public class RequestValidationException extends ${file.use('org.springframework.web.server.ResponseStatusException')} {

    private static final long serialVersionUID = 1L;

    private final transient ${set}<? extends ${violation}<?>> violations;

    public RequestValidationException(${set}<? extends ${violation}<?>> violations) {
        super(${file.use(`${HTTP}.HttpStatus`)}.BAD_REQUEST, describe(violations));
        this.violations = violations;
    }

    public ${set}<? extends ${violation}<?>> getViolations() {
        return violations;
    }

    private static String describe(${set}<? extends ${violation}<?>> violations) {
        return violations.stream()
                .map(violation -> violation.getPropertyPath() + " " + violation.getMessage())
                .sorted()
                .collect(${file.use('java.util.stream.Collectors')}.joining("; "));
    }
}`;
  return { file, content: file.render(body) };
}

/** Enums that arrive as request parameters or form parts need a converter from their wire value. */
function parameterEnums(groups: ApiGroup[], model: ApiModel): string[] {
  const names = new Set<string>();
  const visit = (use: TypeUse) => {
    const type = use.type.kind === 'array' ? use.type.items.type : use.type;
    if (type.kind === 'ref' && model.schemas[type.name]?.kind === 'enum') names.add(type.name);
  };
  for (const group of groups) {
    for (const view of group.operations) {
      view.operation.parameters.forEach((parameter) => visit(parameter.type));
      const form = view.body && (view.body.kind === 'multipart' || view.body.kind === 'form') ? objectSchema(model, view.body.type.type) : undefined;
      form?.properties.forEach((property) => visit(property.type));
    }
  }
  return [...names].sort();
}

function converters(enums: string[], model: ApiModel, layout: Layout): { file: JavaFile; content: string } {
  const file = new JavaFile(layout.web, 'ApiConverters');
  const lines = enums.map((name) => {
    const type = file.use(`${layout.model}.${javaClass(name)}`);
    const schema = model.schemas[name];
    const converter = schema?.kind === 'enum' && schema.valueType === 'integer' ? `source -> ${type}.fromValue(Integer.valueOf(source))` : `${type}::fromValue`;
    return `        registry.addConverter(String.class, ${type}.class, ${converter});`;
  });
  const body = [
    '/** Converts request parameters to the enums of the contract using their wire values. */',
    `public class ApiConverters implements ${file.use('org.springframework.web.servlet.config.annotation.WebMvcConfigurer')} {`,
    '',
    '    @Override',
    `    public void addFormatters(${file.use('org.springframework.format.FormatterRegistry')} registry) {`,
    ...lines,
    '    }',
    '}',
  ].join('\n');
  return { file, content: file.render(body) };
}

function autoConfiguration(groups: ApiGroup[], hasConverters: boolean, layout: Layout): { file: JavaFile; content: string } {
  const file = new JavaFile(layout.web, 'ApiAutoConfiguration');
  const bean = file.use('org.springframework.context.annotation.Bean');
  const conditional = file.use('org.springframework.boot.autoconfigure.condition.ConditionalOnBean');
  const missing = file.use('org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean');
  const validator = file.use(`${layout.settings.validation}.Validator`);
  const out = [
    ...javadoc(
      'Registers the generated controllers. Each controller is created only when the application provides an implementation of its API interface, and not at all when the application already registered it (for instance through component scanning).',
    ),
    `@${file.use('org.springframework.boot.autoconfigure.AutoConfiguration')}`,
    'public class ApiAutoConfiguration {',
  ];
  for (const group of groups) {
    const api = file.use(`${layout.api}.${group.name}Api`);
    const name = `${group.name}ApiController`;
    out.push(
      '',
      `    @${bean}(name = ${javaString(`${layout.web}.${name}`)})`,
      `    @${conditional}(${api}.class)`,
      `    @${missing}`,
      `    public ${name} ${javaField(name)}(${api} api, ${validator} validator) {`,
      `        return new ${name}(api, validator);`,
      '    }',
    );
  }
  if (hasConverters) {
    out.push('', `    @${bean}(name = ${javaString(`${layout.web}.ApiConverters`)})`, '    public ApiConverters apiConverters() {', '        return new ApiConverters();', '    }');
  }
  out.push('}');
  return { file, content: file.render(out.join('\n')) };
}

function operationsEnum(groups: ApiGroup[], layout: Layout): { file: JavaFile; content: string } {
  const file = new JavaFile(layout.base, 'ApiOperation');
  const list = file.use('java.util.List');
  const arrays = file.use('java.util.Arrays');
  const collections = file.use('java.util.Collections');
  const strings = (values: string[]) => (values.length === 0 ? `${collections}.<String>emptyList()` : `${collections}.unmodifiableList(${arrays}.asList(${values.map(javaString).join(', ')}))`);
  const constants = groups.flatMap((group) =>
    group.operations.map(({ operation }) => {
      const schemes = [...new Set(operation.security.flatMap((requirement) => Object.keys(requirement)))];
      const scopes = [...new Set(operation.security.flatMap((requirement) => Object.values(requirement).flat()))];
      return `    ${upperSnakeCase(operation.id)}(${javaString(operation.id)}, ${javaString(operation.method.toUpperCase())}, ${javaString(operation.path)}, ${javaString(operation.tag)}, ${strings(schemes)}, ${strings(scopes)})`;
    }),
  );
  const body = `/**
 * HTTP metadata of every operation of the contract: route, tag and security requirements.
 * Useful to configure security rules, metrics or documentation without repeating the contract.
 */
public enum ApiOperation {

${constants.join(',\n')};

    private final String operationId;
    private final String method;
    private final String path;
    private final String tag;
    private final ${list}<String> securitySchemes;
    private final ${list}<String> scopes;

    ApiOperation(String operationId, String method, String path, String tag, ${list}<String> securitySchemes, ${list}<String> scopes) {
        this.operationId = operationId;
        this.method = method;
        this.path = path;
        this.tag = tag;
        this.securitySchemes = securitySchemes;
        this.scopes = scopes;
    }

    public String getOperationId() {
        return operationId;
    }

    /** HTTP method in upper case. */
    public String getMethod() {
        return method;
    }

    /** Path template as written in the contract, e.g. /orders/{orderId}. */
    public String getPath() {
        return path;
    }

    public String getTag() {
        return tag;
    }

    /** Security schemes accepted by the operation; empty when it is public. */
    public ${list}<String> getSecuritySchemes() {
        return securitySchemes;
    }

    public ${list}<String> getScopes() {
        return scopes;
    }

    public boolean isSecured() {
        return !securitySchemes.isEmpty();
    }
}`;
  return { file, content: file.render(body) };
}

function pom(context: GenerateContext<SpringSettings>, layout: Layout): string {
  const { coordinates } = layout;
  const dependency = (groupId: string, artifactId: string, scope?: string) => [
    '    <dependency>',
    `      <groupId>${groupId}</groupId>`,
    `      <artifactId>${artifactId}</artifactId>`,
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
    `  <name>${xml(context.model.info.title)} - Spring server library</name>`,
    `  <description>API interfaces, controllers and models of ${xml(context.model.info.title)} ${context.contract.version} for Spring Boot ${layout.springBoot} (Java ${layout.java}+).</description>`,
    ...pomLicenses(context.license),
    '',
    '  <properties>',
    '    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>',
    '    <project.build.outputTimestamp>2020-01-01T00:00:00Z</project.build.outputTimestamp>',
    ...compilerProperties(layout.java).map((line) => `    ${line}`),
    `    <spring-boot.version>${layout.springBoot}</spring-boot.version>`,
    '  </properties>',
    '',
    '  <dependencyManagement>',
    '    <dependencies>',
    '      <dependency>',
    '        <groupId>org.springframework.boot</groupId>',
    '        <artifactId>spring-boot-dependencies</artifactId>',
    '        <version>${spring-boot.version}</version>',
    '        <type>pom</type>',
    '        <scope>import</scope>',
    '      </dependency>',
    '    </dependencies>',
    '  </dependencyManagement>',
    '',
    '  <dependencies>',
    ...dependency('org.springframework', 'spring-webmvc'),
    ...dependency('org.springframework.boot', 'spring-boot-autoconfigure'),
    ...dependency('com.fasterxml.jackson.core', 'jackson-annotations'),
    // The events read and write their payloads with the ObjectMapper of the application.
    ...(context.model.events.length > 0 ? dependency(layout.settings.jackson === 'tools.jackson' ? 'tools.jackson.core' : 'com.fasterxml.jackson.core', 'jackson-databind') : []),
    ...dependency('jakarta.validation', 'jakarta.validation-api'),
    ...dependency('org.springframework.boot', 'spring-boot-starter-web', 'test'),
    ...dependency('org.springframework.boot', 'spring-boot-starter-validation', 'test'),
    ...dependency('org.springframework.boot', 'spring-boot-starter-test', 'test'),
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

function readme(context: GenerateContext<SpringSettings>, groups: ApiGroup[], layout: Layout): string {
  const first = groups[0]!;
  return `# ${context.model.info.title} — librería de servidor Spring

Librería generada por apifirst a partir del contrato \`${context.project}\` ${context.contract.version}. **No editar**: los cambios se pierden al regenerar.

- Coordenadas: \`${layout.coordinates.groupId}:${layout.coordinates.artifactId}:${mavenVersion(context.version)}\`
- Compatibilidad: Java ${layout.java}+ y Spring Boot ${context.target.profile.framework?.versions ?? ''} (perfil \`${context.target.profile.id}\`, compilada con ${layout.springBoot}).

## Uso

1. Añade la dependencia junto a \`spring-boot-starter-web\` y \`spring-boot-starter-validation\`.
2. Implementa las interfaces del paquete \`${layout.api}\` como beans de Spring:

\`\`\`java
@Service
class ${first.name}Service implements ${first.name}Api {
    // lógica de negocio
}
\`\`\`

Los controladores (\`${layout.web}\`) se registran solos mediante autoconfiguración cuando existe un bean de la interfaz
correspondiente; aplican las rutas, los códigos de estado y las validaciones del contrato.

- \`${layout.model}\`: DTOs con validaciones. Las propiedades opcionales y anulables distinguen ausente / null / valor con \`hasX()\`.
- \`${layout.base}.ApiOperation\`: metadatos HTTP de cada operación (ruta, método, seguridad).
- \`${layout.base}.ApiInfo\`: versión del contrato y del generador.
- \`RequestValidationException\`: error 400 de validación de parámetros; trátalo en un \`@RestControllerAdvice\` para dar formato a la respuesta.
`;
}

// ---------------------------------------------------------------- tests

function testSources(context: GenerateContext<SpringSettings>, groups: ApiGroup[], layout: Layout): void {
  const { model } = context;
  const root = 'src/test/java';
  const jacksonCore = `${layout.settings.jackson}.core.type.TypeReference`;
  const mapperType = `${layout.settings.jackson}.databind.ObjectMapper`;

  const application = new JavaFile(layout.tests, 'TestApplication', root);
  context.write(
    application.path,
    application.render(
      [
        '/** Minimal application used by the tests. It only scans this package: the controllers come from the auto-configuration of the library. */',
        `@${application.use('org.springframework.boot.autoconfigure.SpringBootApplication')}`,
        'public class TestApplication {',
        '}',
      ].join('\n'),
    ),
  );

  const support = new JavaFile(layout.tests, 'ContractTestSupport', root);
  const typeReference = support.use(jacksonCore);
  context.write(
    support.path,
    support.render(`@${support.use('org.springframework.boot.test.context.SpringBootTest')}
abstract class ContractTestSupport {

    @${support.use('org.springframework.beans.factory.annotation.Autowired')}
    private ${support.use('org.springframework.web.context.WebApplicationContext')} context;

    @Autowired
    protected ${support.use(mapperType)} mapper;

    protected ${support.use('org.springframework.test.web.servlet.MockMvc')} mvc;

    @${support.use('org.junit.jupiter.api.BeforeEach')}
    void createMockMvc() {
        mvc = ${support.use('org.springframework.test.web.servlet.setup.MockMvcBuilders')}.webAppContextSetup(context).build();
    }

    protected <T> T read(String json, ${typeReference}<T> type) throws Exception {
        return mapper.readValue(json, type);
    }

    protected String write(Object value) throws Exception {
        return mapper.writeValueAsString(value);
    }

    protected static void assertJson(String expected, String actual) throws Exception {
        ${support.use('org.skyscreamer.jsonassert.JSONAssert')}.assertEquals(expected, actual, ${support.use('org.skyscreamer.jsonassert.JSONCompareMode')}.STRICT);
    }

    protected static String content(${support.use('org.springframework.test.web.servlet.MvcResult')} result) throws Exception {
        return result.getResponse().getContentAsString(${support.use('java.nio.charset.StandardCharsets')}.UTF_8);
    }

    /** Text form of a parameter value as it travels in a URL or header. */
    protected static String text(Object value) {
        if (value instanceof ${support.use('java.util.List')}) {
            return ((List<?>) value).stream().map(ContractTestSupport::text).collect(${support.use('java.util.stream.Collectors')}.joining(","));
        }
        if (value instanceof ${support.use('java.time.OffsetDateTime')}) {
            return ${support.use('java.time.format.DateTimeFormatter')}.ISO_OFFSET_DATE_TIME.format((OffsetDateTime) value);
        }
        return String.valueOf(value);
    }
}`),
  );

  // --- model round trips with the ObjectMapper configured by Spring Boot
  const models = new JavaFile(layout.tests, 'ModelJsonTest', root);
  const modelsReference = models.use(jacksonCore);
  const cases: string[] = [];
  for (const schema of jsonSchemas(model)) {
    for (const mode of ['full', 'minimal', 'nulls'] as const) {
      cases.push(
        '',
        `    @${models.use('org.junit.jupiter.api.Test')}`,
        `    void ${javaField(schema.name)}${mode === 'full' ? 'Full' : mode === 'minimal' ? 'Minimal' : 'WithNulls'}() throws Exception {`,
        `        assertRoundTrip(${javaString(compactJson(sampleObject(model, schema.name, mode)))}, new ${modelsReference}<${models.use(`${layout.model}.${javaClass(schema.name)}`)}>() { });`,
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
@${models.use('org.springframework.boot.test.context.SpringBootTest')}
class ModelJsonTest {

    @${models.use('org.springframework.beans.factory.annotation.Autowired')}
    private ${models.use(mapperType)} mapper;

    private <T> void assertRoundTrip(String json, ${modelsReference}<T> type) throws Exception {
        T value = mapper.readValue(json, type);
        ${models.use('org.skyscreamer.jsonassert.JSONAssert')}.assertEquals(json, mapper.writeValueAsString(value), ${models.use('org.skyscreamer.jsonassert.JSONCompareMode')}.STRICT);
    }
${cases.join('\n')}
}`),
  );

  for (const group of groups) {
    stub(context, group, layout, root);
    contractTest(context, group, layout, root, jacksonCore);
  }
}

function stub(context: GenerateContext<SpringSettings>, group: ApiGroup, layout: Layout, root: string): void {
  const name = `Stub${group.name}Api`;
  const file = new JavaFile(layout.tests, name, root);
  const api = file.use(`${layout.api}.${group.name}Api`);
  const out = [
    '/** Test double: records what the controller passes and returns what the test prepared. */',
    `@${file.use('org.springframework.stereotype.Component')}`,
    '@SuppressWarnings("unchecked")',
    `class ${name} implements ${api} {`,
    '',
    `    final ${file.use('java.util.Map')}<String, Object> received = new ${file.use('java.util.LinkedHashMap')}<>();`,
    '    Object result;',
  ];
  for (const view of group.operations) {
    const args = methodArguments(file, view, layout.types, layout.api);
    const type = returnType(file, view, layout.types, layout.api);
    out.push(
      '',
      '    @Override',
      `    public ${type} ${view.operation.id}(${args.map((arg) => `${arg.type} ${arg.name}`).join(', ')}) {`,
      ...args.map((arg) => `        received.put(${javaString(arg.name)}, ${arg.name});`),
      ...(type === 'void' ? [] : [`        return (${type}) result;`]),
      '    }',
    );
  }
  out.push('}');
  context.write(file.path, file.render(out.join('\n')));
}

function contractTest(context: GenerateContext<SpringSettings>, group: ApiGroup, layout: Layout, root: string, typeReferenceName: string): void {
  const { model } = context;
  const name = `${group.name}ApiContractTest`;
  const file = new JavaFile(layout.tests, name, root);
  const test = file.use('org.junit.jupiter.api.Test');
  const typeReference = file.use(typeReferenceName);
  const builders = file.use('org.springframework.test.web.servlet.request.MockMvcRequestBuilders');
  const status = `${file.use('org.springframework.test.web.servlet.result.MockMvcResultMatchers')}.status()`;
  const httpMethod = file.use(`${HTTP}.HttpMethod`);
  const assertions = file.use('org.junit.jupiter.api.Assertions');
  const utf8 = () => `${file.use('java.nio.charset.StandardCharsets')}.UTF_8`;

  const out = [
    ...javadoc(`Checks that ${group.name}ApiController honours the contract: routes, parameters, bodies, status codes and validation.`),
    `class ${name} extends ContractTestSupport {`,
    '',
    `    @${file.use('org.springframework.beans.factory.annotation.Autowired')}`,
    `    private Stub${group.name}Api stub;`,
    '',
    `    @${file.use('org.junit.jupiter.api.BeforeEach')}`,
    '    void resetStub() {',
    '        stub.received.clear();',
    '        stub.result = null;',
    '    }',
  ];

  /** `perform(...)` expression for an operation; `overrides` replace sample values in negative tests. */
  const request = (view: OperationView, overrides: { body?: string; query?: Record<string, string> } = {}): string[] => {
    const { operation } = view;
    const pathValues = view.pathParams.map((parameter) => javaString(parameterSamples(model, parameter)[0] ?? ''));
    const uriArguments = [javaString(operation.path), ...pathValues].join(', ');
    const lines: string[] = [];
    if (view.body?.kind === 'multipart') {
      lines.push(`${builders}.multipart(${uriArguments})`);
      if (operation.method !== 'post') lines.push(`        .with(servletRequest -> { servletRequest.setMethod(${javaString(operation.method.toUpperCase())}); return servletRequest; })`);
      const form = objectSchema(model, view.body.type.type)!;
      for (const property of form.properties) {
        const kind = property.type.type;
        if (kind.kind === 'binary' || (kind.kind === 'array' && kind.items.type.kind === 'binary')) {
          lines.push(`        .file(new ${file.use('org.springframework.mock.web.MockMultipartFile')}(${javaString(property.name)}, "sample.txt", "text/plain", "sample-content".getBytes(${utf8()})))`);
        } else {
          const sample = sampleOf(model, property.type, 'full', property.name);
          for (const value of Array.isArray(sample) ? sample : [sample]) lines.push(`        .param(${javaString(property.name)}, ${javaString(String(value))})`);
        }
      }
    } else {
      lines.push(`${builders}.request(${httpMethod}.${operation.method.toUpperCase()}, ${uriArguments})`);
    }
    for (const parameter of view.queryParams) {
      const values = overrides.query?.[parameter.name] !== undefined ? [overrides.query[parameter.name]!] : parameterSamples(model, parameter);
      lines.push(`        .param(${javaString(parameter.name)}, ${values.map(javaString).join(', ')})`);
    }
    for (const parameter of view.headerParams) lines.push(`        .header(${javaString(parameter.name)}, ${javaString(parameterSamples(model, parameter).join(','))})`);
    if (view.body && view.body.kind !== 'multipart') {
      const formFields = (): string =>
        objectSchema(model, view.body!.type.type)!
          .properties.flatMap((property) => {
            const sample = sampleOf(model, property.type, 'full', property.name);
            return (Array.isArray(sample) ? sample : [sample]).map((value) => `${encodeURIComponent(property.name)}=${encodeURIComponent(String(value))}`);
          })
          .join('&');
      const content =
        overrides.body !== undefined
          ? javaString(overrides.body)
          : view.body.kind === 'json'
            ? javaString(compactJson(sampleOf(model, view.body.type, 'full')))
            : view.body.kind === 'form'
              ? javaString(formFields())
              : `"sample-content".getBytes(${utf8()})`;
      lines.push(`        .contentType(${javaString(view.body.mediaType)})`, `        .content(${content})`);
    }
    return lines;
  };

  /** Expression building the typed result of a success response, with sample body and headers. */
  const outcomeExpression = (view: OperationView, outcome: OutcomeView, withRequired = true): string => {
    const responseType = file.use(`${layout.api}.${resultClassName(view)}`);
    const valueOf = (use: TypeUse, text: string) => javaValueOf(file, use, text, layout.types, model);
    const args: string[] = [];
    if (outcome.result?.kind === 'json') args.push(`read(${javaString(compactJson(sampleOf(model, outcome.result.type, 'full')))}, new ${typeReference}<${contentType(file, outcome.result, layout.types)}>() { })`);
    else if (outcome.result?.kind === 'binary') args.push(`new ${file.use('org.springframework.core.io.ByteArrayResource')}("sample-content".getBytes(${utf8()}))`);
    else if (outcome.result?.kind === 'text') args.push('"sample"');
    for (const header of outcome.headers.filter((candidate) => candidate.required)) args.push(withRequired ? headerSampleExpression(file, model, header, valueOf) : 'null');
    const optional = outcome.headers.filter((header) => !header.required).map((header) => `.${javaField(header.key)}(${headerSampleExpression(file, model, header, valueOf)})`);
    return `${responseType}.${statusName(outcome.status)}(${args.join(', ')})${optional.join('')}`;
  };
  const headerAssertions = (outcome: OutcomeView): string[] =>
    outcome.headers.map((header) => `        ${assertions}.assertEquals(${file.use('java.util.Arrays')}.asList(${sampleOfHeader(model, header).map(javaString).join(', ')}), result.getResponse().getHeaders(${javaString(header.name)}));`);

  for (const view of group.operations) {
    const { operation } = view;
    const resultJson = view.result?.kind === 'json' ? compactJson(sampleOf(model, view.result.type, 'full')) : undefined;
    out.push('', `    @${test}`, `    void ${operation.id}() throws Exception {`);
    if (view.resultForm) {
      out.push(`        stub.result = ${outcomeExpression(view, view.outcomes[0]!)};`);
    } else if (view.result?.kind === 'json') {
      out.push(`        stub.result = read(${javaString(resultJson!)}, new ${typeReference}<${contentType(file, view.result, layout.types)}>() { });`);
    } else if (view.result?.kind === 'binary') {
      out.push(
        `        stub.result = new ${file.use('org.springframework.core.io.ByteArrayResource')}("sample-content".getBytes(${utf8()})) {`,
        '            @Override',
        '            public String getFilename() {',
        '                return "sample.bin";',
        '            }',
        '        };',
      );
    } else if (view.result?.kind === 'text') {
      out.push('        stub.result = "sample";');
    }
    const lines = request(view);
    out.push(`        ${file.use('org.springframework.test.web.servlet.MvcResult')} result = mvc.perform(${lines[0]}`, ...lines.slice(1).map((line) => `        ${line}`));
    out[out.length - 1] += ')';
    out.push(`                .andExpect(${status}.is(${view.successStatus}))`, '                .andReturn();');

    if (view.resultForm) out.push(...headerAssertions(view.outcomes[0]!));
    if (resultJson !== undefined) out.push(`        assertJson(${javaString(resultJson)}, content(result));`);
    else if (view.result?.kind === 'binary' && view.resultForm) out.push(`        ${assertions}.assertArrayEquals("sample-content".getBytes(${utf8()}), result.getResponse().getContentAsByteArray());`);
    else if (view.result?.kind === 'binary') {
      out.push(
        `        ${assertions}.assertArrayEquals("sample-content".getBytes(${utf8()}), result.getResponse().getContentAsByteArray());`,
        `        ${assertions}.assertTrue(result.getResponse().getHeader("Content-Disposition").contains("sample.bin"));`,
      );
    }
    for (const parameter of view.pathParams) {
      out.push(`        ${assertions}.assertEquals(${javaString(parameterSamples(model, parameter)[0] ?? '')}, text(stub.received.get(${javaString(localName(parameter.name))})));`);
    }
    if (view.body?.kind === 'json') {
      out.push(`        assertJson(${javaString(compactJson(sampleOf(model, view.body.type, 'full')))}, write(stub.received.get("body")));`);
    } else if (view.body?.kind === 'multipart' || view.body?.kind === 'form') {
      const form = objectSchema(model, view.body.type.type)!;
      const formType = javaType(file, view.body.type, layout.types);
      out.push(`        ${formType} form = (${formType}) stub.received.get("body");`);
      for (const property of form.properties) {
        const accessor = `form.get${javaField(property.name).charAt(0).toUpperCase()}${javaField(property.name).slice(1)}()`;
        if (property.type.type.kind === 'binary') out.push(`        ${assertions}.assertEquals("sample.txt", ${accessor}.getFilename());`);
        else if (property.type.type.kind !== 'array') out.push(`        ${assertions}.assertEquals(${javaString(String(sampleOf(model, property.type, 'full', property.name)))}, text(${accessor}));`);
      }
    }
    if (view.paramsName) {
      const paramsType = file.use(`${layout.api}.${view.paramsName}`);
      out.push(`        ${paramsType} params = (${paramsType}) stub.received.get("params");`);
      for (const parameter of view.optionParams) {
        const field = localName(parameter.name);
        out.push(`        ${assertions}.assertEquals(${javaString(parameterSamples(model, parameter).join(','))}, text(params.get${field.charAt(0).toUpperCase()}${field.slice(1)}()));`);
      }
    }
    out.push('    }');

    // --- every success response of a typed result, and a result that breaks the contract
    if (view.resultForm) {
      for (const outcome of view.outcomes.slice(1)) {
        const lines = request(view);
        out.push('', `    @${test}`, `    void ${operation.id}Answers${outcome.status}() throws Exception {`, `        stub.result = ${outcomeExpression(view, outcome)};`);
        out.push(`        ${file.use('org.springframework.test.web.servlet.MvcResult')} result = mvc.perform(${lines[0]}`, ...lines.slice(1).map((line) => `        ${line}`));
        out[out.length - 1] += ')';
        out.push(`                .andExpect(${status}.is(${outcome.status}))`, '                .andReturn();', ...headerAssertions(outcome));
        if (outcome.result?.kind === 'json') out.push(`        assertJson(${javaString(compactJson(sampleOf(model, outcome.result.type, 'full')))}, content(result));`);
        out.push('    }');
      }
      const breach = (suffix: string, result: string, detail: string) => {
        const lines = request(view);
        out.push('', `    @${test}`, `    void ${operation.id}${suffix}() throws Exception {`, `        stub.result = ${result};`);
        out.push(`        ${file.use('org.springframework.test.web.servlet.MvcResult')} result = mvc.perform(${lines[0]}`, ...lines.slice(1).map((line) => `        ${line}`));
        out[out.length - 1] += ')';
        out.push(
          `                .andExpect(${status}.is(500))`,
          '                .andReturn();',
          `        ${assertions}.assertEquals("application/problem+json", result.getResponse().getContentType());`,
          `        ${assertions}.assertTrue(content(result).contains(${javaString(detail)}));`,
          '    }',
        );
      };
      breach('WithoutResultAnswers500', 'null', 'returned no response');
      const withRequired = view.outcomes.find((outcome) => outcome.headers.some((header) => header.required));
      if (withRequired) breach('WithoutRequiredHeaderAnswers500', outcomeExpression(view, withRequired, false), `required header ${withRequired.headers.find((header) => header.required)!.name}`);
    }

    // --- the contract's validation rules are enforced before the business logic runs
    const bodySchema = view.body?.kind === 'json' ? objectSchema(model, view.body.type.type) : undefined;
    const negative = (suffix: string, lines: string[], comment: string) => {
      out.push('', `    /** ${comment} */`, `    @${test}`, `    void ${operation.id}${suffix}() throws Exception {`, `        mvc.perform(${lines[0]}`, ...lines.slice(1).map((line) => `        ${line}`));
      out[out.length - 1] += ')';
      out.push(`                .andExpect(${status}.is(400));`, `        ${assertions}.assertTrue(stub.received.isEmpty());`, '    }');
    };
    if (bodySchema && hasRequired(bodySchema)) {
      negative('RejectsMissingRequiredProperties', request(view, { body: '{}' }), 'A body without its required properties is rejected.');
    }
    const strict = bodySchema?.properties.find((property) => !property.required && !property.type.nullable && property.name !== bodySchema.discriminator?.propertyName);
    if (bodySchema && strict) {
      const invalid = { ...(sampleObject(model, bodySchema.name, 'full') as Record<string, unknown>), [strict.name]: null };
      negative('RejectsNullForNonNullableProperty', request(view, { body: compactJson(invalid) }), `"${strict.name}" may be omitted but not set to null.`);
    }
    const triState = bodySchema?.properties.find(isTriState);
    if (bodySchema && triState && !hasRequired(bodySchema)) {
      const explicitNull = compactJson({ [triState.name]: null });
      const lines = request(view, { body: explicitNull });
      out.push(
        '',
        `    /** An explicit null reaches the business logic as "present and null"; what was not sent stays absent. */`,
        `    @${test}`,
        `    void ${operation.id}KeepsExplicitNullApartFromAbsent() throws Exception {`,
        `        mvc.perform(${lines[0]}`,
        ...lines.slice(1).map((line) => `        ${line}`),
      );
      out[out.length - 1] += ')';
      const received = javaType(file, view.body!.type, layout.types);
      const accessor = `${javaField(triState.name).charAt(0).toUpperCase()}${javaField(triState.name).slice(1)}`;
      out.push(
        `                .andExpect(${status}.is(${view.successStatus}));`,
        `        ${received} received = (${received}) stub.received.get("body");`,
        `        ${assertions}.assertTrue(received.has${accessor}());`,
        `        ${assertions}.assertNull(received.get${accessor}());`,
        `        assertJson(${javaString(explicitNull)}, write(received));`,
        '    }',
      );
    }
    const bounded = view.queryParams.find((parameter) => parameter.type.type.kind === 'integer' && parameter.type.constraints.maximum !== undefined);
    if (bounded) {
      negative('RejectsParameterOutOfRange', request(view, { query: { [bounded.name]: String(bounded.type.constraints.maximum! + 1) } }), `"${bounded.name}" above its maximum is rejected.`);
    }
  }
  out.push('}');
  context.write(file.path, file.render(out.join('\n')));
}

function hasRequired(schema: ObjectSchema): boolean {
  return schema.properties.some((property) => property.required && !property.type.nullable);
}

// ---------------------------------------------------------------- generator

function generate(context: GenerateContext<SpringSettings>): void {
  const { model } = context;
  const layout = layoutOf(context);
  const groups = apiGroups(model);
  const modelOptions: ModelOptions = { ...layout.types, validation: layout.settings.validation, strictNulls: true, sealed: layout.java >= 17 };

  writeModels(context, modelOptions);
  for (const group of groups) {
    const api = apiInterface(group, layout);
    context.write(api.file.path, api.content);
    for (const view of group.operations) {
      if (view.resultForm) {
        const response = resultClass(view, layout.api, layout.types);
        context.write(response.file.path, response.content);
      }
      if (!view.paramsName) continue;
      const params = paramsClass(view, model, layout.api, layout.types, layout.settings.validation);
      context.write(params.file.path, params.content);
    }
    const web = controller(group, model, layout);
    context.write(web.file.path, web.content);
  }

  const enums = parameterEnums(groups, model);
  const files = [validationException(layout), autoConfiguration(groups, enums.length > 0, layout), operationsEnum(groups, layout)];
  if (enums.length > 0) files.push(converters(enums, model, layout));
  for (const { file, content } of files) context.write(file.path, content);

  const info = apiInfoFile(context, layout.base, mavenVersion(context.version));
  context.write(info.path, info.content);
  context.write('src/main/resources/META-INF/spring/org.springframework.boot.autoconfigure.AutoConfiguration.imports', `${layout.web}.ApiAutoConfiguration\n`);
  context.write(contractResource(layout), context.contract.openapi);
  context.write('pom.xml', pom(context, layout));
  context.write('README.md', readme(context, groups, layout));
  testSources(context, groups, layout);
  const events: EventLayout = { pkg: `${layout.base}.events`, model: layout.model, mapper: `${layout.settings.jackson}.databind.ObjectMapper`, server: true };
  writeEvents(context, events);
  writeEventTests(context, {
    ...events,
    testPkg: layout.tests,
    mapperSetup: (java) => ({
      annotations: [`@${java.use('org.springframework.boot.test.context.SpringBootTest')}`],
      field: `    @${java.use('org.springframework.beans.factory.annotation.Autowired')}\n    private ${java.use(events.mapper)} mapper;`,
    }),
  });

  declareApiSymbols(context, groups, RESOURCE);
  for (const view of groups.flatMap((group) => group.operations)) declareResultSymbols(context, view, RESOURCE);
  context.symbol('requires:java', `>=${layout.java}`);
  context.symbol('requires:spring-boot', context.target.profile.framework?.versions ?? '');
  context.symbol('package', layout.base);
  context.artifact({
    ecosystem: 'maven',
    coordinates: { groupId: layout.coordinates.groupId, artifactId: layout.coordinates.artifactId },
    version: mavenVersion(context.version),
    toolchain: { java: String(layout.java), maven: '>=3.9' },
  });
}

export const springServer: Generator<SpringSettings> = {
  id: 'java-spring-server',
  kind: 'server',
  language: 'java',
  description: 'Spring MVC server library: API interfaces to implement, controllers, validated models, auto-configuration and an event publisher.',
  features: ['events'],
  profiles: [
    {
      id: 'spring-boot-2',
      description: 'Spring Boot 2.7 (javax.* APIs), Java 8 to 21.',
      language: '>=8 <22',
      framework: { name: 'spring-boot', versions: '>=2.7 <3' },
      settings: { springBoot: '2.7.18', validation: 'javax.validation', jackson: 'com.fasterxml.jackson' },
    },
    {
      id: 'spring-boot-3',
      description: 'Spring Boot 3 (jakarta.* APIs, Jackson 2), Java 17 to 25.',
      language: '>=17 <26',
      framework: { name: 'spring-boot', versions: '>=3 <4' },
      settings: { springBoot: '3.5.16', validation: 'jakarta.validation', jackson: 'com.fasterxml.jackson' },
    },
    {
      id: 'spring-boot-4',
      description: 'Spring Boot 4 (jakarta.* APIs, Jackson 3), Java 17 to 25.',
      language: '>=17 <26',
      framework: { name: 'spring-boot', versions: '>=4 <5' },
      settings: { springBoot: '4.2.0', validation: 'jakarta.validation', jackson: 'tools.jackson' },
    },
  ],
  artifactSchema: MAVEN_ARTIFACT_SCHEMA,
  optionsSchema: { type: 'object', additionalProperties: false },
  generate,
};
