# Librerías generadas

Todo lo que genera la plataforma es una **librería importable**: ningún `main`, ningún servidor
embebido, ningún fichero de despliegue. La aplicación consumidora aporta la lógica de negocio
(servidor) o llama a los métodos (cliente). La excepción es la documentación: el generador
[`api-portal`](#documentación) produce el portal de la API, un sitio estático que CI/CD despliega.

Cada librería incluye:

- el código (interfaces, controladores o clientes, modelos, enumeraciones, validaciones);
- metadatos HTTP de las operaciones (servidores) y de versión y compatibilidad;
- su configuración de dependencias, construcción y tests, lista para CI/CD;
- **tests generados** a partir de valores de ejemplo del contrato;
- `apifirst-manifest.json` (identidad y hash de cada fichero) y un `README.md`;
- **en las librerías de servidor, el contrato** con el que se generaron: `openapi.json`, el mismo
  documento empaquetado que `apifirst generate` deja en `build/apifirst/openapi.json`
  (autocontenido, con las extensiones `x-…` y con `info.version` igual a la versión de la librería).
  Así, quien despliega el servidor (las rutas de un API Gateway, un portal de documentación) lee el
  contrato de la versión exacta que ejecuta, no el del repositorio de contratos, que puede ser otra.
  Dónde está, en cada lenguaje:

  | Servidor | Ruta | Cómo se lee |
  |---|---|---|
  | `typescript-hono-server` | `openapi.json` en la raíz del paquete, en `exports` y `files` | `require.resolve('<paquete>/openapi.json')` o `import contract from '<paquete>/openapi.json' with { type: 'json' }` |
  | `java-spring-server` | `<package>/openapi.json` dentro del JAR, junto a `ApiInfo` (en el paquete y no en la raíz del *classpath*, donde chocarían los de dos librerías) | `ApiInfo.class.getResource("openapi.json")` |
  | `php-server` | `openapi.json` en la raíz del paquete | `vendor/<paquete>/openapi.json` |

  Las librerías de cliente no lo llevan.

## Convenciones comunes

**Forma de las operaciones.** Una clase o interfaz por tag (`OrdersApi`) y un método por
operación (`listOrders`). Argumentos: parámetros de ruta, después el cuerpo, después un objeto
`<OperationId>Params` con los parámetros de query y cabecera. Añadir un parámetro opcional al
contrato no cambia ninguna firma.

**Resultados tipados: varios códigos de éxito y cabeceras.** Una operación con un solo código de
éxito y sin cabeceras en él devuelve el cuerpo, como siempre. Si declara varios códigos de éxito
(200 o 201, 200 o 304, una redirección…) o cabeceras en ellos (`Location`, `ETag`,
`Cache-Control`, `Set-Cookie`…), devuelve un **resultado tipado**: el código, el cuerpo de ese
código y sus cabeceras, por su identificador (`Cache-Control` → `cacheControl`, `ETag` → `etag`).

| | Servidor (lo construye la implementación) | Cliente (lo recibe quien llama) |
|---|---|---|
| TypeScript · JavaScript | unión `{ status: 201; body: X; headers: { location: string } } \| { status: 200; body: X }` | la misma unión (en JavaScript, el mismo objeto; el tipo está en el `.d.ts`) |
| Java · PHP | clase `<Operación>Response` con una factoría por código (`created(body, location)`, `notModified(etag)`) y setters para las cabeceras opcionales | la misma clase: `getStatus()`, `getBody()`, un getter por cabecera |

- Las cabeceras obligatorias lo son en el tipo (TypeScript) o en la factoría (Java, PHP).
- Una cabecera con esquema `type: array` se escribe en varias líneas (`Set-Cookie`).
- Si la implementación devuelve un código no declarado u olvida una cabecera obligatoria, el
  servidor responde **500** con `Problem`: es un incumplimiento del contrato.
- Los clientes devuelven como resultado, no como error, todo código de éxito declarado, 304 y
  redirecciones incluidos. Java y PHP no siguen las redirecciones; en el navegador, véase
  [limitaciones.md](limitaciones.md).

**Opcional, anulable y PATCH.** El contrato distingue cuatro casos y las librerías también:

| En el contrato | En el cable | Java · PHP | TypeScript |
|---|---|---|---|
| obligatoria, no anulable | siempre un valor | `getX()`; validación de obligatoriedad | `x: T` |
| opcional, no anulable | ausente o valor (`null` se rechaza en servidores) | `getX()` devuelve null si falta; no se escribe | `x?: T` |
| obligatoria, anulable | valor o `null`, siempre presente | `getX()`; se escribe `null` | `x: T \| null` |
| opcional, anulable | ausente, `null` o valor | `hasX()`, `getX()`, `setX(null)`, `unsetX()` | `x?: T \| null` |

Un PATCH (`application/merge-patch+json`) con `{"notes": null}` llega a la lógica de negocio como
«presente y null»; con `{}`, como «ausente». En el otro sentido, un cliente solo envía lo que se
estableció.

**`oneOf` con discriminador.** Interfaz `sealed` (Java 17+) o interfaz normal con subtipos
Jackson; interfaz que implementan las variantes, con `Models::fromArray(Union::class, $datos)`
para construir la que elige el discriminador (PHP); unión discriminada con el discriminador como
tipo literal (TypeScript); `indirect enum` con un caso por variante (Swift). Un esquema puede ser
variante de varias uniones si lleva el mismo discriminador en todas. El discriminador es el que
declara el contrato o, si no lo declara, la propiedad obligatoria que cada variante fija a un
valor constante distinto.

**Esquemas en línea.** Un objeto, una enumeración o una unión escritos en línea se generan como
un tipo más, con su `title` o con un nombre compuesto (`CreateBookRequest`, `BookGenre`; véase
[estándares](estandares.md#esquemas-en-línea)).

**Errores.** Los clientes lanzan una excepción con el estado HTTP, el cuerpo y, si la respuesta
sigue el contrato, el modelo de error declarado para ese estado (`Problem`). Los servidores
responden 400 a las peticiones que incumplen el contrato antes de llegar a la lógica de negocio.

**Formularios.** Un cuerpo `multipart/form-data` se envía como multipart; uno
`application/x-www-form-urlencoded`, como pares `nombre=valor` codificados (un nombre repetido por
cada elemento de un array). Los nombres de los campos son siempre los del contrato, también cuando
no siguen la nomenclatura corporativa (por ejemplo, `grant_type` en un token OAuth).

**Clientes tolerantes, servidores estrictos.** Un cliente ignora las propiedades que no conoce
(un cambio MINOR del servidor no lo rompe); un servidor valida tipos, obligatoriedad y
restricciones.

**Seguridad.** Los clientes aplican las credenciales configuradas según el requisito de cada
operación (la primera alternativa para la que haya credenciales). Los servidores exponen los
requisitos como metadatos; hacerlos cumplir es responsabilidad de la aplicación.

## Eventos (`webhooks`)

Los eventos que emite la API se describen en la sección `webhooks` de OpenAPI 3.1: la clave es el
nombre del evento (`order.placed`) y su operación `post`, con `operationId` y `summary`, lleva el
payload como cuerpo JSON con un esquema con nombre.

```yaml
webhooks:
  order.cancelled:
    post:
      operationId: orderCancelled
      summary: An order was cancelled
      requestBody:
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/OrderCancelled'
```

El código generado **no depende del transporte** (EventBridge, SQS, Kafka, HTTP a los
suscriptores…): la aplicación trae los mensajes y los envía. Cada librería incluye:

| | Todas las librerías | Además, en los servidores |
|---|---|---|
| Qué | el payload de cada evento (su modelo), el catálogo de eventos, un manejador con un método por evento y un despachador que valida el payload recibido y llama al método | un publicador con un método por evento: valida el payload y lo entrega a un transporte que aporta la aplicación |
| TypeScript | `EVENTS`, `EventHandler` (métodos opcionales), `EventDispatcher` (`dispatch(evento, payload)`, `dispatchJson(evento, json)`) | `EventPublisher`, `EventTransport`, `EventMessage` |
| Java | `Events` (enumeración), `EventHandler` (métodos `default` vacíos), `EventDispatcher` (`dispatch(evento, json)`) en el paquete `…events` | `EventPublisher`, `EventTransport`, `EventMessage` |
| PHP | `Events` (constantes y `CATALOG`), `EventHandler` (clase abstracta con métodos vacíos), `EventDispatcher` (`dispatch($evento, $json)`, `dispatchDecoded($evento, $array)`) en `…\Events` | `EventPublisher`, `EventTransport`, `EventMessage` |
| Swift | `Events` (enumeración), `EventHandler` (protocolo con implementación vacía por defecto), `EventDispatcher` (`dispatch(event:payload:)` con `Data`) | — (solo hay cliente) |

- **Añadir un evento no rompe a nadie.** Los métodos del manejador tienen una implementación por
  defecto que no hace nada (o son opcionales, en TypeScript): la aplicación implementa los de los
  eventos que le interesan y una versión nueva de la librería con más eventos sigue compilando.
- **Eventos desconocidos.** Un evento que la librería no conoce (lo añadió una versión posterior
  de la API) se ignora: el despachador devuelve `false`. Con la opción de rechazarlos
  (`unknownEvents: 'reject'`, `UnknownEvents.REJECT`, `REJECT_UNKNOWN`, `.reject`) lanza
  `UnknownEventException`; quien la active asume que un evento nuevo le llegue como error.
- **Payload inválido.** Un payload que incumple el contrato (tipos, obligatorias, restricciones)
  lanza `InvalidEventException` (`InvalidEventError` en TypeScript) con la lista de infracciones,
  tanto al despachar como al publicar: no llega al manejador ni al transporte. Un evento conocido
  sin método implementado también se valida.
- **El transporte** recibe un `EventMessage` con el nombre del evento, el media type y el cuerpo
  JSON; con EventBridge, por ejemplo, el nombre va en `DetailType` y el cuerpo en `Detail`.

```typescript
// Consumidor (cualquier librería): lo que llega por SQS, EventBridge o HTTP se despacha igual.
const dispatcher = new EventDispatcher({
  orderCancelled: async (event) => refunds.start(event.orderId, event.reason),
});
await dispatcher.dispatchJson(message.detailType, message.body);

// Servidor: el publicador valida y delega el envío.
const events = new EventPublisher({ send: (message) => bus.put(message.name, message.body) });
await events.orderCancelled({ orderId, reason: 'OUT_OF_STOCK', cancelledAt: new Date().toISOString() });
```

## Java

Proyecto Maven (`pom.xml` con plugins fijados, JAR reproducible, JAR de fuentes).

### `java-spring-server` — API Server para Spring Boot

| Paquete | Contenido |
|---|---|
| `<package>.api` | `OrdersApi`: interfaz a implementar como bean; `ListOrdersParams` |
| `<package>.model` | DTO con Bean Validation y anotaciones Jackson; enumeraciones; uniones |
| `<package>.web` | `OrdersApiController` (`@RestController` que delega en la interfaz), `ApiAutoConfiguration`, `ApiConverters` (enumeraciones en parámetros), `RequestValidationException` |
| `<package>` | `ApiOperation` (enum con ruta, método, tag y seguridad de cada operación), `ApiInfo` |

- Los controladores se registran por **autoconfiguración** y solo si la aplicación aporta un bean
  de su interfaz. La aplicación necesita `spring-boot-starter-web` y
  `spring-boot-starter-validation`.
- Dependencias de la librería: `spring-webmvc`, `spring-boot-autoconfigure`,
  `jackson-annotations` y la API de validación, con versiones gestionadas por el BOM de Spring Boot.
- Subida de ficheros: `multipart/form-data` → DTO con `org.springframework.core.io.Resource`.
  Descarga: el método devuelve un `Resource`; el nombre del fichero va en `Content-Disposition`.

| Perfil | Java | Spring Boot | Diferencias |
|---|---|---|---|
| `spring-boot-2` | 8–21 | 2.7 (2.7.18) | `javax.validation` |
| `spring-boot-3` | 17–25 | 3.x (3.5.16) | `jakarta.validation`; uniones `sealed` |
| `spring-boot-4` | 17–25 | 4.x (4.2.0) | `jakarta.validation`; Jackson 3 en la aplicación; uniones `sealed` |

### `java-client` — API Client

| Paquete | Contenido |
|---|---|
| `<package>.api` | `OrdersApi`: un método por operación; sobrecarga sin `Params` cuando todos son opcionales |
| `<package>.model` | DTO (sin anotaciones de validación) |
| `<package>.client` | `ApiClient` (URL base, credenciales, timeouts), `ApiException`, `FileContent`, `Transport` |

```java
ApiClient client = ApiClient.builder().baseUrl("https://api.eagerminds.tech/orders/v1").bearerAuth(tokens::current).build();
Order order = new OrdersApi(client).updateOrder(id, new OrderPatch().notes(null));
```

| Perfil | Java | Transporte | Dependencias |
|---|---|---|---|
| `java8-apache-httpclient` | 8–10 | Apache HttpClient 5 (Java 8 no tiene `java.net.http` y `HttpURLConnection` no envía PATCH) | Jackson 2, HttpClient 5 |
| `java11-jdk-httpclient` | 11–25 | `java.net.http.HttpClient` | Jackson 2 |

`Transport` es un punto de extensión para usar otra pila HTTP o para tests.

## PHP

Paquete Composer (`composer.json` con `version`, PSR-4, PHPUnit fijado).

Dos dialectos según la versión de PHP del target:

| | PHP 7.4 – 8.0 | PHP 8.1+ |
|---|---|---|
| Enumeraciones | clase final con constantes y `VALUES`; las propiedades guardan el valor | `enum` nativo respaldado; las propiedades son del tipo del `enum` |
| `any` | sin declaración de tipo | `mixed` |
| `jsonSerialize()` | `#[\ReturnTypeWillChange]` | `: mixed` |
| PHPUnit | 9.6 | 10.5 (8.1), 11.5 (8.2), 12.5 (8.3), 13.4 (8.4+) |

Modelos (`<Namespace>\Model`): `fromArray()` / `fromJson()` (deserialización con comprobación de
tipos y ruta del error), `jsonSerialize()` / `toArray()` (serialización) y `validate()`
(restricciones del contrato; devuelve la lista de `Violation`). Clases de apoyo en
`<Namespace>\Support`, incluidas en la librería: no hay dependencias en tiempo de ejecución más
allá de `ext-json`.

### `php-server` — API Server

| Espacio de nombres | Contenido |
|---|---|
| `Api` | `OrdersApiInterface`: interfaz a implementar; `ListOrdersParams` |
| `Http` | `OrdersController` (neutral: lee, convierte y valida la petición, llama a la interfaz, escribe la respuesta), `ApiRequest`, `ApiResponse`, `Routes` y `Route` (metadatos), `Dispatcher` |
| `Model`, `Support` | modelos y apoyo |

**Sin framework (`php74-native`, `php81-native`).** Ninguna dependencia.

```php
$dispatcher = new Dispatcher(fn (string $api): ?object => $apis[$api] ?? null);
NativeHttp::emit($dispatcher->handle(NativeHttp::request()));
```

Para un **router propio**, `Routes::all()` devuelve por operación: `operationId`, método,
plantilla de ruta, expresión regular con grupos con nombre, clase del controlador, interfaz que
lo implementa, tag y requisitos de seguridad. `Dispatcher::dispatch($route, $request)` ejecuta
una ruta ya resuelta.

**Slim 4 (`php74-slim4`, `php81-slim4`).** `SlimRoutes::register($app, $dispatcher)` registra una
ruta por operación; `Psr7Bridge` sirve para cualquier otra pila PSR-7.

**Symfony (`php74-symfony5`, `php81-symfony6`, `php82-symfony7`, `php84-symfony8`).** Un bundle
(`<Proyecto>Bundle`) registra el controlador y un cargador de rutas
(`$routes->import(RouteLoader::class . '::load', 'service')`). Las implementaciones de las
interfaces son servicios de la aplicación; las que falten responden 501.

Los errores de formato y de validación responden 400 con `application/problem+json`; el segundo
argumento de `Dispatcher` permite darles otro formato o traducir errores de negocio.

### `php-client` — API Client

`ApiClient` sobre **PSR-18 / PSR-17**: funciona con Guzzle, Symfony HttpClient o cualquier otro.
Solo depende de las interfaces `psr/http-client`, `psr/http-factory` y `psr/http-message`.

```php
$client = new ApiClient($baseUrl, $psr18Client, $requestFactory, $streamFactory, [SecurityScheme::BEARER_AUTH => fn () => $tokens->current()]);
$order = (new OrdersApi($client))->updateOrder($id, (new OrderPatch())->setNotes(null));
```

## TypeScript

Modelos como interfaces, enumeraciones como objeto `const` más tipo unión
(`OrderStatus.Pending`), uniones discriminadas. Las fechas son `string`; los binarios, `Blob`.
Los clientes no validan en tiempo de ejecución: el contrato se comprueba al compilar. El servidor
Hono sí valida cada petición.

### `typescript-client` — API Client para backends

Para servicios en **Node.js** (y otros entornos con la API `fetch` estándar) que llaman a la API:
el `ApiClient` sobre `fetch`, una clase por tag, los modelos y los eventos, como la entrada sin React
de `typescript-react-client`, pero **sin React ni ninguna otra dependencia**. Compila contra los
tipos de Node.js (`@types/node`), sin la librería DOM, y declara `engines: { node: ">=22" }`
(`AbortSignal.any`, `Headers.getSetCookie`, `File`). Frente al cliente de React:

- **no sigue las redirecciones**, como los clientes Java y PHP: si la operación declara la
  redirección, es un resultado con su `Location`; si no, un `ApiError` con el estado y las
  cabeceras;
- **timeout**: `timeout` en el cliente o en cada llamada, en milisegundos; al agotarse, la petición
  se aborta con `TimeoutError`. La `signal` de quien llama sigue cancelando la llamada;
- `fetch` en la configuración sustituye al global: uno con un agente de undici (proxy, keep-alive)
  o instrumentado.

```ts
const client = new ApiClient({ baseUrl: process.env.ORDERS_API_URL!, credentials: { bearerAuth: () => tokens.current() }, timeout: 5_000 });
const link = await new DocumentsApi(client).getOrderDocumentLink(orderId, documentId); // { status: 302, headers: { location } }
```

| Perfil | Entorno | TypeScript |
|---|---|---|
| `fetch` | Node.js 22 o posterior, u otro entorno con `fetch` | 5.5 – 7.1 |

### `typescript-react-client`

Paquete ESM con dos entradas:

- `@eagerminds/orders-api-react`: `ApiClient` (sobre `fetch`), una clase por tag, modelos, `ApiError`.
  No depende de React, pero el paquete la declara como dependencia *peer*: un backend usa
  `typescript-client`.
- `@eagerminds/orders-api-react/react`: `ApiProvider` y un hook por operación: consultas para GET
  (`data`, `error`, `loading`, `refetch`; se abortan al desmontar) y mutaciones para el resto
  (`mutate`, `data`, `error`, `loading`, `reset`). Solo usa hooks básicos de React.

| Perfil | React | TypeScript | Diferencia |
|---|---|---|---|
| `react18` | 18 | 5.5 – 7.1 | proveedor con `Context.Provider` |
| `react19` | 19 | 5.5 – 7.1 | el contexto es el proveedor |

### `typescript-angular-client`

Librería en **Angular Package Format** (ng-packagr, compilación parcial): un servicio
`providedIn: 'root'` por tag que devuelve `Observable`, y `provideOrdersApi({ baseUrl })`. Las
peticiones pasan por `HttpClient`, de modo que interceptores y `HttpErrorResponse` funcionan como
siempre.

| Perfil | Angular | TypeScript |
|---|---|---|
| `angular19` | 19 | 5.5 – 5.8 |
| `angular20` | 20 | 5.8 – 5.9 |
| `angular21` | 21 | 5.9 – 6.0 |
| `angular22` | 22 | 6.0 |

### `typescript-hono-server` — API Server

Paquete ESM para [Hono](https://hono.dev) 4. Solo usa la API web estándar (`Request`, `Response`,
`Blob`, `FormData`), así que sirve para cualquier entorno de Hono (Node.js, Bun, Deno, Cloudflare
Workers…); está verificado en Node.js 24 y 26. Solo depende de `hono`, como dependencia *peer*.

| Fichero | Contenido |
|---|---|
| `api.ts` | `OrdersApi`: una interfaz por tag a implementar; `Apis`, las implementaciones por tag |
| `routes.ts` | `registerRoutes(app, apis, options)` y `OPERATIONS`: ruta, parámetros, cuerpo, respuesta y seguridad de cada operación |
| `schemas.ts` | Los esquemas del contrato como datos y `validate(esquema, valor)` |
| `runtime.ts` | Código fijo, igual para todos los contratos: lee y valida la petición y escribe la respuesta |
| `models.ts` | Modelos y objetos `<OperationId>Params`, como en los clientes TypeScript |

```ts
const orders: OrdersApi = {
  getOrder: (orderId) => repository.find(orderId) ?? notFound(orderId),
  // ...una función por operación
};
const app = registerRoutes(new Hono(), { orders, documents });
```

Para servirla en un puerto de Node.js se usa el adaptador oficial `@hono/node-server`
(`serve({ fetch: app.fetch, port: 3000 })`); en Bun, Deno o Cloudflare Workers se exporta
`app.fetch`. La librería no depende del adaptador: lo elige la aplicación.

- Cada operación recibe los parámetros de ruta, el cuerpo, `params` (query y cabecera, ya
  convertidos y **con los valores por defecto aplicados**) y el `Context` de Hono. Puede devolver
  el resultado o una promesa.
- Antes de llamar a la implementación se valida todo (ruta, query, cabeceras y cuerpo, incluidos
  los formularios multipart). Si algo incumple el contrato, responde 400 con
  `application/problem+json`; `onInvalidRequest` cambia el formato.
- El resultado se escribe con el estado y el media type del contrato. Las descargas devuelven
  `FileContent` (`content` puede ser un `Blob`, bytes o un `ReadableStream`; `filename` produce el
  `Content-Disposition`; `contentType` cambia el media type).
- Las respuestas se crean desde el contexto, así que lo que la implementación o `beforeOperation`
  fijan con `c.header()` o `setCookie(c, …)` (de `hono/cookie`) llega al cliente, también en el 400
  y el 501 que escribe la librería. La `Content-Type` la fija siempre el contrato, y una respuesta
  sin cuerpo sale sin ella.
- Otro estado se responde lanzando `HTTPException` de Hono:
  `throw new HTTPException(404, { res: problem(c, 404, 'Not Found') })`. Con el contexto como
  primer argumento, `problem` conserva lo fijado en él; sin él, crea una respuesta aparte.
- Una interfaz que no se pasa a `registerRoutes` responde 501.
- `beforeOperation(c, operation)` se ejecuta antes de leer la petición con los requisitos de
  seguridad de la operación (`operation.security`): es el sitio para autenticar.

| Perfil | Hono | TypeScript |
|---|---|---|
| `hono4` | 4 (probado con 4.13; *peer* `^4.13.0`) | 5.5 – 7.1 |

## JavaScript

### `javascript-client` — API Client

Para aplicaciones en JavaScript sin bundler ni TypeScript: páginas que cargan scripts con
`<script>`, WebViews de **Cordova o Capacitor**, extensiones y Node.js. La librería es **un único
fichero** (`dist/<nombre>.js`) en ECMAScript 2017, sin dependencias y en formato UMD:

- con `<script>` y sin cargador de módulos define un **global** (`artifact.global`; por defecto, el
  nombre del paquete en PascalCase: `@eagerminds/orders-api-js` → `OrdersApiJs`);
- con CommonJS (`require`), AMD (`define`) o un bundler se obtiene el mismo objeto como módulo.

La API es la de los clientes TypeScript: `ApiClient` sobre `fetch`, una clase por tag con un método
por operación que devuelve una promesa, resultados tipados, `ApiError` y credenciales por esquema
(texto o función que lo devuelve, también una promesa, llamada en cada petición). Además:

- **timeout**: `new ApiClient({ baseUrl, timeout: 30000 })` o `{ timeout }` en la llamada; al
  vencer, la petición se aborta (`AbortController`, si existe) y la promesa se rechaza con
  `TimeoutError`. La `signal` de quien llama sigue funcionando;
- **argumentos obligatorios**: sin tipos que lo impidan al compilar, un parámetro de ruta o un
  cuerpo obligatorio que falta rechaza la llamada con `TypeError` antes de enviar nada;
- los enums son objetos congelados (`EagermindsOrders.OrderStatus.Pending`) y `API_INFO` identifica la
  librería;
- eventos: `EVENTS`, `EventDispatcher` (valida cada payload contra el contrato y llama al método del
  manejador), `InvalidEventError` y `UnknownEventError`.

Junto al fichero va `dist/<nombre>.d.ts`, con los modelos y las firmas, que declara el global con
`export as namespace`: los editores autocompletan y comprueban también en JavaScript, en un módulo
o en un script que usa el global.

```html
<script src="libs/orders-api-js/orders-api-js.js"></script>
<script>
  var client = new EagermindsOrders.ApiClient({
    baseUrl: 'https://api.example.com/v1',
    timeout: 30000,
    credentials: { bearerAuth: function () { return session.token; } }
  });
  new EagermindsOrders.OrdersApi(client).getOrder(orderId)
    .then(function (order) { /* ... */ })
    .catch(function (error) { /* ApiError, TimeoutError o TypeError */ });
</script>
```

En Cordova, `www/` no ve `node_modules`: la librería se instala con npm y un script de
`package.json` (o un hook `before_prepare`) copia `dist/` a `www/libs/`; el `README.md` de la
librería trae el script.

| Perfil | ECMAScript (`language.version`) | Entornos |
|---|---|---|
| `es2017` | 2017 o posterior | navegadores y WebViews con `fetch` (Android 5+ con WebView actualizado, iOS 11+), Node.js 18+ |

Los tests de la librería comprueban, además de cada operación, que el fichero es ECMAScript 2017
válido (acorn), que un `<script>` define el global, que AMD y CommonJS obtienen la misma API y que
el `.d.ts` compila (`tsc`, sin `skipLibCheck`).

## Swift

### `swift-client` — API Client

Paquete de Swift Package Manager con un módulo (`OrdersApiClient`) que solo depende de Foundation:
iOS 15, macOS 12, tvOS 15, watchOS 8 y Linux, en el modo de lenguaje Swift 6 (concurrencia
estricta: todos los tipos son `Sendable`).

- `ApiClient(baseURL:credentials:headers:transport:)` y un struct por tag (`OrdersApi`) con un método
  `async throws` por operación: `try await orders.getOrder(orderId: id)`. Los parámetros de query y
  cabecera van en `<Operación>Params`, con valores por defecto para los opcionales.
- Modelos `Codable`, `Hashable` y `Sendable`: un struct por objeto, un `enum` por enumeración y un
  `indirect enum` por unión discriminada (`case cardPayment(CardPayment)`). La codificación está
  escrita en el código generado, sin síntesis: obligatoria `T`, opcional `T?` (no se escribe si es
  nil), obligatoria y anulable `T?` (se escribe `null`) y opcional y anulable `Nullable<T>`
  (`.absent`, `.null`, `.value(x)`), que distingue ausente de null en un PATCH.
- `date-time` es `Date` (RFC 3339, con milisegundos solo si los hay); `date` y `uuid` son `String`;
  los ficheros, `FileContent` (datos, nombre y media type); lo libre, `JSONValue`.
- Resultados tipados como `enum`: `case created(body: CustomerPreferences, location: String, etag: String)`.
- Errores: `ApiError` con el estado, la respuesta y `decodeBody(as: Problem.self)`.
- Credenciales por esquema: `Credentials(bearerAuth: .provider { try await session.token() })`.
- `URLSessionTransport` es el transporte por defecto y no sigue las redirecciones; cualquier otro
  se aporta implementando `HTTPTransport` (también lo usan los tests generados).
- Eventos: `Events`, el protocolo `EventHandler` (con implementación vacía por defecto de cada
  método) y `EventDispatcher` (`dispatch(event:payload:)`), que valida el JSON contra el contrato
  antes de decodificarlo.

| Perfil | Swift | Plataformas |
|---|---|---|
| `swift6` | 6.0 – 6.x (`swift-tools-version:6.0`) | iOS 15, macOS 12, tvOS 15, watchOS 8, Linux |

El paquete que se construye es el archivo de código fuente (`<scope>.<name>-<versión>.zip`), el que
distribuye un registro de paquetes Swift (SE-0292); la identidad del paquete es `<scope>.<name>`.

## Documentación

### `api-portal` — portal de documentación

El portal de la API con Swagger UI y **todas las versiones publicadas del contrato**. Es un
proyecto frontend Node.js normal, que el CI/CD corporativo (eagerminds/ci-cd, tecnología `node`)
construye y despliega como cualquier otro: `npm ci`, `npm run build` y `dist/` como sitio estático,
en el destino que configure el workflow del proyecto (S3 y CloudFront, GitHub Pages o una imagen
Docker). apifirst no sabe dónde se despliega.

```yaml
modules:
  - "@api-first/api-portal"

targets:
  - id: docs
    generator: api-portal
    options: { title: "Orders API", tryItOut: true }
```

El target no lleva `language` (se construye con el Node.js de la plataforma, 26) ni `artifact`
(opcional: `artifact.name`, el nombre en `package.json`, por defecto `<project.name>-<id>`).

| Opción | Por defecto | Qué hace |
|---|---|---|
| `title` | `info.title` del contrato | Título del portal |
| `tryItOut` | `false` | Activa "Try it out": la página llama a los servidores del contrato (la política de seguridad de la página solo lo permite por https) |

**Versiones.** Las publicadas son las etiquetas `v<semver>` del repositorio del proyecto de
contrato: de cada una se lee el contrato de su árbol (`git ls-tree` y `git cat-file`, no el
directorio de trabajo) y se empaqueta como hace `apifirst bundle`. Una etiqueta cuyo contrato
declara otra `info.version` no es una release de este contrato (en un repositorio con varios
proyectos, la de otro) y se deja fuera con un aviso. No se usan GitHub Releases ni ningún registro.
El selector las ordena por SemVer, de la más alta a la más baja, y añade delante:

- `latest`: la release final (sin prerelease) más alta;
- `dev`: el contrato de esta ejecución, cuando no es una release (`--prerelease dev.42`).

Una ejecución de release es una versión publicada más (aunque su etiqueta aún no exista). Sin git,
fuera de un repositorio o sin etiquetas, el portal tiene solo la versión de la ejecución. En CI,
el checkout necesita las etiquetas (`fetch-depth: 0` o `fetch-tags: true` en `actions/checkout`).

**Qué genera** (en `build/generated/<id>`):

| Fichero | Contenido |
|---|---|
| `package.json`, `package-lock.json` | Proyecto privado (se despliega, nunca se publica) con la versión de la ejecución y `swagger-ui-dist` fijado con su hash; sin bundler ni otras herramientas |
| `.tool-versions` | `nodejs 26.15.0`, el Node.js de la plataforma: exacto, como lo pide asdf; el CI/CD toma su versión mayor (imagen `node:26`) |
| `.npmrc` | `ignore-scripts=true`: el portal no necesita scripts de instalación, y el de `@scarf/scarf` (dependencia de `swagger-ui-dist`) envía estadísticas de uso |
| `scripts/build.mjs` | `npm run build`: copia `public/` y los ficheros de Swagger UI de `swagger-ui-dist` (con su `LICENSE`, su `NOTICE` y las licencias del código que incluye el bundle) a `dist/`. Node.js sin dependencias |
| `test/site.test.mjs` | `npm test`: construye el sitio y comprueba que `dist/` tiene la página, sus recursos (todos servidos por el sitio, sin CDN) y el contrato de cada versión del catálogo |
| `public/index.html`, `swagger-initializer.js`, `portal.css` | La página: Swagger UI bajo una barra con el selector de API y el de versión, y un enlace de descarga del contrato |
| `public/catalog.json` | Las APIs y sus versiones (abajo) |
| `public/contracts/<api>/<versión>/openapi.yaml` | El contrato empaquetado de cada versión, `latest/` y `dev/` incluidos, con su `info.version` |

**`catalog.json`** lista la API, con `project.name` como nombre, y sus versiones. Es también lo que
lee un portal corporativo que reúna los portales de varias APIs
([los portales de APIs](portal-de-apis.md)):

```json
{
  "title": "Orders API",
  "tryItOut": true,
  "apis": [
    {
      "name": "orders-api",
      "title": "Orders API",
      "default": "latest",
      "versions": [
        { "name": "latest", "version": "1.1.0", "url": "contracts/orders-api/latest/openapi.yaml" },
        { "name": "dev", "version": "1.2.0-dev.42", "url": "contracts/orders-api/dev/openapi.yaml" },
        { "name": "1.1.0", "version": "1.1.0", "url": "contracts/orders-api/1.1.0/openapi.yaml" },
        { "name": "1.0.0", "version": "1.0.0", "url": "contracts/orders-api/1.0.0/openapi.yaml" }
      ]
    }
  ]
}
```

Los selectores con una sola opción no se muestran (el de API, con una API; el de versión, con una
versión). Cada versión tiene su enlace: `?version=latest`, `?version=dev`, `?version=1.0.0` y, en
un portal corporativo, `?api=orders-api&version=1.0.0`; elegir otra versión cambia la dirección y el botón
atrás del navegador vuelve a la anterior.

| Perfil | Swagger UI | Node.js |
|---|---|---|
| `swagger-ui5` | `swagger-ui-dist` 5.36.0 | 26 |

En `artifacts.json` el portal es `kind: docs` y `ecosystem: static`, y en `projects.json` lleva
`publish: false`. ci-cd lo trata como cualquier frontend Node.js: lo prueba y lo construye en la
imagen de Node.js de su `.tool-versions` (`npm ci`, `npm test`, `npm run build`), empaqueta `dist/`
como sitio estático y lo despliega según `APIFIRST_DEPLOY`. `apifirst build` hace lo mismo en local.

## Tests incluidos en cada librería

| Test | Qué comprueba |
|---|---|
| Modelos | Cada esquema lee y escribe tres muestras (completa, mínima y con nulls) sin perder ni añadir nada; en PHP, además, que son válidas |
| Contrato, por operación | Servidores: ruta, parámetros, cuerpo y estado a través de la capa HTTP real (MockMvc con la autoconfiguración; `Dispatcher`, aplicación Slim o kernel Symfony; `app.request` de Hono). Clientes: método, URL, query, cabeceras, credenciales y cuerpo enviados, y lectura de la respuesta |
| Validación (servidores) | Cuerpo sin obligatorias → 400; `null` en propiedad no anulable → 400; parámetro fuera de rango → 400 |
| Ausente / null / valor | `{"x": null}` llega como presente y null; `{}` como ausente; los clientes envían exactamente lo establecido |
| Errores (clientes) | Una respuesta de error se convierte en excepción con el modelo de error del contrato |
| React | Los hooks cargan, informan del estado, refrescan y reportan errores |
| JavaScript | El fichero es ECMAScript 2017 (acorn); un `<script>` define el global y AMD y CommonJS reciben la misma API; el timeout aborta la petición con `TimeoutError` sin anular la `signal` de quien llama; las credenciales pueden ser funciones; falta un argumento obligatorio → `TypeError`; el `.d.ts` compila |
| Eventos | Cada evento se despacha con su ejemplo (el del contrato o uno generado) y, en los servidores, se publica y se vuelve a leer; un payload inválido se rechaza al despachar y al publicar; los eventos desconocidos se ignoran o se rechazan según la opción |

## Usar una librería antes de publicarla

`apifirst install` construye las librerías con la siguiente versión como prerelease y las instala
en los repositorios locales de la máquina ([guía de uso](guia-de-uso.md#5-probar-en-local-antes-de-publicar)):

| Librería | Versión | Cómo la usa una aplicación |
|---|---|---|
| Java (Maven) | `2.1.0-SNAPSHOT` | la versión en el `pom.xml` (o en Gradle, con `mavenLocal()`): está en `~/.m2/repository` |
| npm (TypeScript, React, Angular, Hono, JavaScript) | `2.1.0-dev.local` | `npm install ~/.apifirst/repository/npm/<scope>-<nombre>-2.1.0-dev.local.tgz` |
| PHP (Composer) | `2.1.0-dev` | `"repositories": [{ "type": "artifact", "url": "~/.apifirst/repository/composer" }]` y `composer require <paquete>:2.1.0-dev` (un repositorio `artifact` necesita la extensión `zip` de PHP) |
| Swift | `2.1.0-dev.local` | `.package(path: "~/.apifirst/repository/swift/<paquete>/2.1.0-dev.local/<paquete>")` |

Al terminar, el comando muestra la línea exacta de cada librería. Después de publicarla, la
aplicación cambia a la versión publicada y al registro del proyecto.

## Ejemplos de consumo

En `examples/` del showcase
[eagerminds/orders-api-contracts](https://github.com/eagerminds/orders-api-contracts), verificados por
`examples/verify.mjs` con las librerías instaladas por `apifirst install`, como las usaría una
aplicación antes de publicarlas:

| Ejemplo | Qué muestra |
|---|---|
| `java/` | Aplicación Spring Boot que implementa `OrdersApi` y un test que la consume con el cliente Java generado, por HTTP real |
| `php/` | Controlador frontal PHP sin framework y un script que lo consume con el cliente PHP generado (sobre Guzzle), incluida carga y descarga de documentos y una redirección 302 que el cliente devuelve sin seguirla |
| `react/` | Componente con los hooks generados; la compilación comprueba el contrato |
| `angular/` | Componente y configuración con los servicios generados |
| `swift/` | El cliente Swift generado contra el servidor del ejemplo `hono/`, por HTTP real y cada uno en su contenedor: formulario OAuth, PATCH con `Nullable`, multipart, descarga, 302 sin seguir, 201 y 304 con cabeceras, errores con `Problem` y un evento despachado |
| `javascript/` | El cliente JavaScript generado, cargado como un `<script>` clásico (el global `EagermindsOrders`), contra el servidor del ejemplo `hono/` por HTTP real: formulario OAuth, PATCH con null, multipart, descarga, 201 y 304 con cabeceras, errores con `Problem`, 401, credencial como función, `TypeError` por argumento ausente y eventos |
| `hono/` | Servidor Hono que implementa las interfaces generadas, consumido con el cliente TypeScript para backends (`typescript-client`) con `app.request` y por HTTP real (`@hono/node-server`): PATCH, multipart, descarga, 400, 404 y 401, cabeceras y cookies fijadas en el contexto, token OAuth y resultados tipados (201 con `Location` o 200, `ETag` y 304, dos `Set-Cookie`, redirección 302 que el cliente devuelve sin seguirla) |
