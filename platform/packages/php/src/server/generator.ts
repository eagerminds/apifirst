import { writeEventTests, writeEvents } from '../common/events.js';
import {
  apiGroups,
  camelCase,
  compactJson,
  composerVersion,
  fail,
  isTriState,
  mapPath,
  objectSchema,
  pascalCase,
  sampleObject,
  sampleOf,
  snakeCase,
  statusName,
  type ApiGroup,
  type ApiModel,
  type Content,
  type GenerateContext,
  type Generator,
  type ObjectSchema,
  type OperationView,
  type OutcomeView,
  type Parameter,
  type TypeUse,
} from '@api-first/core/sdk';
import { checks, hydrate, paramsClass, readModel, serialize, writeModels, type ModelContext } from '../common/models.js';
import {
  COMPOSER_ARTIFACT_SCHEMA,
  PHP74,
  PHP81,
  PHPUNIT_CONFIG,
  PhpFile,
  apiInfoFile,
  capitalize,
  directoryOf,
  docblock,
  isEnumRef,
  namesOf,
  phpClass,
  phpLiteral,
  phpSignatureType,
  phpString,
  phpType,
  phpVariable,
  phpunitFor,
  type ComposerArtifact,
  type PhpNames,
  type PhpSettings,
  type PhpTypeInfo,
} from '../common/php.js';
import { supportFiles } from '../common/support.js';
import { jsonAssertFile, modelTest } from '../common/tests.js';
import { declareResultSymbols, headerSampleLiteral, resultClass, resultClassName, sampleOfHeader } from '../common/results.js';
import { httpRuntime, nativeBridge, slimBridge, symfonyBridge } from './runtime.js';

type Framework = 'native' | 'slim' | 'symfony';

interface ServerSettings extends PhpSettings {
  framework: Framework;
}

interface Layout {
  artifact: ComposerArtifact;
  names: PhpNames;
  http: string;
  tests: string;
  settings: ServerSettings;
  models: ModelContext;
  /** Symfony only: bundle class and configuration alias, derived from the project name. */
  bundle: string;
  alias: string;
}

function layoutOf(context: GenerateContext<ServerSettings>): Layout {
  const artifact = context.target.artifact as ComposerArtifact;
  const names = namesOf(artifact.namespace);
  const settings = context.target.profile.settings;
  return {
    artifact,
    names,
    http: `${names.root}\\Http`,
    tests: `${names.root}\\Tests`,
    settings,
    models: { model: context.model, names, dialect: settings.dialect, strictNulls: true },
    bundle: `${pascalCase(context.project)}Bundle`,
    alias: snakeCase(context.project),
  };
}

// ---------------------------------------------------------------- signatures

function contentInfo(file: PhpFile, content: Content, layout: Layout): PhpTypeInfo {
  if (content.kind === 'binary') {
    const name = file.use(`${layout.names.support}\\FileContent`);
    return { native: name, doc: name };
  }
  if (content.kind === 'text') return { native: 'string', doc: 'string' };
  return phpType(file, content.type, layout.models.model, layout.names, layout.settings.dialect);
}

interface Argument {
  name: string;
  native: string;
  doc: string;
}

function methodArguments(file: PhpFile, view: OperationView, layout: Layout): Argument[] {
  const list: Argument[] = view.pathParams.map((parameter) => {
    const info = phpType(file, parameter.type, layout.models.model, layout.names, layout.settings.dialect);
    return { name: phpVariable(parameter.name), native: info.native, doc: info.doc };
  });
  if (view.body) {
    const info = contentInfo(file, view.body, layout);
    list.push({ name: 'body', native: view.body.required || info.native === 'mixed' || info.native === '' ? info.native : `?${info.native}`, doc: view.body.required ? info.doc : `${info.doc}|null` });
  }
  if (view.paramsName) {
    const name = file.use(`${layout.names.api}\\${view.paramsName}`);
    list.push({ name: 'params', native: name, doc: name });
  }
  return list;
}

function signature(file: PhpFile, view: OperationView, layout: Layout): { declaration: string; docs: string[] } {
  const args = methodArguments(file, view, layout);
  const resultClassType = view.resultForm ? file.use(`${layout.names.api}\\${resultClassName(view)}`) : '';
  const result = view.resultForm ? { native: resultClassType, doc: resultClassType } : view.result ? contentInfo(file, view.result, layout) : undefined;
  const returns = result ? (result.native ? `: ${result.native}` : '') : ': void';
  const docs = [
    ...args.filter((arg) => arg.native === 'array' || arg.native === '' || arg.native === 'mixed').map((arg) => `@param ${arg.doc} $${arg.name}`),
    ...(result && (result.native === 'array' || result.native === '' || result.native === 'mixed') ? [`@return ${result.doc}`] : []),
  ];
  return { declaration: `public function ${view.operation.id}(${args.map((arg) => `${arg.native ? `${arg.native} ` : ''}$${arg.name}`).join(', ')})${returns}`, docs };
}

function apiInterface(group: ApiGroup, layout: Layout): { file: PhpFile; content: string } {
  const name = `${group.name}ApiInterface`;
  const file = new PhpFile(layout.names.api, name, directoryOf(layout.names, layout.names.api));
  const out = [...docblock([group.description ?? `${group.tag} operations.`, `Implement this interface with the business logic; ${group.name}Controller exposes it over HTTP as the contract defines.`]), `interface ${name}`, '{'];
  group.operations.forEach((view, index) => {
    const { operation } = view;
    const { declaration, docs } = signature(file, view, layout);
    out.push(...(index > 0 ? [''] : []), ...docblock([operation.summary, operation.description, `${operation.method.toUpperCase()} ${operation.path}`, ...(docs.length > 0 ? ['', ...docs] : []), operation.deprecated ? '@deprecated' : undefined], '    '), `    ${declaration};`);
  });
  out.push('}');
  return { file, content: file.render(out.join('\n')) };
}

// ---------------------------------------------------------------- controllers

/** Expression converting the text of a parameter (`expression`) to the PHP type of the contract. */
function convert(file: PhpFile, use: TypeUse, expression: string, name: string, layout: Layout): string {
  const param = () => file.use(`${layout.http}\\Param`);
  const read = () => file.use(`${layout.names.support}\\Read`);
  const label = phpString(name);
  const type = use.type;
  switch (type.kind) {
    case 'string':
      if (type.format === 'date') return `${read()}::date(${expression}, ${label})`;
      if (type.format === 'date-time') return `${read()}::dateTime(${expression}, ${label})`;
      return expression;
    case 'integer':
      return `${param()}::int(${expression}, ${label})`;
    case 'number':
      return `${param()}::float(${expression}, ${label})`;
    case 'boolean':
      return `${param()}::bool(${expression}, ${label})`;
    case 'ref': {
      const schema = layout.models.model.schemas[type.name];
      if (schema?.kind !== 'enum') return expression;
      const value = schema.valueType === 'integer' ? `${param()}::int(${expression}, ${label})` : expression;
      return layout.settings.dialect.enums ? `${read()}::enum(${file.use(`${layout.names.model}\\${phpClass(type.name)}`)}::class, ${value}, ${label})` : value;
    }
    default:
      return expression;
  }
}

function controllerMethod(file: PhpFile, view: OperationView, layout: Layout): string[] {
  const { operation } = view;
  const { model } = layout.models;
  const request = file.use(`${layout.http}\\ApiRequest`);
  const response = file.use(`${layout.http}\\ApiResponse`);
  const body: string[] = ['$violations = [];'];
  const call: string[] = [];

  for (const parameter of view.pathParams) {
    const variable = `$${phpVariable(parameter.name)}`;
    body.push(`${variable} = ${convert(file, parameter.type, `$request->pathParameter(${phpString(parameter.name)})`, parameter.name, layout)};`);
    body.push(...checks(file, parameter.type, variable, phpString(parameter.name), layout.models));
    call.push(variable);
  }

  if (view.body) {
    const required = view.body.required;
    if (view.body.kind === 'json') {
      const json = file.use(`${layout.names.support}\\Json`);
      const target = view.body.type.type;
      const named = target.kind === 'ref' && model.schemas[target.name]?.kind !== 'enum';
      const read = named ? readModel(file, layout.models, (target as { name: string }).name, 'fromArray', `${json}::decodeObject($content)`) : hydrate(file, view.body.type, `${json}::decode($content)`, "'body'", layout.models);
      const validate = named ? ['array_push($violations, ...$body->validate());'] : checks(file, view.body.type, '$body', "'body'", layout.models);
      body.push('$content = $request->getBody();');
      if (required) {
        body.push('if ($content === null) {', `    throw new ${file.use(`${layout.names.support}\\DeserializationException`)}('', 'a request body is required');`, '}', `$body = ${read};`, ...validate);
      } else {
        body.push('$body = null;', 'if ($content !== null) {', `    $body = ${read};`, ...validate.map((line) => `    ${line}`), '}');
      }
    } else if (view.body.kind === 'multipart' || view.body.kind === 'form') {
      const form = objectSchema(model, view.body.type.type);
      if (!form) fail(`Operation ${operation.id}: the form body must be a named object schema.`);
      body.push('$form = [];');
      for (const property of form.properties) {
        const key = phpString(property.name);
        const kind = property.type.type;
        if (kind.kind === 'binary' || (kind.kind === 'array' && kind.items.type.kind === 'binary')) {
          body.push(`if ($request->file(${key}) !== null) {`, `    $form[${key}] = $request->file(${key});`, '}');
        } else if (kind.kind === 'array') {
          body.push(`if ($request->field(${key}) !== null) {`, `    $form[${key}] = array_map(static fn ($item) => ${formValue(file, kind.items, '$item', property.name, layout)}, array_values((array) $request->field(${key})));`, '}');
        } else {
          body.push(`if ($request->field(${key}) !== null) {`, `    $form[${key}] = ${formValue(file, property.type, `$request->field(${key})`, property.name, layout)};`, '}');
        }
      }
      body.push(`$body = ${file.use(`${layout.names.model}\\${phpClass(form.name)}`)}::fromArray($form);`, 'array_push($violations, ...$body->validate());');
    } else if (view.body.kind === 'binary') {
      const fileContent = file.use(`${layout.names.support}\\FileContent`);
      body.push(required ? `$body = new ${fileContent}($request->getBody() ?? '', null, $request->header('Content-Type'));` : `$body = $request->getBody() === null ? null : new ${fileContent}($request->getBody(), null, $request->header('Content-Type'));`);
    } else {
      body.push(required ? "$body = $request->getBody() ?? '';" : '$body = $request->getBody();');
    }
    call.push('$body');
  }

  if (view.paramsName) {
    const params = file.use(`${layout.names.api}\\${view.paramsName}`);
    if (view.queryParams.length > 0) body.push('$query = $request->query();');
    body.push(`$params = new ${params}();`);
    for (const parameter of view.optionParams) {
      const key = phpString(parameter.name);
      const setter = `$params->set${capitalize(phpVariable(parameter.name))}`;
      const type = parameter.type.type;
      const fallback = parameter.type.default !== undefined ? [`} else {`, `    ${setter}(${defaultValue(file, parameter, layout)});`] : [];
      if (parameter.in === 'query') {
        const value =
          type.kind === 'array'
            ? arrayOf(file, type.items, `${file.use(`${layout.http}\\Param`)}::items($query[${key}], ${parameter.explode ? 'true' : 'false'})`, parameter.name, layout)
            : convert(file, parameter.type, `$query[${key}][0]`, parameter.name, layout);
        body.push(`if (isset($query[${key}])) {`, `    ${setter}(${value});`, ...fallback, '}');
      } else {
        const header = `$request->header(${key})`;
        const value = type.kind === 'array' ? arrayOf(file, type.items, `array_map('trim', explode(',', ${header}))`, parameter.name, layout) : convert(file, parameter.type, header, parameter.name, layout);
        body.push(`if (${header} !== null) {`, `    ${setter}(${value});`, ...fallback, '}');
      }
    }
    body.push('array_push($violations, ...$params->validate());');
    call.push('$params');
  }

  body.push('if ($violations !== []) {', `    throw new ${file.use(`${layout.names.support}\\ValidationException`)}($violations);`, '}');
  const invocation = `$this->api->${operation.id}(${call.join(', ')})`;
  if (view.resultForm) {
    body.push(
      `$result = ${invocation};`,
      '$breach = $result->contractBreach();',
      'if ($breach !== null) {',
      `    return ${response}::problem(500, 'Internal Server Error', ${phpString(`The implementation of ${operation.id} `)} . $breach . '.');`,
      '}',
      '',
    );
    for (const outcome of view.outcomes) {
      const write = !outcome.result
        ? `${response}::noContent(${outcome.status})`
        : outcome.result.kind === 'binary'
          ? `${response}::file(${outcome.status}, $result->getBody(), ${phpString(outcome.result.mediaType)})`
          : outcome.result.kind === 'text'
            ? `${response}::text(${outcome.status}, $result->getBody(), ${phpString(outcome.result.mediaType)})`
            : `${response}::json(${outcome.status}, ${serialize(file, outcome.result.type, '$result->getBody()', layout.models)}, ${phpString(outcome.result.mediaType)})`;
      body.push(`if ($result->getStatus() === ${outcome.status}) {`, `    return ${write}->withHeaders($result->getHeaders());`, '}');
    }
    body.push('', `return ${response}::noContent($result->getStatus())->withHeaders($result->getHeaders());`);
  } else if (!view.result) {
    body.push(`${invocation};`, '', `return ${response}::noContent(${view.successStatus});`);
  } else if (view.result.kind === 'binary') {
    body.push(`$result = ${invocation};`, '', `return ${response}::file(${view.successStatus}, $result, ${phpString(view.result.mediaType)});`);
  } else if (view.result.kind === 'text') {
    body.push(`$result = ${invocation};`, '', `return ${response}::text(${view.successStatus}, $result, ${phpString(view.result.mediaType)});`);
  } else {
    body.push(`$result = ${invocation};`, '', `return ${response}::json(${view.successStatus}, ${serialize(file, view.result.type, '$result', layout.models)}, ${phpString(view.result.mediaType)});`);
  }

  return [
    ...docblock([`${operation.method.toUpperCase()} ${operation.path}`], '    '),
    `    public function ${operation.id}(${request} $request): ${response}`,
    '    {',
    ...body.map((line) => (line === '' ? '' : `        ${line}`)),
    '    }',
  ];
}

/** Form fields arrive as text: numbers and booleans are converted, the model reads the rest. */
function formValue(file: PhpFile, use: TypeUse, expression: string, name: string, layout: Layout): string {
  const text = `(string) ${expression}`;
  const kind = use.type.kind;
  if (kind === 'integer' || kind === 'number' || kind === 'boolean') return convert(file, use, text, name, layout);
  if (isEnumRef(use, layout.models.model)) {
    const schema = layout.models.model.schemas[(use.type as { name: string }).name];
    return schema?.kind === 'enum' && schema.valueType === 'integer' ? `${file.use(`${layout.http}\\Param`)}::int(${text}, ${phpString(name)})` : expression;
  }
  return expression;
}

function arrayOf(file: PhpFile, items: TypeUse, list: string, name: string, layout: Layout): string {
  const item = convert(file, items, '$item', name, layout);
  return item === '$item' ? list : `array_map(static fn (string $item) => ${item}, ${list})`;
}

function defaultValue(file: PhpFile, parameter: Parameter, layout: Layout): string {
  const value = parameter.type.default;
  if (isEnumRef(parameter.type, layout.models.model) && layout.settings.dialect.enums) {
    return `${file.use(`${layout.names.model}\\${phpClass((parameter.type.type as { name: string }).name)}`)}::from(${phpLiteral(value)})`;
  }
  const type = parameter.type.type;
  if (type.kind === 'string' && (type.format === 'date' || type.format === 'date-time')) return `new \\DateTimeImmutable(${phpString(String(value))})`;
  if (type.kind === 'number') return Number.isInteger(value) ? `${String(value)}.0` : String(value);
  return phpLiteral(value);
}

function controller(group: ApiGroup, layout: Layout): { file: PhpFile; content: string } {
  const name = `${group.name}Controller`;
  const file = new PhpFile(layout.http, name, 'src/Http');
  const api = file.use(`${layout.names.api}\\${group.name}ApiInterface`);
  const out = [
    ...docblock([`HTTP adapter of ${group.name}ApiInterface: reads and validates requests as the contract defines, calls the interface and writes the response.`]),
    `final class ${name}`,
    '{',
    `    private ${api} $api;`,
    '',
    `    public function __construct(${api} $api)`,
    '    {',
    '        $this->api = $api;',
    '    }',
  ];
  for (const view of group.operations) out.push('', ...controllerMethod(file, view, layout));
  out.push('}');
  return { file, content: file.render(out.join('\n')) };
}

function routes(groups: ApiGroup[], layout: Layout): { file: PhpFile; content: string } {
  const file = new PhpFile(layout.http, 'Routes', 'src/Http');
  const entries = groups.flatMap((group) =>
    group.operations.map(({ operation }) => {
      const pattern = `~^${mapPath(operation.path.replace(/[.+*?^$()[\]|~]/g, '\\$&'), (parameter) => `(?P<${parameter}>[^/]+)`)}$~`;
      return `            new Route(${[
        phpString(operation.id),
        phpString(operation.method.toUpperCase()),
        phpString(operation.path),
        phpString(pattern),
        `${file.use(`${layout.names.api}\\${group.name}ApiInterface`)}::class`,
        `${group.name}Controller::class`,
        phpString(operation.tag),
        phpLiteral(operation.security),
      ].join(', ')}),`;
    }),
  );
  const body = `/**
 * Routes of the contract: the metadata needed to plug the generated controllers into any router.
 */
final class Routes
{
    /** @var list<Route>|null */
    private static ?array $routes = null;

    private function __construct()
    {
    }

    /**
     * @return list<Route>
     */
    public static function all(): array
    {
        return self::$routes ??= [
${entries.join('\n')}
        ];
    }

    public static function find(string $operationId): ?Route
    {
        foreach (self::all() as $route) {
            if ($route->getOperationId() === $operationId) {
                return $route;
            }
        }

        return null;
    }
}`;
  return { file, content: file.render(body) };
}

// ---------------------------------------------------------------- packaging

const FRAMEWORK_REQUIREMENTS: Record<Framework, (version: string) => { require: Record<string, string>; dev: (php: number) => Record<string, string> }> = {
  native: () => ({ require: {}, dev: () => ({}) }),
  slim: () => ({
    require: { 'psr/http-message': '^1.1 || ^2.0', 'slim/slim': '^4.15' },
    // slim/psr7 1.7+ needs PHP 8.0.
    dev: (php) => ({ 'slim/psr7': php >= 8 ? '1.8.0' : '1.6.2' }),
  }),
  symfony: (version) => {
    const constraint = `^${/^\d+\.\d+/.test(version) ? /^\d+\.\d+/.exec(version)![0] : `${version}.0`}`;
    return {
      require: {
        'psr/container': '^1.1 || ^2.0',
        'symfony/config': constraint,
        'symfony/dependency-injection': constraint,
        'symfony/http-foundation': constraint,
        'symfony/http-kernel': constraint,
        'symfony/routing': constraint,
      },
      dev: () => ({ 'symfony/filesystem': constraint, 'symfony/framework-bundle': constraint }),
    };
  },
};

function sortKeys(record: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function composer(context: GenerateContext<ServerSettings>, layout: Layout): string {
  const php = Number.parseFloat(context.target.language.version);
  const framework = FRAMEWORK_REQUIREMENTS[layout.settings.framework](context.target.framework?.version ?? '');
  const manifest = {
    name: layout.artifact.name,
    description: `Server library of ${context.model.info.title} ${context.contract.version}: API interfaces, controllers and models (${context.target.profile.id}).`,
    type: layout.settings.framework === 'symfony' ? 'symfony-bundle' : 'library',
    license: context.license ?? 'proprietary',
    version: composerVersion(context.version),
    require: sortKeys({ php: `>=${context.target.language.version}`, 'ext-json': '*', ...framework.require }),
    'require-dev': sortKeys({ 'phpunit/phpunit': phpunitFor(context.target.language.version), ...framework.dev(php) }),
    autoload: { 'psr-4': { [`${layout.names.root}\\`]: 'src/' } },
    'autoload-dev': { 'psr-4': { [`${layout.tests}\\`]: 'tests/' } },
    config: { 'sort-packages': true },
    extra: {
      apifirst: {
        contract: context.project,
        contractVersion: context.contract.version,
        contractDigest: context.contract.digest,
        generator: `${context.generator.module}@${context.generator.moduleVersion} ${context.generator.id}/${context.target.profile.id}`,
      },
    },
  };
  return `${JSON.stringify(manifest, null, 4)}\n`;
}

function readme(context: GenerateContext<ServerSettings>, groups: ApiGroup[], layout: Layout): string {
  const first = groups[0]!;
  const root = layout.names.root;
  const usage: Record<Framework, string> = {
    native: `\`\`\`php
use ${root}\\Http\\Dispatcher;
use ${root}\\Http\\NativeHttp;

// $apis: implementaciones de las interfaces, indexadas por nombre de interfaz
$dispatcher = new Dispatcher(static fn (string $api): ?object => $apis[$api] ?? null);
NativeHttp::emit($dispatcher->handle(NativeHttp::request()));
\`\`\`

Para integrar un router propio, \`Routes::all()\` devuelve los metadatos de cada operación (método, plantilla de ruta,
expresión regular, controlador, interfaz y seguridad) y \`Dispatcher::dispatch($route, $request)\` ejecuta la ya resuelta.`,
    slim: `\`\`\`php
use ${root}\\Http\\Dispatcher;
use ${root}\\Slim\\SlimRoutes;

$app = \\Slim\\Factory\\AppFactory::create();
SlimRoutes::register($app, new Dispatcher(static fn (string $api): ?object => $container->has($api) ? $container->get($api) : null));
$app->run();
\`\`\``,
    symfony: `\`\`\`php
// config/bundles.php
return [
    // ...
    ${root}\\Symfony\\${layout.bundle}::class => ['all' => true],
];

// config/routes.php
return static function (RoutingConfigurator $routes): void {
    $routes->import(\\${root}\\Symfony\\RouteLoader::class . '::load', 'service');
};
\`\`\`

Registra como servicio una clase que implemente cada interfaz (con \`autowire\`, Symfony crea el alias de la interfaz).
Las interfaces sin implementación responden 501.`,
  };
  return `# ${context.model.info.title} — librería de servidor PHP

Librería generada por apifirst a partir del contrato \`${context.project}\` ${context.contract.version}. **No editar**: los cambios se pierden al regenerar.

- Paquete Composer: \`${layout.artifact.name}\` ${composerVersion(context.version)}
- Compatibilidad: ${context.target.profile.description} (perfil \`${context.target.profile.id}\`)

## Uso

Implementa las interfaces de \`${layout.names.api}\` con la lógica de negocio:

\`\`\`php
final class ${first.name}Service implements ${first.name}ApiInterface
{
    // ...
}
\`\`\`

${usage[layout.settings.framework]}

- \`${layout.names.model}\`: DTOs con \`fromArray()\` / \`fromJson()\`, \`jsonSerialize()\` y \`validate()\`. Las propiedades opcionales y anulables distinguen ausente / null / valor con \`hasX()\`.
- \`${root}\\Http\`: controladores neutrales al framework, \`Routes\` (metadatos HTTP) y \`Dispatcher\`.
- Los errores de formato o validación de la petición responden 400 con \`application/problem+json\`; pasa un segundo argumento a \`Dispatcher\` para darles tu propio formato.
`;
}

// ---------------------------------------------------------------- tests

function harness(groups: ApiGroup[], layout: Layout): { file: PhpFile; content: string } {
  const file = new PhpFile(layout.tests, 'Harness', 'tests');
  const fileContent = file.use(`${layout.names.support}\\FileContent`);
  const stubs = groups.map((group) => `            ${file.use(`${layout.names.api}\\${group.name}ApiInterface`)}::class => new Stub${group.name}Api(),`);
  const sendDoc = `    /**
     * Sends a request through the HTTP layer of the library and returns the response.
     *
     * @param array<string, string> $headers
     * @param array<string, string> $fields
     * @param array<string, ${fileContent}> $files
     * @return array{status: int, headers: array<string, string>, body: string}
     */
    public function send(string $method, string $path, string $query = '', array $headers = [], ?string $body = null, array $fields = [], array $files = []): array`;
  const stubLookup = `    /**
     * @template T of object
     * @param class-string<T> $class
     * @return T
     */
    public function stub(string $class): object
    {
        foreach ($this->stubs as $stub) {
            if ($stub instanceof $class) {
                return $stub;
            }
        }

        throw new \\LogicException('No stub of ' . $class);
    }`;
  const dispatcher = `new ${file.use(`${layout.http}\\Dispatcher`)}(fn (string $api): ?object => $this->stubs[$api] ?? null)`;

  if (layout.settings.framework === 'native') {
    return {
      file,
      content: file.render(`/** Runs requests through the framework-neutral dispatcher, as a plain PHP front controller does. */
final class Harness
{
    /** @var array<string, object> */
    private array $stubs;

    private Dispatcher $dispatcher;

    public function __construct()
    {
        $this->stubs = [
${stubs.join('\n')}
        ];
        $this->dispatcher = ${dispatcher};
    }

${stubLookup}

${sendDoc}
    {
        $response = $this->dispatcher->handle(new ${file.use(`${layout.http}\\ApiRequest`)}($method, $path, $query, $headers, $body, $fields, $files));

        $headers = array_map(static fn ($value) => implode(',', (array) $value), $response->getHeaders());

        return ['status' => $response->getStatus(), 'headers' => array_change_key_case($headers, CASE_LOWER), 'body' => $response->getBody()];
    }
}`),
    };
  }

  if (layout.settings.framework === 'slim') {
    return {
      file,
      content: file.render(`/** Runs requests through a real Slim application with the generated routes. */
final class Harness
{
    /** @var array<string, object> */
    private array $stubs;

    private ${file.use('Slim\\App')} $app;

    public function __construct()
    {
        $this->stubs = [
${stubs.join('\n')}
        ];
        $this->app = ${file.use('Slim\\Factory\\AppFactory')}::create();
        ${file.use(`${layout.names.root}\\Slim\\SlimRoutes`)}::register($this->app, ${dispatcher});
    }

${stubLookup}

${sendDoc}
    {
        $request = (new ${file.use('Slim\\Psr7\\Factory\\ServerRequestFactory')}())->createServerRequest($method, 'http://localhost' . $path . ($query === '' ? '' : '?' . $query));
        foreach ($headers as $name => $value) {
            $request = $request->withHeader($name, $value);
        }
        if ($body !== null) {
            $request->getBody()->write($body);
            $request->getBody()->rewind();
        }
        if ($fields !== [] || $files !== []) {
            $uploaded = [];
            foreach ($files as $name => $file) {
                $stream = (new ${file.use('Slim\\Psr7\\Factory\\StreamFactory')}())->createStream($file->getContent());
                $uploaded[$name] = new ${file.use('Slim\\Psr7\\UploadedFile')}($stream, $file->getFilename(), $file->getContentType(), strlen($file->getContent()));
            }
            $request = $request->withParsedBody($fields)->withUploadedFiles($uploaded);
        }
        $response = $this->app->handle($request);
        $responseHeaders = [];
        foreach ($response->getHeaders() as $name => $values) {
            $responseHeaders[strtolower((string) $name)] = implode(',', $values);
        }

        return ['status' => $response->getStatusCode(), 'headers' => $responseHeaders, 'body' => (string) $response->getBody()];
    }
}`),
    };
  }

  const request = file.use('Symfony\\Component\\HttpFoundation\\Request');
  return {
    file,
    content: file.render(`/** Runs requests through a real Symfony kernel with the generated bundle. */
final class Harness
{
    private TestKernel $kernel;

    public function __construct()
    {
        $this->kernel = new TestKernel('test', false);
        $this->kernel->boot();
    }

    public function __destruct()
    {
        $directory = \\dirname($this->kernel->getCacheDir());
        $this->kernel->shutdown();
        (new ${file.use('Symfony\\Component\\Filesystem\\Filesystem')}())->remove($directory);
    }

    /**
     * @template T of object
     * @param class-string<T> $class
     * @return T
     */
    public function stub(string $class): object
    {
        return $this->kernel->getContainer()->get($class);
    }

${sendDoc}
    {
        $server = [];
        foreach ($headers as $name => $value) {
            $key = strtoupper(str_replace('-', '_', $name));
            $server[$key === 'CONTENT_TYPE' ? $key : 'HTTP_' . $key] = $value;
        }
        $uploaded = [];
        foreach ($files as $name => $file) {
            $temporary = (string) tempnam(sys_get_temp_dir(), 'upload');
            file_put_contents($temporary, $file->getContent());
            $uploaded[$name] = new ${file.use('Symfony\\Component\\HttpFoundation\\File\\UploadedFile')}($temporary, (string) $file->getFilename(), $file->getContentType(), null, true);
        }
        $request = ${request}::create($path, $method, $fields, [], $uploaded, $server, $body);
        // Request::create() rebuilds the query string and drops repeated names; real requests keep them.
        $request->server->set('QUERY_STRING', $query);
        $response = $this->kernel->handle($request);
        $responseHeaders = [];
        foreach ($response->headers->all() as $name => $values) {
            $responseHeaders[strtolower((string) $name)] = implode(',', (array) $values);
        }

        return ['status' => $response->getStatusCode(), 'headers' => $responseHeaders, 'body' => (string) $response->getContent()];
    }
}`),
  };
}

function symfonyTestKernel(groups: ApiGroup[], layout: Layout): { file: PhpFile; content: string } {
  const file = new PhpFile(layout.tests, 'TestKernel', 'tests');
  const services = groups.flatMap((group) => [
    `        $services->set(Stub${group.name}Api::class)->public();`,
    `        $services->alias(${file.use(`${layout.names.api}\\${group.name}ApiInterface`)}::class, Stub${group.name}Api::class);`,
  ]);
  return {
    file,
    content: file.render(`/** Minimal application: FrameworkBundle, the generated bundle and stub implementations of the API interfaces. */
final class TestKernel extends ${file.use('Symfony\\Component\\HttpKernel\\Kernel')}
{
    use ${file.use('Symfony\\Bundle\\FrameworkBundle\\Kernel\\MicroKernelTrait')};

    public function registerBundles(): iterable
    {
        return [new ${file.use('Symfony\\Bundle\\FrameworkBundle\\FrameworkBundle')}(), new ${file.use(`${layout.names.root}\\Symfony\\${layout.bundle}`)}()];
    }

    public function getProjectDir(): string
    {
        return \\dirname(__DIR__);
    }

    public function getCacheDir(): string
    {
        return sys_get_temp_dir() . '/apifirst-' . md5(__DIR__) . '-' . getmypid() . '/cache';
    }

    public function getLogDir(): string
    {
        return sys_get_temp_dir() . '/apifirst-' . md5(__DIR__) . '-' . getmypid() . '/log';
    }

    protected function configureContainer(${file.use('Symfony\\Component\\DependencyInjection\\Loader\\Configurator\\ContainerConfigurator')} $container): void
    {
        $container->extension('framework', ['secret' => 'test', 'http_method_override' => false, 'router' => ['utf8' => true]]);
        $services = $container->services();
${services.join('\n')}
    }

    protected function configureRoutes(${file.use('Symfony\\Component\\Routing\\Loader\\Configurator\\RoutingConfigurator')} $routes): void
    {
        $routes->import(${file.use(`${layout.names.root}\\Symfony\\RouteLoader`)}::class . '::load', 'service');
    }
}`),
  };
}

function stub(group: ApiGroup, layout: Layout): { file: PhpFile; content: string } {
  const name = `Stub${group.name}Api`;
  const file = new PhpFile(layout.tests, name, 'tests');
  const out = [
    '/** Test double: records what the controller passes and returns what the test prepared. */',
    `final class ${name} implements ${file.use(`${layout.names.api}\\${group.name}ApiInterface`)}`,
    '{',
    '    /** @var array<string, mixed> */',
    '    public array $received = [];',
    '',
    '    /** @var mixed */',
    '    public $result = null;',
  ];
  for (const view of group.operations) {
    const { declaration } = signature(file, view, layout);
    const args = methodArguments(file, view, layout);
    out.push('', `    ${declaration}`, '    {', `        $this->received = [${args.map((arg) => `${phpString(arg.name)} => $${arg.name}`).join(', ')}];`, ...(view.result || view.resultForm ? ['', '        return $this->result;'] : []), '    }');
  }
  out.push('}');
  return { file, content: file.render(out.join('\n')) };
}

/** Expression giving the text of a received value, to compare it with what was sent. */
function textOf(use: TypeUse, expression: string, layout: Layout, file: PhpFile): string {
  const type = use.type;
  if (type.kind === 'array') return `implode(',', array_map(static fn ($item) => ${textOf(type.items, '$item', layout, file)}, ${expression}))`;
  if (type.kind === 'string' && type.format === 'date') return `${expression}->format('Y-m-d')`;
  if (type.kind === 'string' && type.format === 'date-time') return `${file.use(`${layout.names.support}\\Json`)}::dateTime(${expression})`;
  if (type.kind === 'boolean') return `(${expression} ? 'true' : 'false')`;
  if (isEnumRef(use, layout.models.model) && layout.settings.dialect.enums) return `(string) ${expression}->value`;
  return `(string) ${expression}`;
}

function samples(model: ApiModel, parameter: Parameter): string[] {
  const sample = sampleOf(model, parameter.type, 'full', parameter.name);
  return (Array.isArray(sample) ? sample : [sample]).map((value) => String(value));
}

function contractTest(group: ApiGroup, layout: Layout): { file: PhpFile; content: string } {
  const { model } = layout.models;
  const name = `${group.name}ApiContractTest`;
  const file = new PhpFile(layout.tests, name, 'tests');
  const json = () => file.use(`${layout.names.support}\\Json`);
  const stubClass = `Stub${group.name}Api`;
  const out = [
    ...docblock([`Checks that the HTTP layer honours the contract for the "${group.tag}" operations: routes, parameters, bodies, status codes and validation.`]),
    `final class ${name} extends ${file.use('PHPUnit\\Framework\\TestCase')}`,
    '{',
    '    private static Harness $harness;',
    '',
    `    private ${stubClass} $stub;`,
    '',
    '    public static function setUpBeforeClass(): void',
    '    {',
    '        self::$harness = new Harness();',
    '    }',
    '',
    '    protected function setUp(): void',
    '    {',
    `        $this->stub = self::$harness->stub(${stubClass}::class);`,
    '        $this->stub->received = [];',
    '        $this->stub->result = null;',
    '    }',
  ];

  const send = (view: OperationView, overrides: { body?: string; query?: Record<string, string> } = {}): string => {
    const { operation } = view;
    const path = mapPath(operation.path, (parameter) => samples(model, view.pathParams.find((candidate) => candidate.name === parameter)!)[0] ?? '');
    const query = view.queryParams
      .flatMap((parameter) => {
        const values = overrides.query?.[parameter.name] !== undefined ? [overrides.query[parameter.name]!] : samples(model, parameter);
        return parameter.explode ? values.map((value) => `${parameter.name}=${encodeURIComponent(value)}`) : [`${parameter.name}=${values.map(encodeURIComponent).join(',')}`];
      })
      .join('&');
    const headers: Record<string, string> = {};
    for (const parameter of view.headerParams) headers[parameter.name] = samples(model, parameter).join(',');
    let body = 'null';
    let fields = '[]';
    let files = '[]';
    if (view.body?.kind === 'multipart' || view.body?.kind === 'form') {
      const form = objectSchema(model, view.body.type.type)!;
      const text: Record<string, unknown> = {};
      const binary: string[] = [];
      for (const property of form.properties) {
        if (property.type.type.kind === 'binary') binary.push(`${phpString(property.name)} => new ${file.use(`${layout.names.support}\\FileContent`)}('sample-content', 'sample.txt', 'text/plain')`);
        else text[property.name] = String(sampleOf(model, property.type, 'full', property.name));
      }
      fields = phpLiteral(text);
      files = `[${binary.join(', ')}]`;
    } else if (view.body) {
      headers['Content-Type'] = view.body.mediaType;
      body = overrides.body !== undefined ? phpString(overrides.body) : view.body.kind === 'json' ? phpString(compactJson(sampleOf(model, view.body.type, 'full'))) : "'sample-content'";
    }
    return `self::$harness->send(${phpString(operation.method.toUpperCase())}, ${phpString(path)}, ${phpString(query)}, ${phpLiteral(headers)}, ${body}, ${fields}, ${files})`;
  };

  /** Expression for the sample value of a response body. */
  const sampleValue = (content: Content): string => {
    if (content.kind === 'json') {
      const sample = phpString(compactJson(sampleOf(model, content.type, 'full')));
      const target = content.type.type;
      const named = target.kind === 'ref' && model.schemas[target.name]?.kind !== 'enum';
      return named
        ? readModel(file, layout.models, (target as { name: string }).name, 'fromJson', sample)
        : hydrate(file, content.type, `${json()}::decode(${sample})`, "'result'", layout.models);
    }
    if (content.kind === 'binary') return `new ${file.use(`${layout.names.support}\\FileContent`)}('sample-content', 'sample.bin')`;
    return "'sample'";
  };
  /** Expression building the typed result of a success response, with sample body and headers. */
  const outcomeValue = (view: OperationView, outcome: OutcomeView): string => {
    const responseClass = file.use(`${layout.names.api}\\${resultClassName(view)}`);
    const args = [...(outcome.result ? [sampleValue(outcome.result)] : []), ...outcome.headers.filter((header) => header.required).map((header) => headerSampleLiteral(model, header))];
    const optional = outcome.headers.filter((header) => !header.required).map((header) => `->${camelCase(header.key)}(${headerSampleLiteral(model, header)})`);
    return `${responseClass}::${statusName(outcome.status)}(${args.join(', ')})${optional.join('')}`;
  };
  /** Statements that make the stub return a valid result for the operation. */
  const prepare = (view: OperationView): string[] => {
    if (view.resultForm) return [`        $this->stub->result = ${outcomeValue(view, view.outcomes[0]!)};`];
    if (view.result) return [`        $this->stub->result = ${sampleValue(view.result)};`];
    return [];
  };
  const headerAssertions = (outcome: OutcomeView): string[] =>
    outcome.headers.flatMap((header) => {
      const values = sampleOfHeader(model, header);
      const key = phpString(header.name.toLowerCase());
      // Frameworks may rewrite the attributes of a cookie: its name and value must arrive.
      if (header.name.toLowerCase() === 'set-cookie') return values.map((value) => `        self::assertStringContainsString(${phpString(value.split(';')[0]!)}, $response['headers'][${key}] ?? '');`);
      // Symfony normalizes Cache-Control (lowercase directives, private when nothing else is said).
      if (header.name.toLowerCase() === 'cache-control') return [`        self::assertStringContainsString(${phpString(values.join(',').toLowerCase())}, strtolower($response['headers'][${key}] ?? ''));`];
      return [`        self::assertSame(${phpString(values.join(','))}, $response['headers'][${key}] ?? null);`];
    });

  for (const view of group.operations) {
    const { operation } = view;
    const resultJson = view.result?.kind === 'json' ? compactJson(sampleOf(model, view.result.type, 'full')) : undefined;
    out.push('', `    public function test${capitalize(operation.id)}(): void`, '    {', ...prepare(view));
    out.push(`        $response = ${send(view)};`, '', `        self::assertSame(${view.successStatus}, $response['status'], $response['body']);`);
    if (view.resultForm) out.push(...headerAssertions(view.outcomes[0]!));
    if (resultJson !== undefined) {
      out.push(`        self::assertSame(${phpString(view.result!.mediaType)}, $response['headers']['content-type']);`, `        JsonAssert::same(${phpString(resultJson)}, $response['body']);`);
    } else if (view.result?.kind === 'binary') {
      out.push("        self::assertSame('sample-content', $response['body']);", "        self::assertStringContainsString('sample.bin', $response['headers']['content-disposition']);");
    } else if (!view.result) {
      out.push("        self::assertSame('', $response['body']);");
    }
    for (const parameter of view.pathParams) {
      out.push(`        self::assertSame(${phpString(samples(model, parameter)[0] ?? '')}, ${textOf(parameter.type, `$this->stub->received[${phpString(phpVariable(parameter.name))}]`, layout, file)});`);
    }
    if (view.body?.kind === 'json') {
      out.push(`        JsonAssert::same(${phpString(compactJson(sampleOf(model, view.body.type, 'full')))}, ${json()}::encode(${serialize(file, view.body.type, "$this->stub->received['body']", layout.models)}));`);
    } else if (view.body?.kind === 'multipart' || view.body?.kind === 'form') {
      for (const property of objectSchema(model, view.body.type.type)!.properties) {
        const accessor = `$this->stub->received['body']->get${capitalize(phpVariable(property.name))}()`;
        if (property.type.type.kind === 'binary') out.push(`        self::assertSame('sample.txt', ${accessor}->getFilename());`, `        self::assertSame('sample-content', ${accessor}->getContent());`);
        else out.push(`        self::assertSame(${phpString(String(sampleOf(model, property.type, 'full', property.name)))}, ${textOf(property.type, accessor, layout, file)});`);
      }
    }
    for (const parameter of view.optionParams) {
      out.push(`        self::assertSame(${phpString(samples(model, parameter).join(','))}, ${textOf(parameter.type, `$this->stub->received['params']->get${capitalize(phpVariable(parameter.name))}()`, layout, file)});`);
    }
    out.push('    }');

    // --- every success response of a typed result, and a result that breaks the contract
    if (view.resultForm) {
      for (const outcome of view.outcomes.slice(1)) {
        out.push('', `    public function test${capitalize(operation.id)}Answers${outcome.status}(): void`, '    {', `        $this->stub->result = ${outcomeValue(view, outcome)};`, `        $response = ${send(view)};`, '', `        self::assertSame(${outcome.status}, $response['status'], $response['body']);`, ...headerAssertions(outcome));
        if (outcome.result?.kind === 'json') out.push(`        JsonAssert::same(${phpString(compactJson(sampleOf(model, outcome.result.type, 'full')))}, $response['body']);`);
        out.push('    }');
      }
      const withRequired = view.outcomes.find((outcome) => outcome.headers.some((header) => header.required));
      if (withRequired) {
        const responseClass = file.use(`${layout.names.api}\\${resultClassName(view)}`);
        out.push(
          '',
          `    public function test${capitalize(operation.id)}WithoutRequiredHeaderAnswers500(): void`,
          '    {',
          `        $this->stub->result = ${responseClass}::fromHttp(${withRequired.status}, ${withRequired.result ? sampleValue(withRequired.result) : 'null'}, []);`,
          `        $response = ${send(view)};`,
          '',
          "        self::assertSame(500, $response['status'], $response['body']);",
          "        self::assertSame('application/problem+json', $response['headers']['content-type']);",
          `        self::assertStringContainsString(${phpString(`required header ${withRequired.headers.find((header) => header.required)!.name}`)}, $response['body']);`,
          '    }',
        );
      }
    }

    // --- the contract's validation rules are enforced before the business logic runs
    const bodySchema = view.body?.kind === 'json' ? objectSchema(model, view.body.type.type) : undefined;
    const negative = (suffix: string, comment: string, request: string, expectedField: string) => {
      out.push(
        '',
        `    /** ${comment} */`,
        `    public function test${capitalize(operation.id)}${suffix}(): void`,
        '    {',
        `        $response = ${request};`,
        '',
        "        self::assertSame(400, $response['status'], $response['body']);",
        "        self::assertSame('application/problem+json', $response['headers']['content-type']);",
        `        self::assertStringContainsString(${phpString(expectedField)}, $response['body']);`,
        '        self::assertSame([], $this->stub->received);',
        '    }',
      );
    };
    const required = bodySchema?.properties.find((property) => property.required && !property.type.nullable && property.name !== bodySchema.discriminator?.propertyName);
    if (bodySchema && required) negative('RejectsMissingRequiredProperties', 'A body without its required properties is rejected.', send(view, { body: '{}' }), `"field":"${required.name}"`);
    const strict = bodySchema?.properties.find((property) => !property.required && !property.type.nullable && property.type.type.kind !== 'any' && property.name !== bodySchema.discriminator?.propertyName);
    if (bodySchema && strict) {
      const invalid = { ...sampleObject(model, bodySchema.name, 'full'), [strict.name]: null };
      negative('RejectsNullForNonNullableProperty', `"${strict.name}" may be omitted but not set to null.`, send(view, { body: compactJson(invalid) }), `"field":"${strict.name}"`);
    }
    const bounded = view.queryParams.find((parameter) => parameter.type.type.kind === 'integer' && parameter.type.constraints.maximum !== undefined);
    if (bounded) {
      negative('RejectsParameterOutOfRange', `"${bounded.name}" above its maximum is rejected.`, send(view, { query: { [bounded.name]: String(bounded.type.constraints.maximum! + 1) } }), `"field":"${bounded.name}"`);
    }
    const triState = bodySchema?.properties.find(isTriState);
    if (bodySchema && triState && !hasRequired(bodySchema)) {
      const explicitNull = compactJson({ [triState.name]: null });
      const accessor = capitalize(phpVariable(triState.name));
      out.push(
        '',
        '    /** An explicit null reaches the business logic as "present and null"; what was not sent stays absent. */',
        `    public function test${capitalize(operation.id)}KeepsExplicitNullApartFromAbsent(): void`,
        '    {',
        ...prepare(view),
        `        $response = ${send(view, { body: explicitNull })};`,
        '',
        `        self::assertSame(${view.successStatus}, $response['status'], $response['body']);`,
        "        $received = $this->stub->received['body'];",
        `        self::assertTrue($received->has${accessor}());`,
        `        self::assertNull($received->get${accessor}());`,
        `        JsonAssert::same(${phpString(explicitNull)}, ${json()}::encode($received));`,
        '',
        `        ${send(view, { body: '{}' })};`,
        `        self::assertFalse($this->stub->received['body']->has${accessor}());`,
        `        JsonAssert::same('{}', ${json()}::encode($this->stub->received['body']));`,
        '    }',
      );
    }
  }
  out.push('}');
  return { file, content: file.render(out.join('\n')) };
}

function hasRequired(schema: ObjectSchema): boolean {
  return schema.properties.some((property) => property.required && !property.type.nullable);
}

// ---------------------------------------------------------------- generator

function generate(context: GenerateContext<ServerSettings>): void {
  const { model } = context;
  const layout = layoutOf(context);
  const groups = apiGroups(model);
  const version = composerVersion(context.version);
  const write = (file: { path: string; content: string }) => context.write(file.path, file.content);
  const emit = ({ file, content }: { file: PhpFile; content: string }) => context.write(file.path, content);

  writeModels(context, layout.models);
  supportFiles(layout.names, layout.settings.dialect).forEach(write);
  httpRuntime(layout.names).forEach(write);
  for (const group of groups) {
    emit(apiInterface(group, layout));
    emit(controller(group, layout));
    for (const view of group.operations) if (view.paramsName) emit(paramsClass(view, layout.models));
    for (const view of group.operations) if (view.resultForm) emit(resultClass(view, layout.names.api, directoryOf(layout.names, layout.names.api), (file, content) => contentInfo(file, content, layout)));
  }
  emit(routes(groups, layout));
  if (layout.settings.framework === 'native') nativeBridge(layout.names).forEach(write);
  if (layout.settings.framework === 'slim') slimBridge(layout.names).forEach(write);
  if (layout.settings.framework === 'symfony') {
    symfonyBridge(layout.names, layout.bundle, layout.alias, groups.map((group) => `${layout.names.api}\\${group.name}ApiInterface`)).forEach(write);
  }
  writeEvents(context, layout.names, true);
  write(apiInfoFile(context, layout.names, version));
  context.write('composer.json', composer(context, layout));
  context.write('openapi.json', context.contract.openapi);
  context.write('phpunit.xml.dist', PHPUNIT_CONFIG);
  context.write('README.md', readme(context, groups, layout));

  write(jsonAssertFile(layout.tests));
  emit(harness(groups, layout));
  if (layout.settings.framework === 'symfony') emit(symfonyTestKernel(groups, layout));
  emit(modelTest(model, layout.names, layout.tests));
  writeEventTests(context, layout.names, layout.tests, true);
  for (const group of groups) {
    emit(stub(group, layout));
    emit(contractTest(group, layout));
  }

  const { dialect } = layout.settings;
  for (const group of groups) {
    for (const view of group.operations) {
      const typeOf = (content: Content) => (content.kind === 'binary' ? 'FileContent' : content.kind === 'text' ? 'string' : phpSignatureType(content.type, model, dialect));
      const args = [...view.pathParams.map((parameter) => phpSignatureType(parameter.type, model, dialect)), ...(view.body ? [typeOf(view.body)] : []), ...(view.paramsName ? [view.paramsName] : [])];
      context.symbol(`api:${group.name}.${view.operation.id}`, `${view.operation.id}(${args.join(', ')}): ${view.resultForm ? resultClassName(view) : view.result ? typeOf(view.result) : 'void'}`);
      for (const parameter of view.optionParams) context.symbol(`params:${view.paramsName}.${parameter.name}`, phpSignatureType(parameter.type, model, dialect));
      declareResultSymbols(context, view, typeOf);
    }
  }
  context.symbol('requires:php', `>=${context.target.language.version}`);
  if (context.target.profile.framework) context.symbol(`requires:${context.target.profile.framework.name}`, context.target.profile.framework.versions);
  context.symbol('namespace', layout.names.root);
  context.artifact({
    ecosystem: 'composer',
    coordinates: { name: layout.artifact.name },
    version,
    toolchain: { php: context.target.language.version, composer: '>=2' },
  });
}

const profile = (id: string, description: string, language: string, settings: PhpSettings, framework: Framework, versions?: string) => ({
  id,
  description,
  language,
  ...(versions ? { framework: { name: framework, versions } } : {}),
  settings: { ...settings, framework },
});

export const phpServer: Generator<ServerSettings> = {
  id: 'php-server',
  kind: 'server',
  language: 'php',
  description: 'PHP server library: API interfaces, framework-neutral controllers, route metadata, models and an event publisher, with adapters for plain PHP, Slim 4 and Symfony.',
  features: ['events'],
  profiles: [
    profile('php74-native', 'PHP 7.4 to 8.0 without framework', '>=7.4 <8.1', PHP74, 'native'),
    profile('php81-native', 'PHP 8.1+ without framework (native enums)', '>=8.1 <8.6', PHP81, 'native'),
    profile('php74-slim4', 'PHP 7.4 to 8.0 with Slim 4', '>=7.4 <8.1', PHP74, 'slim', '>=4 <5'),
    profile('php81-slim4', 'PHP 8.1+ with Slim 4 (native enums)', '>=8.1 <8.6', PHP81, 'slim', '>=4 <5'),
    profile('php74-symfony5', 'PHP 7.4 to 8.0 with Symfony 5.4', '>=7.4 <8.1', PHP74, 'symfony', '>=5.4 <6'),
    profile('php81-symfony6', 'PHP 8.1+ with Symfony 5.4 or 6.4 (native enums)', '>=8.1 <8.6', PHP81, 'symfony', '>=5.4 <7'),
    profile('php82-symfony7', 'PHP 8.2+ with Symfony 7 (native enums)', '>=8.2 <8.6', PHP81, 'symfony', '>=7 <8'),
    profile('php84-symfony8', 'PHP 8.4+ with Symfony 8 (native enums)', '>=8.4 <8.6', PHP81, 'symfony', '>=8 <9'),
  ],
  artifactSchema: COMPOSER_ARTIFACT_SCHEMA,
  optionsSchema: { type: 'object', additionalProperties: false },
  generate,
};
