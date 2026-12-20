import { writeEventTests, writeEvents } from '../common/events.js';
import {
  apiGroups,
  compactJson,
  composerVersion,
  isTriState,
  mapPath,
  objectSchema,
  sampleObject,
  sampleOf,
  upperSnakeCase,
  type ApiGroup,
  type ApiModel,
  type Content,
  type GenerateContext,
  type Generator,
  type OperationView,
  type OutcomeView,
  type Parameter,
  type SecurityScheme,
  type TypeUse,
} from '@api-first/core/sdk';
import { hydrate, paramsClass, readModel, serialize, writeModels, type ModelContext } from '../common/models.js';
import {
  COMPOSER_ARTIFACT_SCHEMA,
  GENERATED_NOTICE,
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
import { declareResultSymbols, resultClass, resultClassName, sampleOfHeader } from '../common/results.js';

interface Layout {
  artifact: ComposerArtifact;
  names: PhpNames;
  client: string;
  tests: string;
  settings: PhpSettings;
  models: ModelContext;
}

function layoutOf(context: GenerateContext<PhpSettings>): Layout {
  const artifact = context.target.artifact as ComposerArtifact;
  const names = namesOf(artifact.namespace);
  const settings = context.target.profile.settings;
  return {
    artifact,
    names,
    client: `${names.root}\\Client`,
    tests: `${names.root}\\Tests`,
    settings,
    // Tolerant reader: a null where the contract promises a value is treated as absent.
    models: { model: context.model, names, dialect: settings.dialect, strictNulls: false },
  };
}

// ---------------------------------------------------------------- runtime

function authorization(scheme: SecurityScheme): string {
  switch (scheme.type) {
    case 'http':
      if (scheme.scheme === 'basic') return "$headers['Authorization'] = 'Basic ' . base64_encode($credential);";
      return `$headers['Authorization'] = ${phpString(`${scheme.scheme.charAt(0).toUpperCase()}${scheme.scheme.slice(1)} `)} . $credential;`;
    case 'apiKey':
      if (scheme.in === 'query') return `$query[] = [${phpString(scheme.parameterName)}, $credential];`;
      if (scheme.in === 'cookie') return `$headers['Cookie'] = ${phpString(`${scheme.parameterName}=`)} . $credential;`;
      return `$headers[${phpString(scheme.parameterName)}] = $credential;`;
    default:
      return "$headers['Authorization'] = 'Bearer ' . $credential;";
  }
}

function runtimeFiles(layout: Layout, model: ApiModel, userAgent: string): Array<{ path: string; content: string }> {
  const namespace = layout.client;
  const support = layout.names.support;
  const schemes = Object.values(model.securitySchemes);
  const php = (name: string, uses: string[], body: string) => ({
    path: `src/Client/${name}.php`,
    content: `<?php\n\n${GENERATED_NOTICE}\n\ndeclare(strict_types=1);\n\nnamespace ${namespace};\n\n${uses.length > 0 ? `${[...uses].sort().map((use) => `use ${use};`).join('\n')}\n\n` : ''}${body.trim()}\n`,
  });

  return [
    php(
      'ApiException',
      [],
      String.raw`
/** Thrown when the server answers with a status other than 2xx. */
final class ApiException extends \RuntimeException
{
    private int $status;

    /** @var array<string, list<string>> */
    private array $headers;

    private string $body;

    private ?object $error;

    /**
     * @param array<string, list<string>> $headers
     */
    public function __construct(int $status, array $headers, string $body, ?object $error)
    {
        parent::__construct('HTTP ' . $status . ($body === '' ? '' : ': ' . substr($body, 0, 500)), $status);
        $this->status = $status;
        $this->headers = $headers;
        $this->body = $body;
        $this->error = $error;
    }

    public function getStatus(): int
    {
        return $this->status;
    }

    /**
     * @return array<string, list<string>>
     */
    public function getHeaders(): array
    {
        return $this->headers;
    }

    /** Raw response body. */
    public function getBody(): string
    {
        return $this->body;
    }

    /** Error model declared by the contract for this status, when the body could be read as such. */
    public function getError(): ?object
    {
        return $this->error;
    }
}`,
    ),
    php(
      'SecurityScheme',
      [],
      `/** Names of the security schemes of the contract, the keys of the credentials given to ApiClient. */
final class SecurityScheme
{
${schemes.map((scheme) => `    public const ${upperSnakeCase(scheme.name)} = ${phpString(scheme.name)};`).join('\n')}

    private function __construct()
    {
    }
}`,
    ),
    php(
      'ApiClient',
      ['Psr\\Http\\Client\\ClientInterface', 'Psr\\Http\\Message\\RequestFactoryInterface', 'Psr\\Http\\Message\\ResponseInterface', 'Psr\\Http\\Message\\StreamFactoryInterface', `${support}\\DeserializationException`, `${support}\\FileContent`, `${support}\\Models`],
      String.raw`
/**
 * Entry point of the client: holds the base URL, the credentials and the PSR-18 HTTP client shared by the API classes.
 * Any PSR-18 client and PSR-17 factories can be used (Guzzle, Symfony HttpClient, ...).
 */
final class ApiClient
{
    private string $baseUrl;

    private ClientInterface $http;

    private RequestFactoryInterface $requestFactory;

    private StreamFactoryInterface $streamFactory;

    /** @var array<string, string|callable> */
    private array $credentials;

    /** @var array<string, string> */
    private array $defaultHeaders;

    /**
     * @param string $baseUrl base URL of the API, e.g. https://api.example.com/orders/v1
     * @param array<string, string|callable> $credentials credential, or callable returning it, by security scheme name (see SecurityScheme)
     * @param array<string, string> $defaultHeaders headers sent with every request
     */
    public function __construct(string $baseUrl, ClientInterface $http, RequestFactoryInterface $requestFactory, StreamFactoryInterface $streamFactory, array $credentials = [], array $defaultHeaders = [])
    {
        $this->baseUrl = rtrim($baseUrl, '/');
        $this->http = $http;
        $this->requestFactory = $requestFactory;
        $this->streamFactory = $streamFactory;
        $this->credentials = $credentials;
        $this->defaultHeaders = $defaultHeaders + ['User-Agent' => ${phpString(userAgent)}];
    }

    /**
     * Sends a request and returns the response when it is successful (2xx).
     *
     * @param array<string, string> $pathParameters
     * @param list<array{0: string, 1: string}> $query
     * @param array<string, string> $headers
     * @param list<list<string>> $security security alternatives of the operation
     * @param array<string, class-string> $errors error model by status ("404", "default")
     * @param list<int> $successes success statuses of an operation with a typed result (304 and redirections included)
     * @throws ApiException when the server answers with an error status
     * @throws \Psr\Http\Client\ClientExceptionInterface when the request cannot be sent
     */
    public function send(string $method, string $path, array $pathParameters, array $query, array $headers, ?string $body, array $security, array $errors, array $successes = []): ResponseInterface
    {
        $headers += $this->defaultHeaders;
        // The first security alternative of the operation with all its credentials configured is used.
        foreach ($security as $alternative) {
            if (array_diff($alternative, array_keys($this->credentials)) !== []) {
                continue;
            }
            foreach ($alternative as $scheme) {
                $credential = $this->credentials[$scheme];
                self::authorize($scheme, is_callable($credential) ? (string) $credential() : $credential, $headers, $query);
            }
            break;
        }

        foreach ($pathParameters as $name => $value) {
            $path = str_replace('{' . $name . '}', rawurlencode($value), $path);
        }
        $pairs = [];
        foreach ($query as $pair) {
            $pairs[] = rawurlencode($pair[0]) . '=' . rawurlencode($pair[1]);
        }
        $request = $this->requestFactory->createRequest($method, $this->baseUrl . $path . ($pairs === [] ? '' : '?' . implode('&', $pairs)));
        foreach ($headers as $name => $value) {
            $request = $request->withHeader($name, $value);
        }
        if ($body !== null) {
            $request = $request->withBody($this->streamFactory->createStream($body));
        }

        $response = $this->http->sendRequest($request);
        $status = $response->getStatusCode();
        if (($status >= 200 && $status < 300) || in_array($status, $successes, true)) {
            return $response;
        }

        $content = (string) $response->getBody();
        $class = $errors[(string) $status] ?? $errors['default'] ?? null;
        $error = null;
        if ($class !== null && $content !== '' && stripos($response->getHeaderLine('Content-Type'), 'json') !== false) {
            try {
                $error = Models::fromJson($class, $content);
            } catch (DeserializationException $exception) {
                $error = null; // the body does not follow the contract; the raw text is still available
            }
        }

        throw new ApiException($status, $response->getHeaders(), $content, $error);
    }

    /**
     * Encodes a multipart/form-data body.
     *
     * @param list<array{0: string, 1: string|FileContent}> $parts name and value of each part
     * @return array{0: string, 1: string} content type (with boundary) and body
     */
    public static function multipart(array $parts): array
    {
        $boundary = 'apifirst-' . bin2hex(random_bytes(12));
        $body = '';
        foreach ($parts as $part) {
            [$name, $value] = $part;
            $body .= '--' . $boundary . "\r\n" . 'Content-Disposition: form-data; name="' . $name . '"';
            if ($value instanceof FileContent) {
                $body .= '; filename="' . str_replace('"', '%22', $value->getFilename() ?? $name) . '"' . "\r\n";
                $body .= 'Content-Type: ' . ($value->getContentType() ?? 'application/octet-stream') . "\r\n\r\n" . $value->getContent() . "\r\n";
            } else {
                $body .= "\r\n" . 'Content-Type: text/plain; charset=UTF-8' . "\r\n\r\n" . $value . "\r\n";
            }
        }

        return ['multipart/form-data; boundary=' . $boundary, $body . '--' . $boundary . "--\r\n"];
    }

    /**
     * Encodes an application/x-www-form-urlencoded body: a repeated name per array item.
     *
     * @param list<array{0: string, 1: string}> $fields name and value of each field
     */
    public static function urlEncoded(array $fields): string
    {
        $pairs = [];
        foreach ($fields as $field) {
            $pairs[] = rawurlencode($field[0]) . '=' . rawurlencode($field[1]);
        }

        return implode('&', $pairs);
    }

    /** File name announced by a Content-Disposition header, if any. */
    public static function filename(string $contentDisposition): ?string
    {
        return preg_match('/filename="?([^";]+)"?/i', $contentDisposition, $matches) === 1 ? $matches[1] : null;
    }

    /**
     * @param array<string, string> $headers
     * @param list<array{0: string, 1: string}> $query
     */
    private static function authorize(string $scheme, string $credential, array &$headers, array &$query): void
    {
        switch ($scheme) {
${schemes.map((scheme) => `            case ${phpString(scheme.name)}:\n                ${authorization(scheme)}\n                break;`).join('\n')}
        }
    }
}`,
    ),
  ];
}

// ---------------------------------------------------------------- API classes

function contentInfo(file: PhpFile, content: Content, layout: Layout): PhpTypeInfo {
  if (content.kind === 'binary') {
    const name = file.use(`${layout.names.support}\\FileContent`);
    return { native: name, doc: name };
  }
  if (content.kind === 'text') return { native: 'string', doc: 'string' };
  return phpType(file, content.type, layout.models.model, layout.names, layout.settings.dialect);
}

/** Expression giving the text of a parameter value as it travels in a URL or header. */
function textOf(file: PhpFile, use: TypeUse, expression: string, layout: Layout): string {
  const type = use.type;
  if (type.kind === 'string' && type.format === 'date') return `${expression}->format('Y-m-d')`;
  if (type.kind === 'string' && type.format === 'date-time') return `${file.use(`${layout.names.support}\\Json`)}::dateTime(${expression})`;
  if (type.kind === 'string') return expression;
  if (type.kind === 'boolean') return `(${expression} ? 'true' : 'false')`;
  if (isEnumRef(use, layout.models.model) && layout.settings.dialect.enums) return `(string) ${expression}->value`;
  return `(string) ${expression}`;
}

/** Error models the client can deserialize: JSON bodies declared with a named schema. */
function errorModels(view: OperationView, model: ApiModel): Array<{ status: string; schema: string; mediaType: string }> {
  return view.errors.flatMap((response) => {
    const content = response.contents.find((candidate) => candidate.kind === 'json');
    const schema = content ? objectSchema(model, content.type.type) : undefined;
    return content && schema ? [{ status: response.status, schema: schema.name, mediaType: content.mediaType }] : [];
  });
}

interface Argument {
  name: string;
  declaration: string;
  doc: string | undefined;
}

function methodArguments(file: PhpFile, view: OperationView, layout: Layout): Argument[] {
  const { model } = layout.models;
  const list: Argument[] = view.pathParams.map((parameter) => {
    const info = phpType(file, parameter.type, model, layout.names, layout.settings.dialect);
    return { name: phpVariable(parameter.name), declaration: `${info.native} $${phpVariable(parameter.name)}`, doc: undefined };
  });
  if (view.body) {
    const info = contentInfo(file, view.body, layout);
    const optional = !view.body.required && info.native !== 'mixed' && info.native !== '';
    list.push({
      name: 'body',
      declaration: `${info.native ? `${optional ? '?' : ''}${info.native} ` : ''}$body`,
      doc: info.native === 'array' || info.native === '' || info.native === 'mixed' ? `@param ${info.doc}${view.body.required ? '' : '|null'} $body` : undefined,
    });
  }
  if (view.paramsName) {
    const name = file.use(`${layout.names.api}\\${view.paramsName}`);
    list.push({ name: 'params', declaration: view.paramsRequired ? `${name} $params` : `?${name} $params = null`, doc: undefined });
  }
  return list;
}

function apiMethod(file: PhpFile, view: OperationView, layout: Layout): string[] {
  const { operation } = view;
  const { model } = layout.models;
  const json = () => file.use(`${layout.names.support}\\Json`);
  const args = methodArguments(file, view, layout);
  const resultClassType = view.resultForm ? file.use(`${layout.names.api}\\${resultClassName(view)}`) : '';
  const result = view.resultForm ? { native: resultClassType, doc: resultClassType } : view.result ? contentInfo(file, view.result, layout) : undefined;
  const body: string[] = [];

  if (view.paramsName && !view.paramsRequired) body.push(`$params = $params ?? new ${file.use(`${layout.names.api}\\${view.paramsName}`)}();`);

  body.push('$query = [];');
  for (const parameter of view.queryParams) {
    const getter = `$params->get${capitalize(phpVariable(parameter.name))}()`;
    const key = phpString(parameter.name);
    const type = parameter.type.type;
    if (type.kind === 'array') {
      const item = textOf(file, type.items, '$item', layout);
      if (parameter.explode) body.push(`foreach (${getter} ?? [] as $item) {`, `    $query[] = [${key}, ${item}];`, '}');
      else body.push(`if (${getter} !== null) {`, `    $query[] = [${key}, implode(',', array_map(static fn ($item) => ${item}, ${getter}))];`, '}');
    } else {
      body.push(`if (${getter} !== null) {`, `    $query[] = [${key}, ${textOf(file, parameter.type, getter, layout)}];`, '}');
    }
  }

  const accept = [...new Set([...(view.result ? [view.result.mediaType] : []), ...errorModels(view, model).map((error) => error.mediaType)])];
  body.push(`$headers = ${accept.length > 0 ? `['Accept' => ${phpString(accept.join(', '))}]` : '[]'};`);
  for (const parameter of view.headerParams) {
    const getter = `$params->get${capitalize(phpVariable(parameter.name))}()`;
    const type = parameter.type.type;
    const value = type.kind === 'array' ? `implode(',', array_map(static fn ($item) => ${textOf(file, type.items, '$item', layout)}, ${getter}))` : textOf(file, parameter.type, getter, layout);
    body.push(`if (${getter} !== null) {`, `    $headers[${phpString(parameter.name)}] = ${value};`, '}');
  }

  let payload = 'null';
  if (view.body) {
    payload = '$payload';
    if (view.body.kind === 'json') {
      const encoded = `${json()}::encode(${serialize(file, view.body.type, '$body', layout.models)})`;
      if (view.body.required) body.push(`$payload = ${encoded};`, `$headers['Content-Type'] = ${phpString(view.body.mediaType)};`);
      else body.push('$payload = null;', 'if ($body !== null) {', `    $payload = ${encoded};`, `    $headers['Content-Type'] = ${phpString(view.body.mediaType)};`, '}');
    } else if (view.body.kind === 'multipart' || view.body.kind === 'form') {
      body.push('$parts = [];');
      for (const property of objectSchema(model, view.body.type.type)?.properties ?? []) {
        const getter = `$body->get${capitalize(phpVariable(property.name))}()`;
        const key = phpString(property.name);
        const type = property.type.type;
        if (type.kind === 'array') {
          const item = type.items.type.kind === 'binary' ? '$item' : textOf(file, type.items, '$item', layout);
          body.push(`foreach (${getter} ?? [] as $item) {`, `    $parts[] = [${key}, ${item}];`, '}');
        } else {
          body.push(`if (${getter} !== null) {`, `    $parts[] = [${key}, ${type.kind === 'binary' ? getter : textOf(file, property.type, getter, layout)}];`, '}');
        }
      }
      if (view.body.kind === 'form') body.push(`$payload = ${file.use(`${layout.client}\\ApiClient`)}::urlEncoded($parts);`, `$headers['Content-Type'] = ${phpString(view.body.mediaType)};`);
      else body.push(`[$headers['Content-Type'], $payload] = ${file.use(`${layout.client}\\ApiClient`)}::multipart($parts);`);
    } else if (view.body.kind === 'binary') {
      body.push(`$payload = $body${view.body.required ? '' : ' === null ? null : $body'}->getContent();`, `$headers['Content-Type'] = $body${view.body.required ? '' : ' === null ? null : $body'}->getContentType() ?? ${phpString(view.body.mediaType)};`);
    } else {
      body.push('$payload = $body;', `$headers['Content-Type'] = ${phpString(view.body.mediaType)};`);
    }
  }

  const pathParameters = `[${view.pathParams.map((parameter) => `${phpString(parameter.name)} => ${textOf(file, parameter.type, `$${phpVariable(parameter.name)}`, layout)}`).join(', ')}]`;
  const security = phpLiteral(operation.security.map((requirement) => Object.keys(requirement)));
  const errors = `[${errorModels(view, model)
    .map((error) => `${phpString(error.status)} => ${file.use(`${layout.names.model}\\${phpClass(error.schema)}`)}::class`)
    .join(', ')}]`;
  const successes = view.resultForm ? `, [${view.outcomes.map((outcome) => outcome.status).join(', ')}]` : '';
  const send = `$this->client->send(${phpString(operation.method.toUpperCase())}, ${phpString(operation.path)}, ${pathParameters}, $query, $headers, ${payload}, ${security}, ${errors}${successes})`;

  if (view.resultForm) {
    body.push(`$response = ${send};`, '$status = $response->getStatusCode();', '$result = null;');
    for (const outcome of view.outcomes) {
      if (!outcome.result) continue;
      let read: string;
      if (outcome.result.kind === 'binary') read = `new ${file.use(`${layout.names.support}\\FileContent`)}((string) $response->getBody(), ${file.use(`${layout.client}\\ApiClient`)}::filename($response->getHeaderLine('Content-Disposition')), $response->getHeaderLine('Content-Type') ?: null)`;
      else if (outcome.result.kind === 'text') read = '(string) $response->getBody()';
      else {
        const target = outcome.result.type.type;
        const named = target.kind === 'ref' && model.schemas[target.name]?.kind !== 'enum';
        read = named
          ? readModel(file, layout.models, (target as { name: string }).name, 'fromJson', '(string) $response->getBody()')
          : hydrate(file, outcome.result.type, `${json()}::decode((string) $response->getBody())`, "'response'", layout.models);
      }
      body.push(`if ($status === ${outcome.status}) {`, `    $result = ${read};`, '}');
    }
    body.push('', `return ${resultClassType}::fromHttp($status, $result, $response->getHeaders());`);
  } else if (!view.result) {
    body.push(`${send};`);
  } else {
    body.push(`$response = ${send};`, '');
    if (view.result.kind === 'binary') {
      body.push(
        `return new ${file.use(`${layout.names.support}\\FileContent`)}((string) $response->getBody(), ${file.use(`${layout.client}\\ApiClient`)}::filename($response->getHeaderLine('Content-Disposition')), $response->getHeaderLine('Content-Type') ?: null);`,
      );
    } else if (view.result.kind === 'text') {
      body.push('return (string) $response->getBody();');
    } else {
      const target = view.result.type.type;
      const named = target.kind === 'ref' && model.schemas[target.name]?.kind !== 'enum';
      body.push(
        named
          ? `return ${readModel(file, layout.models, (target as { name: string }).name, 'fromJson', '(string) $response->getBody()')};`
          : `return ${hydrate(file, view.result.type, `${json()}::decode((string) $response->getBody())`, "'response'", layout.models)};`,
      );
    }
  }

  const returns = result ? (result.native ? `: ${result.native}` : '') : ': void';
  const exception = file.use(`${layout.client}\\ApiException`);
  return [
    ...docblock(
      [
        operation.summary,
        operation.description,
        `${operation.method.toUpperCase()} ${operation.path}`,
        '',
        ...args.flatMap((arg) => (arg.doc ? [arg.doc] : [])),
        ...(result && (result.native === 'array' || result.native === '' || result.native === 'mixed') ? [`@return ${result.doc}`] : []),
        `@throws ${exception} when the server answers with an error status`,
        operation.deprecated ? '@deprecated' : undefined,
      ],
      '    ',
    ),
    `    public function ${operation.id}(${args.map((arg) => arg.declaration).join(', ')})${returns}`,
    '    {',
    ...body.map((line) => (line === '' ? '' : `        ${line}`)),
    '    }',
  ];
}

function apiClass(group: ApiGroup, layout: Layout): { file: PhpFile; content: string } {
  const name = `${group.name}Api`;
  const file = new PhpFile(layout.names.api, name, directoryOf(layout.names, layout.names.api));
  const client = file.use(`${layout.client}\\ApiClient`);
  const out = [...docblock([group.description ?? `${group.tag} operations.`, `Client of the "${group.tag}" operations.`]), `final class ${name}`, '{', `    private ${client} $client;`, '', `    public function __construct(${client} $client)`, '    {', '        $this->client = $client;', '    }'];
  for (const view of group.operations) out.push('', ...apiMethod(file, view, layout));
  out.push('}');
  return { file, content: file.render(out.join('\n')) };
}

// ---------------------------------------------------------------- packaging

function composer(context: GenerateContext<PhpSettings>, layout: Layout): string {
  const manifest = {
    name: layout.artifact.name,
    description: `PSR-18 client of ${context.model.info.title} ${context.contract.version} (${context.target.profile.id}).`,
    type: 'library',
    license: context.license ?? 'proprietary',
    version: composerVersion(context.version),
    require: { php: `>=${context.target.language.version}`, 'ext-json': '*', 'psr/http-client': '^1.0', 'psr/http-factory': '^1.0', 'psr/http-message': '^1.1 || ^2.0' },
    'require-dev': { 'nyholm/psr7': '1.8.2', 'phpunit/phpunit': phpunitFor(context.target.language.version) },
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

function readme(context: GenerateContext<PhpSettings>, groups: ApiGroup[], layout: Layout): string {
  const first = groups[0]!;
  const scheme = Object.values(context.model.securitySchemes)[0];
  const credentials = scheme ? `, [SecurityScheme::${upperSnakeCase(scheme.name)} => fn (): string => $tokens->current()]` : '';
  return `# ${context.model.info.title} — cliente PHP

Librería generada por apifirst a partir del contrato \`${context.project}\` ${context.contract.version}. **No editar**: los cambios se pierden al regenerar.

- Paquete Composer: \`${layout.artifact.name}\` ${composerVersion(context.version)}
- Compatibilidad: ${context.target.profile.description} (perfil \`${context.target.profile.id}\`)
- Transporte: cualquier cliente PSR-18 con factorías PSR-17 (Guzzle, Symfony HttpClient...).

## Uso

\`\`\`php
use ${layout.client}\\ApiClient;
use ${layout.client}\\SecurityScheme;
use ${layout.names.api}\\${first.name}Api;

$client = new ApiClient('${context.model.servers[0]?.url ?? 'https://api.example.com'}', $psr18Client, $requestFactory, $streamFactory${credentials});
$api = new ${first.name}Api($client);
\`\`\`

- \`${layout.names.api}\`: una clase por tag del contrato, un método por operación.
- \`${layout.names.model}\`: modelos. Las propiedades opcionales y anulables distinguen ausente / null / valor con \`hasX()\` y \`unsetX()\`.
- \`${layout.client}\\ApiException\`: errores HTTP, con el modelo de error del contrato en \`getError()\`.
`;
}

// ---------------------------------------------------------------- tests

const FAKE_HTTP_CLIENT = String.raw`
/** PSR-18 client that records the last request and answers what the test prepared. */
final class FakeHttpClient implements ClientInterface
{
    public ?RequestInterface $request = null;

    private ResponseInterface $response;

    public function __construct()
    {
        $this->response = (new Psr17Factory())->createResponse(200);
    }

    /**
     * @param array<string, string> $headers
     */
    public function respond(int $status, ?string $contentType, string $body, array $headers = []): void
    {
        $factory = new Psr17Factory();
        $response = $factory->createResponse($status)->withBody($factory->createStream($body));
        if ($contentType !== null) {
            $response = $response->withHeader('Content-Type', $contentType);
        }
        foreach ($headers as $name => $value) {
            $response = $response->withHeader($name, $value);
        }
        $this->response = $response;
    }

    public function sendRequest(RequestInterface $request): ResponseInterface
    {
        $this->request = $request;

        return $this->response;
    }
}`;

/** PHP expression building the sample value of a parameter with the type the method expects. */
function sampleExpression(file: PhpFile, use: TypeUse, layout: Layout, hint: string): string {
  const { model } = layout.models;
  const single = (inner: TypeUse, value: unknown): string => {
    const type = inner.type;
    if (type.kind === 'string' && (type.format === 'date' || type.format === 'date-time')) return `new \\DateTimeImmutable(${phpString(String(value))})`;
    if (isEnumRef(inner, model) && layout.settings.dialect.enums) return `${file.use(`${layout.names.model}\\${phpClass((type as { name: string }).name)}`)}::from(${phpLiteral(value)})`;
    if (type.kind === 'number') return Number.isInteger(value) ? `${String(value)}.0` : String(value);
    return phpLiteral(value);
  };
  const sample = sampleOf(model, use, 'full', hint);
  if (use.type.kind === 'array') {
    const items = use.type.items;
    return `[${(sample as unknown[]).map((value) => single(items, value)).join(', ')}]`;
  }
  return single(use, sample);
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
  const api = file.use(`${layout.names.api}\\${group.name}Api`);
  const schemes = Object.values(model.securitySchemes);
  const credential = (scheme: string) => `test-${scheme}`;
  const out = [
    ...docblock([`Checks that ${group.name}Api builds the requests and reads the responses the contract describes, with a fake PSR-18 client.`]),
    `final class ${name} extends ${file.use('PHPUnit\\Framework\\TestCase')}`,
    '{',
    '    private FakeHttpClient $http;',
    '',
    `    private ${api} $api;`,
    '',
    '    protected function setUp(): void',
    '    {',
    `        $factory = new ${file.use('Nyholm\\Psr7\\Factory\\Psr17Factory')}();`,
    '        $this->http = new FakeHttpClient();',
    `        $client = new ${file.use(`${layout.client}\\ApiClient`)}('http://localhost/base/', $this->http, $factory, $factory, ${phpLiteral(Object.fromEntries(schemes.map((scheme) => [scheme.name, credential(scheme.name)])))});`,
    `        $this->api = new ${api}($client);`,
    '    }',
  ];

  const callArguments = (view: OperationView, body?: string): string[] => {
    const list = view.pathParams.map((parameter) => sampleExpression(file, parameter.type, layout, parameter.name));
    if (view.body) {
      if (body !== undefined) {
        list.push(body);
      } else if (view.body.kind === 'json') {
        const sample = phpString(compactJson(sampleOf(model, view.body.type, 'full')));
        const target = view.body.type.type;
        const named = target.kind === 'ref' && model.schemas[target.name]?.kind !== 'enum';
        list.push(named ? readModel(file, layout.models, (target as { name: string }).name, 'fromJson', sample) : hydrate(file, view.body.type, `${json()}::decode(${sample})`, "'body'", layout.models));
      } else if (view.body.kind === 'multipart' || view.body.kind === 'form') {
        const form = objectSchema(model, view.body.type.type)!;
        const setters = form.properties.map((property) => {
          const value = property.type.type.kind === 'binary' ? `new ${file.use(`${layout.names.support}\\FileContent`)}('sample-content', 'sample.txt', 'text/plain')` : sampleExpression(file, property.type, layout, property.name);
          return `->set${capitalize(phpVariable(property.name))}(${value})`;
        });
        list.push(`(new ${file.use(`${layout.names.model}\\${phpClass(form.name)}`)}())${setters.join('')}`);
      } else if (view.body.kind === 'binary') {
        list.push(`new ${file.use(`${layout.names.support}\\FileContent`)}('sample-content', 'sample.txt', 'text/plain')`);
      } else {
        list.push("'sample'");
      }
    }
    if (view.paramsName) {
      const setters = view.optionParams.map((parameter) => `->set${capitalize(phpVariable(parameter.name))}(${sampleExpression(file, parameter.type, layout, parameter.name)})`);
      list.push(`(new ${file.use(`${layout.names.api}\\${view.paramsName}`)}())${setters.join('')}`);
    }
    return list;
  };

  const respondOutcome = (outcome: OutcomeView): string => {
    const headers = outcome.headers.length > 0 ? `, [${outcome.headers.map((header) => `${phpString(header.name)} => ${phpLiteral(sampleOfHeader(model, header))}`).join(', ')}]` : '';
    if (outcome.result?.kind === 'json') return `$this->http->respond(${outcome.status}, ${phpString(outcome.result.mediaType)}, ${phpString(compactJson(sampleOf(model, outcome.result.type, 'full')))}${headers});`;
    if (outcome.result) return `$this->http->respond(${outcome.status}, ${phpString(outcome.result.mediaType)}, ${outcome.result.kind === 'text' ? "'sample'" : "'sample-content'"}${headers});`;
    return `$this->http->respond(${outcome.status}, null, ''${headers});`;
  };
  const outcomeAssertions = (outcome: OutcomeView): string[] => {
    const lines = [`        self::assertSame(${outcome.status}, $result->getStatus());`];
    if (outcome.result?.kind === 'json') lines.push(`        JsonAssert::same(${phpString(compactJson(sampleOf(model, outcome.result.type, 'full')))}, ${json()}::encode(${serialize(file, outcome.result.type, '$result->getBody()', layout.models)}));`);
    else if (!outcome.result) lines.push('        self::assertNull($result->getBody());');
    for (const header of outcome.headers) lines.push(`        self::assertSame(${phpLiteral(sampleOfHeader(model, header))}, $result->getHeaders()[${phpString(header.name)}] ?? null);`);
    return lines;
  };
  const respond = (view: OperationView): string => {
    if (view.resultForm) return respondOutcome(view.outcomes[0]!);
    if (view.result?.kind === 'json') return `$this->http->respond(${view.successStatus}, ${phpString(view.result.mediaType)}, ${phpString(compactJson(sampleOf(model, view.result.type, 'full')))});`;
    if (view.result?.kind === 'binary') return `$this->http->respond(${view.successStatus}, ${phpString(view.result.mediaType)}, 'sample-content', ['Content-Disposition' => 'attachment; filename="sample.bin"']);`;
    if (view.result?.kind === 'text') return `$this->http->respond(${view.successStatus}, ${phpString(view.result.mediaType)}, 'sample');`;
    return `$this->http->respond(${view.successStatus}, null, '');`;
  };

  for (const view of group.operations) {
    const { operation } = view;
    const call = `$this->api->${operation.id}(${callArguments(view).join(', ')})`;
    const path = `/base${mapPath(operation.path, (parameter) => samples(model, view.pathParams.find((candidate) => candidate.name === parameter)!)[0] ?? '')}`;
    const query = view.queryParams
      .flatMap((parameter) => {
        const values = samples(model, parameter);
        return parameter.explode ? values.map((value) => `${parameter.name}=${value}`) : [`${parameter.name}=${values.join(',')}`];
      })
      .join('&');
    out.push(
      '',
      `    public function test${capitalize(operation.id)}(): void`,
      '    {',
      `        ${respond(view)}`,
      `        ${view.result || view.resultForm ? '$result = ' : ''}${call};`,
      '',
      '        $request = $this->http->request;',
      `        self::assertSame(${phpString(operation.method.toUpperCase())}, $request->getMethod());`,
      `        self::assertSame(${phpString(path)}, $request->getUri()->getPath());`,
      `        self::assertSame(${phpString(query)}, rawurldecode($request->getUri()->getQuery()));`,
    );
    for (const parameter of view.headerParams) out.push(`        self::assertSame(${phpString(samples(model, parameter).join(','))}, $request->getHeaderLine(${phpString(parameter.name)}));`);
    for (const schemeName of Object.keys(operation.security[0] ?? {})) {
      const scheme = model.securitySchemes[schemeName];
      if (scheme?.type === 'http' && scheme.scheme === 'bearer') out.push(`        self::assertSame(${phpString(`Bearer ${credential(schemeName)}`)}, $request->getHeaderLine('Authorization'));`);
      else if (scheme?.type === 'apiKey' && scheme.in === 'header') out.push(`        self::assertSame(${phpString(credential(schemeName))}, $request->getHeaderLine(${phpString(scheme.parameterName)}));`);
    }
    if (operation.security.length === 0) out.push("        self::assertSame('', $request->getHeaderLine('Authorization'));");

    if (view.body?.kind === 'json') {
      out.push(
        `        self::assertSame(${phpString(view.body.mediaType)}, $request->getHeaderLine('Content-Type'));`,
        `        JsonAssert::same(${phpString(compactJson(sampleOf(model, view.body.type, 'full')))}, (string) $request->getBody());`,
      );
    } else if (view.body?.kind === 'form') {
      out.push(`        self::assertSame(${phpString(view.body.mediaType)}, $request->getHeaderLine('Content-Type'));`, "        parse_str((string) $request->getBody(), $sent);");
      for (const property of objectSchema(model, view.body.type.type)!.properties) {
        if (property.type.type.kind !== 'array') out.push(`        self::assertSame(${phpString(String(sampleOf(model, property.type, 'full', property.name)))}, $sent[${phpString(property.name)}] ?? null);`);
      }
    } else if (view.body?.kind === 'multipart') {
      out.push("        self::assertStringStartsWith('multipart/form-data; boundary=', $request->getHeaderLine('Content-Type'));", '        $sent = (string) $request->getBody();');
      for (const property of objectSchema(model, view.body.type.type)!.properties) {
        if (property.type.type.kind === 'binary') out.push(`        self::assertStringContainsString('name="${property.name}"; filename="sample.txt"', $sent);`, "        self::assertStringContainsString('sample-content', $sent);");
        else out.push(`        self::assertStringContainsString('name="${property.name}"', $sent);`, `        self::assertStringContainsString(${phpString(String(sampleOf(model, property.type, 'full', property.name)))}, $sent);`);
      }
    } else if (view.body) {
      out.push(`        self::assertSame(${view.body.kind === 'text' ? "'sample'" : "'sample-content'"}, (string) $request->getBody());`);
    } else {
      out.push("        self::assertSame('', (string) $request->getBody());");
    }

    if (view.resultForm) {
      out.push(...outcomeAssertions(view.outcomes[0]!));
    } else if (view.result?.kind === 'json') {
      out.push(`        JsonAssert::same(${phpString(compactJson(sampleOf(model, view.result.type, 'full')))}, ${json()}::encode(${serialize(file, view.result.type, '$result', layout.models)}));`);
    } else if (view.result?.kind === 'binary') {
      out.push("        self::assertSame('sample-content', $result->getContent());", "        self::assertSame('sample.bin', $result->getFilename());");
    } else if (view.result?.kind === 'text') {
      out.push("        self::assertSame('sample', $result);");
    }
    out.push('    }');

    // Every other declared success response is a result too: a 304 or a redirection is not followed.
    if (view.resultForm) {
      for (const outcome of view.outcomes.slice(1)) {
        out.push('', `    public function test${capitalize(operation.id)}Returns${outcome.status}(): void`, '    {', `        ${respondOutcome(outcome)}`, `        $result = ${call};`, ...outcomeAssertions(outcome), '    }');
      }
    }
  }

  // --- absent, null and value are three different things on the wire
  for (const view of group.operations) {
    const schema = view.body?.kind === 'json' ? objectSchema(model, view.body.type.type) : undefined;
    const triState = schema?.properties.find(isTriState);
    if (!schema || !triState || schema.properties.some((property) => property.required)) continue;
    const type = file.use(`${layout.names.model}\\${phpClass(schema.name)}`);
    out.push(
      '',
      '    /** Only what was set is sent: an explicit null is written, an untouched property is not. */',
      `    public function test${capitalize(view.operation.id)}SendsExplicitNullApartFromAbsent(): void`,
      '    {',
      `        ${respond(view)}`,
      `        $this->api->${view.operation.id}(${callArguments(view, `(new ${type}())->set${capitalize(phpVariable(triState.name))}(null)`).join(', ')});`,
      `        JsonAssert::same(${phpString(compactJson({ [triState.name]: null }))}, (string) $this->http->request->getBody());`,
      '',
      `        $this->api->${view.operation.id}(${callArguments(view, `new ${type}()`).join(', ')});`,
      "        JsonAssert::same('{}', (string) $this->http->request->getBody());",
      '    }',
    );
  }

  // --- error responses become ApiException carrying the error model of the contract
  const failing = group.operations.find((view) => errorModels(view, model).length > 0);
  if (failing) {
    const error = errorModels(failing, model)[0]!;
    const status = /^\d+$/.test(error.status) ? Number(error.status) : 500;
    const errorJson = phpString(compactJson(sampleObject(model, error.schema, 'full')));
    const exception = file.use(`${layout.client}\\ApiException`);
    out.push(
      '',
      '    public function testErrorResponsesCarryTheErrorModel(): void',
      '    {',
      `        $this->http->respond(${status}, ${phpString(error.mediaType)}, ${errorJson});`,
      '        try {',
      `            $this->api->${failing.operation.id}(${callArguments(failing).join(', ')});`,
      "            self::fail('An ApiException was expected.');",
      `        } catch (${exception} $exception) {`,
      `            self::assertSame(${status}, $exception->getStatus());`,
      `            self::assertInstanceOf(${file.use(`${layout.names.model}\\${phpClass(error.schema)}`)}::class, $exception->getError());`,
      `            JsonAssert::same(${errorJson}, ${json()}::encode($exception->getError()));`,
      `            JsonAssert::same(${errorJson}, $exception->getBody());`,
      '        }',
      '    }',
    );
  }
  out.push('}');
  return { file, content: file.render(out.join('\n')) };
}

// ---------------------------------------------------------------- generator

function generate(context: GenerateContext<PhpSettings>): void {
  const { model } = context;
  const layout = layoutOf(context);
  const groups = apiGroups(model);
  const version = composerVersion(context.version);
  const write = (file: { path: string; content: string }) => context.write(file.path, file.content);
  const emit = ({ file, content }: { file: PhpFile; content: string }) => context.write(file.path, content);

  writeModels(context, layout.models);
  supportFiles(layout.names, layout.settings.dialect).forEach(write);
  runtimeFiles(layout, model, `${layout.artifact.name}/${version}`).forEach(write);
  for (const group of groups) {
    emit(apiClass(group, layout));
    for (const view of group.operations) if (view.paramsName) emit(paramsClass(view, layout.models));
    for (const view of group.operations) if (view.resultForm) emit(resultClass(view, layout.names.api, directoryOf(layout.names, layout.names.api), (file, content) => contentInfo(file, content, layout)));
  }
  writeEvents(context, layout.names, false);
  write(apiInfoFile(context, layout.names, version));
  context.write('composer.json', composer(context, layout));
  context.write('phpunit.xml.dist', PHPUNIT_CONFIG);
  context.write('README.md', readme(context, groups, layout));

  write(jsonAssertFile(layout.tests));
  const fake = new PhpFile(layout.tests, 'FakeHttpClient', 'tests');
  for (const name of ['Nyholm\\Psr7\\Factory\\Psr17Factory', 'Psr\\Http\\Client\\ClientInterface', 'Psr\\Http\\Message\\RequestInterface', 'Psr\\Http\\Message\\ResponseInterface']) fake.use(name);
  context.write(fake.path, fake.render(FAKE_HTTP_CLIENT.trim()));
  emit(modelTest(model, layout.names, layout.tests));
  writeEventTests(context, layout.names, layout.tests, false);
  for (const group of groups) emit(contractTest(group, layout));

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
  for (const scheme of Object.values(model.securitySchemes)) context.symbol(`client:SecurityScheme.${scheme.name}`, upperSnakeCase(scheme.name));
  context.symbol('requires:php', `>=${context.target.language.version}`);
  context.symbol('namespace', layout.names.root);
  context.artifact({
    ecosystem: 'composer',
    coordinates: { name: layout.artifact.name },
    version,
    toolchain: { php: context.target.language.version, composer: '>=2' },
  });
}

export const phpClient: Generator<PhpSettings> = {
  id: 'php-client',
  kind: 'client',
  language: 'php',
  description: 'PHP HTTP client library over PSR-18: one class per tag, typed models and errors, and an event dispatcher.',
  features: ['events'],
  profiles: [
    { id: 'php74-psr18', description: 'PHP 7.4 to 8.0', language: '>=7.4 <8.1', settings: PHP74 },
    { id: 'php81-psr18', description: 'PHP 8.1+ (native enums)', language: '>=8.1 <8.6', settings: PHP81 },
  ],
  artifactSchema: COMPOSER_ARTIFACT_SCHEMA,
  optionsSchema: { type: 'object', additionalProperties: false },
  generate,
};
