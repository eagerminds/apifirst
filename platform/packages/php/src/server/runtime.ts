import { GENERATED_NOTICE, type PhpNames } from '../common/php.js';

/**
 * Framework-neutral HTTP runtime of the generated server library plus the thin bridges to PHP
 * superglobals, PSR-7 (Slim) and Symfony HttpFoundation. Emitted verbatim; valid PHP 7.4.
 */
const php = (directory: string, namespace: string, body: string, uses: string[] = []) => {
  const name = /^(?:final class|abstract class|interface|class) (\w+)/m.exec(body)![1]!;
  const imports = uses.length > 0 ? `${[...uses].sort().map((use) => `use ${use};`).join('\n')}\n\n` : '';
  return { path: `${directory}/${name}.php`, content: `<?php\n\n${GENERATED_NOTICE}\n\ndeclare(strict_types=1);\n\nnamespace ${namespace};\n\n${imports}${body.trim()}\n` };
};

export function httpRuntime(names: PhpNames): Array<{ path: string; content: string }> {
  const namespace = `${names.root}\\Http`;
  const support = names.support;
  return [
    php(
      'src/Http',
      namespace,
      String.raw`
/** An HTTP request as the generated controllers need it, independent of any framework. */
final class ApiRequest
{
    private string $method;

    private string $path;

    private string $queryString;

    /** @var array<string, string> */
    private array $headers;

    private ?string $body;

    /** @var array<string, mixed> */
    private array $fields;

    /** @var array<string, FileContent|list<FileContent>> */
    private array $files;

    /** @var array<string, string> */
    private array $pathParameters = [];

    /**
     * @param array<string, string> $headers header values by name
     * @param array<string, mixed> $fields text fields of a form body
     * @param array<string, FileContent|list<FileContent>> $files uploaded files of a multipart body
     */
    public function __construct(string $method, string $path, string $queryString = '', array $headers = [], ?string $body = null, array $fields = [], array $files = [])
    {
        $this->method = strtoupper($method);
        $this->path = $path;
        $this->queryString = $queryString;
        $this->headers = array_change_key_case($headers, CASE_LOWER);
        $this->body = $body;
        $this->fields = $fields;
        $this->files = $files;
    }

    /**
     * @param array<string, string> $pathParameters
     */
    public function withPathParameters(array $pathParameters): self
    {
        $copy = clone $this;
        $copy->pathParameters = $pathParameters;

        return $copy;
    }

    public function getMethod(): string
    {
        return $this->method;
    }

    public function getPath(): string
    {
        return $this->path;
    }

    public function pathParameter(string $name): string
    {
        return $this->pathParameters[$name] ?? '';
    }

    /**
     * Query parameters with every value of repeated names, which PHP's own parsing would drop.
     *
     * @return array<string, list<string>>
     */
    public function query(): array
    {
        $query = [];
        foreach (explode('&', $this->queryString) as $pair) {
            if ($pair === '') {
                continue;
            }
            $parts = explode('=', $pair, 2);
            $query[urldecode($parts[0])][] = urldecode($parts[1] ?? '');
        }

        return $query;
    }

    public function header(string $name): ?string
    {
        return $this->headers[strtolower($name)] ?? null;
    }

    public function getBody(): ?string
    {
        return $this->body;
    }

    /**
     * @return mixed
     */
    public function field(string $name)
    {
        return $this->fields[$name] ?? null;
    }

    /**
     * @return FileContent|list<FileContent>|null
     */
    public function file(string $name)
    {
        return $this->files[$name] ?? null;
    }
}`,
      [`${support}\\FileContent`],
    ),
    php(
      'src/Http',
      namespace,
      String.raw`
/** An HTTP response produced by the generated controllers, independent of any framework. */
final class ApiResponse
{
    private int $status;

    /** @var array<string, string|list<string>> */
    private array $headers;

    private string $body;

    /**
     * @param array<string, string|list<string>> $headers a list writes one line per value (Set-Cookie)
     */
    public function __construct(int $status, array $headers = [], string $body = '')
    {
        $this->status = $status;
        $this->headers = $headers;
        $this->body = $body;
    }

    /**
     * @param mixed $value
     */
    public static function json(int $status, $value, string $contentType = 'application/json'): self
    {
        return new self($status, ['Content-Type' => $contentType], Json::encode($value));
    }

    public static function text(int $status, string $text, string $contentType): self
    {
        return new self($status, ['Content-Type' => $contentType], $text);
    }

    public static function file(int $status, FileContent $file, string $contentType): self
    {
        $headers = ['Content-Type' => $file->getContentType() ?? $contentType];
        if ($file->getFilename() !== null) {
            $headers['Content-Disposition'] = 'attachment; filename="' . str_replace('"', '', $file->getFilename()) . '"';
        }

        return new self($status, $headers, $file->getContent());
    }

    public static function noContent(int $status): self
    {
        return new self($status);
    }

    /**
     * Problem details (RFC 9457), the default rendering of errors raised before the business logic runs.
     *
     * @param list<Violation> $errors
     */
    public static function problem(int $status, string $title, ?string $detail = null, array $errors = []): self
    {
        $problem = ['type' => 'about:blank', 'title' => $title, 'status' => $status];
        if ($detail !== null) {
            $problem['detail'] = $detail;
        }
        if ($errors !== []) {
            $problem['errors'] = $errors;
        }

        return self::json($status, $problem, 'application/problem+json');
    }

    /**
     * A copy with more headers. The headers already set (the media type of the contract) prevail.
     *
     * @param array<string, string|list<string>> $headers
     */
    public function withHeaders(array $headers): self
    {
        return new self($this->status, array_merge($headers, $this->headers), $this->body);
    }

    public function getStatus(): int
    {
        return $this->status;
    }

    /**
     * @return array<string, string|list<string>>
     */
    public function getHeaders(): array
    {
        return $this->headers;
    }

    public function getBody(): string
    {
        return $this->body;
    }
}`,
      [`${support}\\FileContent`, `${support}\\Json`, `${support}\\Violation`],
    ),
    php(
      'src/Http',
      namespace,
      String.raw`
/** Converts the text of path, query and header parameters to the types of the contract. */
final class Param
{
    private function __construct()
    {
    }

    public static function int(string $value, string $name): int
    {
        if (preg_match('/^-?\d+$/', $value) !== 1) {
            throw new DeserializationException($name, 'must be an integer');
        }

        return (int) $value;
    }

    public static function float(string $value, string $name): float
    {
        if (!is_numeric($value)) {
            throw new DeserializationException($name, 'must be a number');
        }

        return (float) $value;
    }

    public static function bool(string $value, string $name): bool
    {
        if ($value !== 'true' && $value !== 'false') {
            throw new DeserializationException($name, 'must be true or false');
        }

        return $value === 'true';
    }

    /**
     * Values of an array parameter: repeated (explode) or comma separated.
     *
     * @param list<string> $values
     * @return list<string>
     */
    public static function items(array $values, bool $explode): array
    {
        if ($explode) {
            return $values;
        }

        return $values === [] || $values[0] === '' ? [] : explode(',', $values[0]);
    }
}`,
      [`${support}\\DeserializationException`],
    ),
    php(
      'src/Http',
      namespace,
      String.raw`
/** HTTP metadata of one operation of the contract. Use it to integrate any router. */
final class Route
{
    private string $operationId;

    private string $method;

    private string $path;

    private string $pattern;

    private string $api;

    private string $controller;

    private string $tag;

    /** @var list<array<string, list<string>>> */
    private array $security;

    /**
     * @param list<array<string, list<string>>> $security
     */
    public function __construct(string $operationId, string $method, string $path, string $pattern, string $api, string $controller, string $tag, array $security)
    {
        $this->operationId = $operationId;
        $this->method = $method;
        $this->path = $path;
        $this->pattern = $pattern;
        $this->api = $api;
        $this->controller = $controller;
        $this->tag = $tag;
        $this->security = $security;
    }

    /** Operation id; also the name of the controller method that serves the route. */
    public function getOperationId(): string
    {
        return $this->operationId;
    }

    /** HTTP method in upper case. */
    public function getMethod(): string
    {
        return $this->method;
    }

    /** Path template as written in the contract, e.g. /orders/{orderId}. */
    public function getPath(): string
    {
        return $this->path;
    }

    /** Regular expression matching the path, with one named group per path parameter. */
    public function getPattern(): string
    {
        return $this->pattern;
    }

    /** Interface the application implements to serve the operation. */
    public function getApi(): string
    {
        return $this->api;
    }

    /** Generated controller class; its constructor takes the implementation of getApi(). */
    public function getController(): string
    {
        return $this->controller;
    }

    public function getTag(): string
    {
        return $this->tag;
    }

    /**
     * Security alternatives (any of them grants access): scheme name => required scopes. Empty when public.
     *
     * @return list<array<string, list<string>>>
     */
    public function getSecurity(): array
    {
        return $this->security;
    }

    /**
     * Path parameters when the path matches this route, null otherwise.
     *
     * @return array<string, string>|null
     */
    public function matchPath(string $path): ?array
    {
        if (preg_match($this->pattern, $path, $matches) !== 1) {
            return null;
        }
        $parameters = [];
        foreach ($matches as $name => $value) {
            if (is_string($name)) {
                $parameters[$name] = rawurldecode($value);
            }
        }

        return $parameters;
    }
}`,
    ),
    php(
      'src/Http',
      namespace,
      String.raw`
/**
 * Runs operations: creates the controller, invokes it and turns contract violations into 400 responses.
 * With handle() it is also a complete router for applications that do not have one.
 */
final class Dispatcher
{
    /** @var callable(string): ?object */
    private $resolveApi;

    /** @var (callable(\Throwable, ApiRequest): ?ApiResponse)|null */
    private $errorHandler;

    /**
     * @param callable(string): ?object $resolveApi returns the implementation of an API interface, or null
     * @param (callable(\Throwable, ApiRequest): ?ApiResponse)|null $errorHandler renders errors; return null for the default
     */
    public function __construct(callable $resolveApi, ?callable $errorHandler = null)
    {
        $this->resolveApi = $resolveApi;
        $this->errorHandler = $errorHandler;
    }

    /** Finds the route of the request and runs it; answers 404 or 405 when there is none. */
    public function handle(ApiRequest $request): ApiResponse
    {
        $allowed = [];
        foreach (Routes::all() as $route) {
            $parameters = $route->matchPath($request->getPath());
            if ($parameters === null) {
                continue;
            }
            if ($route->getMethod() === $request->getMethod()) {
                return $this->dispatch($route, $request->withPathParameters($parameters));
            }
            $allowed[] = $route->getMethod();
        }
        if ($allowed !== []) {
            $response = ApiResponse::problem(405, 'Method Not Allowed');

            return new ApiResponse(405, $response->getHeaders() + ['Allow' => implode(', ', $allowed)], $response->getBody());
        }

        return ApiResponse::problem(404, 'Not Found', 'No operation matches ' . $request->getMethod() . ' ' . $request->getPath() . '.');
    }

    /** Runs the operation of a route already matched by a router. */
    public function dispatch(Route $route, ApiRequest $request): ApiResponse
    {
        try {
            $api = ($this->resolveApi)($route->getApi());
            if ($api === null) {
                return ApiResponse::problem(501, 'Not Implemented', 'No implementation of ' . $route->getApi() . ' is available.');
            }
            $controller = $route->getController();

            return (new $controller($api))->{$route->getOperationId()}($request);
        } catch (\Throwable $error) {
            $response = $this->errorHandler !== null ? ($this->errorHandler)($error, $request) : null;
            if ($response !== null) {
                return $response;
            }
            if ($error instanceof DeserializationException) {
                return ApiResponse::problem(400, 'Bad Request', 'The request is malformed.', [$error->getViolation()]);
            }
            if ($error instanceof ValidationException) {
                return ApiResponse::problem(400, 'Bad Request', 'The request does not satisfy the contract.', $error->getViolations());
            }

            throw $error;
        }
    }
}`,
      [`${support}\\DeserializationException`, `${support}\\ValidationException`],
    ),
  ];
}

export function nativeBridge(names: PhpNames): Array<{ path: string; content: string }> {
  return [
    php(
      'src/Http',
      `${names.root}\\Http`,
      String.raw`
/** Bridge to plain PHP: builds the request from the superglobals and sends the response. */
final class NativeHttp
{
    private function __construct()
    {
    }

    /**
     * @param string $basePath prefix of the URL path under which the API is served, e.g. "/orders/v1"
     */
    public static function request(string $basePath = ''): ApiRequest
    {
        $headers = [];
        foreach ($_SERVER as $name => $value) {
            if (strpos((string) $name, 'HTTP_') === 0) {
                $headers[str_replace('_', '-', substr((string) $name, 5))] = (string) $value;
            }
        }
        if (isset($_SERVER['CONTENT_TYPE'])) {
            $headers['Content-Type'] = (string) $_SERVER['CONTENT_TYPE'];
        }

        $files = [];
        foreach ($_FILES as $name => $file) {
            if (is_array($file['tmp_name'])) {
                $files[$name] = [];
                foreach ($file['tmp_name'] as $index => $path) {
                    if ($file['error'][$index] === UPLOAD_ERR_OK) {
                        $files[$name][] = FileContent::fromPath($path, $file['name'][$index], $file['type'][$index] ?: null);
                    }
                }
            } elseif ($file['error'] === UPLOAD_ERR_OK) {
                $files[$name] = FileContent::fromPath($file['tmp_name'], $file['name'], $file['type'] ?: null);
            }
        }

        $path = (string) parse_url((string) ($_SERVER['REQUEST_URI'] ?? '/'), PHP_URL_PATH);
        if ($basePath !== '' && strpos($path, $basePath) === 0) {
            $path = substr($path, strlen($basePath));
        }
        $body = file_get_contents('php://input');

        return new ApiRequest(
            (string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'),
            $path === '' ? '/' : $path,
            (string) ($_SERVER['QUERY_STRING'] ?? ''),
            $headers,
            $body === false || $body === '' ? null : $body,
            $_POST,
            $files
        );
    }

    public static function emit(ApiResponse $response): void
    {
        http_response_code($response->getStatus());
        foreach ($response->getHeaders() as $name => $value) {
            foreach ((array) $value as $line) {
                header($name . ': ' . $line, false);
            }
        }
        echo $response->getBody();
    }
}`,
      [`${names.support}\\FileContent`],
    ),
  ];
}

export function slimBridge(names: PhpNames): Array<{ path: string; content: string }> {
  const http = `${names.root}\\Http`;
  return [
    php(
      'src/Http',
      http,
      String.raw`
/** Bridge to PSR-7, usable with Slim and any other PSR-7 / PSR-15 stack. */
final class Psr7Bridge
{
    private function __construct()
    {
    }

    /**
     * @param array<string, string> $pathParameters parameters matched by the router
     */
    public static function request(ServerRequestInterface $request, array $pathParameters = []): ApiRequest
    {
        $headers = [];
        foreach ($request->getHeaders() as $name => $values) {
            $headers[(string) $name] = implode(',', $values);
        }
        $files = [];
        foreach ($request->getUploadedFiles() as $name => $file) {
            $files[(string) $name] = is_array($file) ? array_values(array_map([self::class, 'file'], $file)) : self::file($file);
        }
        $fields = $request->getParsedBody();
        $body = (string) $request->getBody();
        $apiRequest = new ApiRequest($request->getMethod(), $request->getUri()->getPath(), $request->getUri()->getQuery(), $headers, $body === '' ? null : $body, is_array($fields) ? $fields : [], $files);

        return $apiRequest->withPathParameters($pathParameters);
    }

    public static function response(ApiResponse $apiResponse, ResponseInterface $response): ResponseInterface
    {
        $response = $response->withStatus($apiResponse->getStatus());
        foreach ($apiResponse->getHeaders() as $name => $value) {
            $response = $response->withHeader($name, $value);
        }
        $response->getBody()->write($apiResponse->getBody());

        return $response;
    }

    private static function file(UploadedFileInterface $file): FileContent
    {
        return new FileContent((string) $file->getStream(), $file->getClientFilename(), $file->getClientMediaType());
    }
}`,
      [`${names.support}\\FileContent`, 'Psr\\Http\\Message\\ResponseInterface', 'Psr\\Http\\Message\\ServerRequestInterface', 'Psr\\Http\\Message\\UploadedFileInterface'],
    ),
    php(
      'src/Slim',
      `${names.root}\\Slim`,
      String.raw`
/** Registers the operations of the contract as Slim 4 routes. */
final class SlimRoutes
{
    private function __construct()
    {
    }

    /**
     * @param RouteCollectorProxyInterface $routes the Slim application or a route group
     */
    public static function register(RouteCollectorProxyInterface $routes, Dispatcher $dispatcher): void
    {
        foreach (Routes::all() as $route) {
            $routes->map(
                [$route->getMethod()],
                $route->getPath(),
                static function (ServerRequestInterface $request, ResponseInterface $response, array $arguments) use ($route, $dispatcher): ResponseInterface {
                    return Psr7Bridge::response($dispatcher->dispatch($route, Psr7Bridge::request($request, $arguments)), $response);
                }
            )->setName($route->getOperationId());
        }
    }
}`,
      [`${http}\\Dispatcher`, `${http}\\Psr7Bridge`, `${http}\\Routes`, 'Psr\\Http\\Message\\ResponseInterface', 'Psr\\Http\\Message\\ServerRequestInterface', 'Slim\\Interfaces\\RouteCollectorProxyInterface'],
    ),
  ];
}

export function symfonyBridge(names: PhpNames, bundle: string, alias: string, apis: string[]): Array<{ path: string; content: string }> {
  const http = `${names.root}\\Http`;
  const symfony = `${names.root}\\Symfony`;
  const extension = `${bundle.replace(/Bundle$/, '')}Extension`;
  return [
    php(
      'src/Symfony',
      symfony,
      String.raw`
/** Bridge between Symfony HttpFoundation and the framework-neutral request and response. */
final class HttpFoundationBridge
{
    private function __construct()
    {
    }

    /**
     * @param array<string, mixed> $pathParameters parameters matched by the router
     */
    public static function request(Request $request, array $pathParameters = []): ApiRequest
    {
        $headers = [];
        foreach ($request->headers->all() as $name => $values) {
            $headers[(string) $name] = implode(',', (array) $values);
        }
        $files = [];
        foreach ($request->files->all() as $name => $file) {
            $files[(string) $name] = is_array($file) ? array_values(array_map([self::class, 'file'], $file)) : self::file($file);
        }
        $content = (string) $request->getContent();
        $apiRequest = new ApiRequest(
            $request->getMethod(),
            $request->getPathInfo(),
            (string) $request->server->get('QUERY_STRING', ''),
            $headers,
            $content === '' ? null : $content,
            $request->request->all(),
            $files
        );

        return $apiRequest->withPathParameters(array_map('strval', $pathParameters));
    }

    public static function response(ApiResponse $response): Response
    {
        return new Response($response->getBody(), $response->getStatus(), $response->getHeaders());
    }

    private static function file(UploadedFile $file): FileContent
    {
        return FileContent::fromPath($file->getPathname(), $file->getClientOriginalName(), $file->getClientMimeType());
    }
}`,
      [`${http}\\ApiRequest`, `${http}\\ApiResponse`, `${names.support}\\FileContent`, 'Symfony\\Component\\HttpFoundation\\File\\UploadedFile', 'Symfony\\Component\\HttpFoundation\\Request', 'Symfony\\Component\\HttpFoundation\\Response'],
    ),
    php(
      'src/Symfony',
      symfony,
      String.raw`
/** Symfony controller serving every operation of the contract; routes carry the operation id. */
final class ApiController
{
    public const OPERATION_ATTRIBUTE = '_api_operation';

    private ContainerInterface $apis;

    /**
     * @param ContainerInterface $apis implementations of the API interfaces, by interface name
     */
    public function __construct(ContainerInterface $apis)
    {
        $this->apis = $apis;
    }

    public function __invoke(Request $request): Response
    {
        $route = Routes::find((string) $request->attributes->get(self::OPERATION_ATTRIBUTE));
        if ($route === null) {
            throw new \LogicException('The route does not carry a known operation id.');
        }
        $dispatcher = new Dispatcher(function (string $api): ?object {
            return $this->apis->has($api) ? $this->apis->get($api) : null;
        });

        return HttpFoundationBridge::response($dispatcher->dispatch($route, HttpFoundationBridge::request($request, (array) $request->attributes->get('_route_params', []))));
    }
}`,
      [`${http}\\Dispatcher`, `${http}\\Routes`, 'Psr\\Container\\ContainerInterface', 'Symfony\\Component\\HttpFoundation\\Request', 'Symfony\\Component\\HttpFoundation\\Response'],
    ),
    php(
      'src/Symfony',
      symfony,
      String.raw`
/**
 * Provides the routes of the contract to the Symfony router. Import it as a service resource:
 *
 *     $routes->import(RouteLoader::class . '::load', 'service');
 */
final class RouteLoader
{
    public function load(): RouteCollection
    {
        $routes = new RouteCollection();
        foreach (Routes::all() as $route) {
            $routes->add(
                '${alias}_' . $route->getOperationId(),
                new Route($route->getPath(), ['_controller' => ApiController::class, ApiController::OPERATION_ATTRIBUTE => $route->getOperationId()], [], [], '', [], [$route->getMethod()])
            );
        }

        return $routes;
    }
}`,
      [`${http}\\Routes`, 'Symfony\\Component\\Routing\\Route', 'Symfony\\Component\\Routing\\RouteCollection'],
    ),
    php(
      'src/Symfony/DependencyInjection',
      `${symfony}\\DependencyInjection`,
      String.raw`
/** Registers the controller and the route loader of the generated API. */
final class ${extension} extends Extension
{
    /**
     * @param array<mixed> $configs
     */
    public function load(array $configs, ContainerBuilder $container): void
    {
        // API implementations are optional: an interface nobody implements answers 501.
        $apis = [];
        foreach ([${apis.map((api) => `\\${api}::class`).join(', ')}] as $api) {
            $apis[$api] = new Reference($api, ContainerInterface::IGNORE_ON_INVALID_REFERENCE);
        }

        $container->register(ApiController::class, ApiController::class)
            ->setPublic(true)
            ->addArgument(new ServiceLocatorArgument($apis))
            ->addTag('controller.service_arguments');
        $container->register(RouteLoader::class, RouteLoader::class)
            ->setPublic(true)
            ->addTag('routing.route_loader');
    }

    public function getAlias(): string
    {
        return '${alias}';
    }
}`,
      [
        `${symfony}\\ApiController`,
        `${symfony}\\RouteLoader`,
        'Symfony\\Component\\DependencyInjection\\Argument\\ServiceLocatorArgument',
        'Symfony\\Component\\DependencyInjection\\ContainerBuilder',
        'Symfony\\Component\\DependencyInjection\\ContainerInterface',
        'Symfony\\Component\\DependencyInjection\\Extension\\Extension',
        'Symfony\\Component\\DependencyInjection\\Reference',
      ],
    ),
    php(
      'src/Symfony',
      symfony,
      String.raw`
/** Symfony bundle of the generated API: add it to config/bundles.php and import the routes. */
final class ${bundle} extends Bundle
{
    public function getContainerExtension(): ?ExtensionInterface
    {
        return new ${extension}();
    }
}`,
      [`${symfony}\\DependencyInjection\\${extension}`, 'Symfony\\Component\\DependencyInjection\\Extension\\ExtensionInterface', 'Symfony\\Component\\HttpKernel\\Bundle\\Bundle'],
    ),
  ];
}
