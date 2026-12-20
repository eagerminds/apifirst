# Limitaciones conocidas y alcance de la verificación

## Qué se ha ejecutado y dónde

Todo lo siguiente se ha generado, compilado y probado solo con Docker, cada librería en la imagen de
su lenguaje y versión (Docker 29, linux/arm64; Node 26.15.0). Lo hace ci-cd con sus imágenes por
toolchain, que parten de las imágenes oficiales de cada lenguaje: la CI de apifirst prueba cada
librería de un proyecto nuevo creado con el archetype, y cada showcase prueba las suyas en su
repositorio.

| Tecnología | Verificado |
|---|---|
| Spring Boot 2.7.18 | Java 8, compilado y probado con JDK 8 |
| Spring Boot 4.2.0 | Java 25 con JDK 25 (showcase y proyecto nuevo del archetype) |
| Cliente Java | Java 8 con JDK 8 (Apache HttpClient 5) y Java 25 con JDK 25 (cliente del JDK) |
| PHP nativo | 7.4 y 8.5 |
| Slim 4 | PHP 8.5, con una aplicación Slim real |
| Symfony | 5.4 con PHP 7.4 y 7.4 LTS con PHP 8.5, con un kernel real |
| Cliente PHP | 7.4 y 8.5 |
| Cliente TypeScript para backends | TypeScript 7.0 en Node.js 26, sin la librería DOM; el ejemplo `hono/` también por HTTP real |
| React | 19 con TypeScript 7.0 y 18 con TypeScript 5.9 |
| Angular | 22.3 con TypeScript 6.0 y 21 con TypeScript 5.9, incluido el empaquetado con ng-packagr |
| Hono | 4.13 en Node.js 26 (y antes en 24), con TypeScript 7.1 beta, 7.0, 6.0, 5.9 y 5.5; el ejemplo también por HTTP real con `@hono/node-server` 2.1 |
| TypeScript 7 | 7.0.2 y 7.1.0-beta (compilador nativo) con las librerías React 18, React 19 y Hono, y 7.0.2 con el cliente para backends |
| Cliente JavaScript | Node.js 26: tests de la librería (ECMAScript 2017 comprobado con acorn, `<script>` simulado con `node:vm`, AMD, CommonJS y el `.d.ts` con `tsc`) y el ejemplo, cargado como `<script>`, por HTTP real contra el servidor Hono |
| Cliente Swift | Swift 6.4 en Linux (imagen oficial `swift:6.4-noble`), en el modo de lenguaje Swift 6 y sin avisos; el ejemplo, por HTTP real contra el servidor Hono con `URLSessionTransport` |
| Eventos | Despacho en todas las librerías anteriores y publicación en Spring Boot 2.7 y 4.2, PHP (nativo, Slim, Symfony) y Hono, con el ejemplo de cada evento y payloads inválidos |
| Módulo local Python | Python 3.15 |

**No ejecutado** (los perfiles existen y sus rangos se comprueban, pero ningún target del
workspace los usa):

- Perfil `spring-boot-3` (Spring Boot 3.5): ningún target lo usa desde que los servidores pasaron a
  Spring Boot 4.2; se verificó con Java 17 y 21 en la versión anterior del workspace.
- Perfiles `php81-symfony6` (Symfony 6.4) y `php84-symfony8` (Symfony 8), y PHP 8.0 a 8.4
  (8.1, 8.3 y 8.4 se verificaron en la versión anterior del workspace).
- Perfiles `angular19` y `angular20` (Angular 20 se verificó en la versión anterior).
- El cliente Swift en iOS, macOS, tvOS y watchOS (con Xcode) y con Swift 6.0 a 6.3: solo se ha
  compilado y probado en Linux con Swift 6.4. El código usa únicamente Foundation y las APIs
  disponibles desde iOS 15 y macOS 12; en particular, no se ha comprobado en Apple que
  `URLSessionTransport` deje de seguir las redirecciones, aunque usa el delegado estándar de
  `URLSession` para ello.
- El servidor Hono en Bun, Deno o Cloudflare Workers, y con versiones de Hono anteriores a 4.13.
- El cliente JavaScript en navegadores y WebViews reales (Cordova, Capacitor) de forma automática:
  sus tests lo ejecutan en Node.js. Se cargó a mano con `<script>` en Chromium 156 (`fetch` y
  `AbortController` nativos, `TimeoutError`); en motores antiguos solo consta que el código es
  ECMAScript 2017, no que se haya ejecutado en ellos.

Publicación: la hace ci-cd con las herramientas de cada ecosistema (`cicd publish`), probada en sus
tests con los registros simulados. `scripts/package-test.mjs` comprueba lo que ci-cd lee de cada
librería generada: la versión de su descriptor, su `.tool-versions` y el manifiesto `projects.json`.

Instalación en local: `apifirst install` con `cicd install`, en repositorios de `build/` que los
ejemplos consumen como una aplicación (Maven resuelve la versión `-SNAPSHOT`, Composer el repositorio
`artifact`, npm el `.tgz` y SwiftPM el directorio).

**Imágenes de ci-cd.** Una librería solo se construye si ci-cd tiene imagen para su toolchain: Java 8,
11, 17, 21 y 25; Node.js 18 a 26; PHP 8.1 a 8.5; Swift 6.0 a 6.4; Python 3.11 a 3.14; .NET 6 a 10.
Los perfiles PHP 7.4 y 8.0 generan código válido, pero ni el pipeline ni `apifirst build` pueden
construirlo mientras ci-cd no tenga esas imágenes: `image: auto` falla con las versiones disponibles.

## OpenAPI

Lo que no se soporta se rechaza en `apifirst validate` con un error localizado (véase
[estandares.md](estandares.md)); no hay degradación silenciosa.

- Parámetros en `cookie`, parámetros descritos con `content` y objetos como parámetro
  (`deepObject`).
- `anyOf`, `not`, `oneOf` cuyas variantes no se pueden distinguir (sin discriminador ni una
  propiedad obligatoria que cada variante fije a un valor distinto), variantes que no son objetos y
  `additionalProperties` junto a propiedades declaradas. Los objetos, enumeraciones y uniones en
  línea sí se admiten: se generan con su `title` o con un nombre compuesto.
- XML. Los cuerpos se tratan como JSON, multipart, formulario, texto o binario.
- `callbacks`: los mensajes que emite la API se describen como eventos en `webhooks`.
- De un evento (`webhooks`), lo que pertenece al transporte: parámetros (una cabecera de firma),
  `security`, métodos distintos de `post`, payloads que no sean un único cuerpo JSON con un objeto
  o una unión y respuestas con contenido. Las respuestas sin contenido (`204`) se aceptan como
  documentación de la entrega por HTTP, y los `tags` de un evento no afectan al código.
- `links` se aceptan como documentación: no cambian lo que viaja ni el código generado.
- Si una operación ofrece varios media types, el código generado usa JSON si existe y, si no, el
  primero.
- Una cabecera de respuesta llamada `Content-Type` se ignora, como establece OpenAPI: la fija el
  contenido. Las cabeceras de las **respuestas de error** no son parte de las firmas: se fijan desde
  la gestión de errores de cada framework (`HTTPException` con `res` en Hono, `errorHandler` en
  PHP, `@ExceptionHandler` en Spring) y no se comprueban.
- `readOnly` y `writeOnly` no alteran el código generado: se recomienda usar esquemas distintos
  para petición y respuesta, como hace el showcase.
- Los valores `default` solo se aplican en los servidores, a los parámetros de query (y de
  cabecera en PHP y Hono); no se trasladan a las propiedades de los modelos.

## Código generado

- **Cuerpos en memoria.** Subidas y descargas se cargan completas (`byte[]`, `string`, `Blob`).
  No hay streaming para ficheros grandes, salvo en las descargas del servidor Hono, que aceptan un
  `ReadableStream`.
- **Seguridad en servidores.** Las librerías exponen los requisitos (`ApiOperation`, `Routes`,
  `OPERATIONS`), pero autenticar y autorizar es tarea de la aplicación (Spring Security,
  middleware, firewall, `beforeOperation` en Hono).
- **Spring.** Los parámetros de ruta se validan por conversión de tipo, no por sus restricciones
  (`pattern`, rangos); los de query y cabecera y los cuerpos sí se validan completos.
- **Redirecciones en el navegador.** React y Angular usan el `fetch` o el `HttpClient` del
  navegador, que sigue las redirecciones sin mostrarlas: una operación cuya única respuesta de
  éxito es una redirección devuelve la respuesta final, no su `Location`, y el generador lo avisa.
  Java, PHP y el cliente TypeScript para backends no las siguen (el cliente PSR-18 inyectado
  tampoco debe seguirlas, como Guzzle en `sendRequest`; un `fetch` inyectado en `typescript-client`
  debe respetar `redirect: 'manual'`, y también `signal`, del que depende el timeout).
- **Cabeceras de respuesta en el navegador.** Con CORS, el código solo puede leer las cabeceras que
  el servidor expone con `Access-Control-Expose-Headers` (`ETag`, `Location`…), y `Set-Cookie`
  nunca. La aplicación servidora debe exponerlas.
- **TypeScript.** Los clientes no validan en tiempo de ejecución. Ni los clientes ni el servidor
  Hono convierten las fechas: son `string` (el servidor comprueba su formato).
- **Angular.** Solo aplicaciones con proveedores *standalone* (Angular 19+); no hay `NgModule`.
  La librería se genera como un único módulo fuente.
- **React.** Solo React 18 y 19. Los hooks son deliberadamente simples (sin caché compartida ni
  reintentos); quien use TanStack Query u otra librería puede construir sobre las clases `…Api`.
- **PHP.** Los getters devuelven tipos anulables.
- **Swift.** `date` y `uuid` son `String` (`date-time` sí es `Date`). Un objeto que se contiene a sí
  mismo por una propiedad que no es array ni unión se rechaza al generar: un struct no puede
  contenerse. Con `URLSessionTransport`, las cabeceras repetidas llegan unidas en una línea (lo hace
  `HTTPURLResponse`), así que varias `Set-Cookie` llegan como un solo valor; en una aplicación las
  cookies las gestiona `HTTPCookieStorage`.
- **Java.** No se generan `record`: añadir una propiedad opcional cambiaría el constructor
  canónico y haría incompatible un cambio que en el contrato es MINOR.
- Los nombres de esquema que colisionan con tipos básicos del lenguaje (`Object`, `Error`,
  `List`…) se rechazan al generar.

## Compatibilidad y versionado

- **Una versión por proyecto.** Todas las librerías comparten la versión del contrato. Un cambio
  incompatible que solo afecta a un lenguaje sube la versión de todas.
- **Valores nuevos de enumeración en respuestas** son incompatibles. No hay «enumeraciones
  extensibles»; el cambio debe declararse y aprobarse. Lo mismo vale para un código de éxito
  nuevo, salvo el 304.
- La capa de código compara **firmas declaradas por los generadores**, no el código fuente. Un
  generador que no declare un símbolo no lo protege.
- Eliminar un parámetro o una propiedad de petición se trata como incompatible aunque muchos
  servidores lo toleren: es la opción conservadora.
- `apifirst release` modifica el árbol de trabajo, pero no hace commit ni etiqueta.

## Reproducibilidad

- La generación es determinista byte a byte. La **construcción** de las librerías fija las
  versiones de plugins y dependencias de desarrollo, pero no incluye ficheros de bloqueo
  (`package-lock.json`, `composer.lock`): las dependencias transitivas las resuelve CI/CD, que
  puede usar un proxy de registro o generar y cachear el bloqueo.
- Las dependencias de ejecución de las librerías se declaran como rangos (`^4.15`, BOM de Spring
  Boot), como corresponde a una librería.

## CI/CD

- El pipeline que crea el archetype no se ha ejecutado todavía en GitHub Actions: ningún proyecto
  de contrato está publicado y ci-cd aún no tiene su versión `v1` publicada. actionlint comprueba el
  workflow de un proyecto nuevo y un test, su estructura.
- Solo hay pipeline para GitHub Actions: GitLab, si vuelve, lo añadirá ci-cd. Otro CI ejecuta los
  mismos pasos con la CLI de ci-cd o con las herramientas de cada ecosistema
  ([otro CI](integracion-ci-cd.md#otro-ci)).
- Las aprobaciones por equipo necesitan `CICD_APPROVALS_TOKEN` (`read:org`) y que la declaración
  escriba el equipo como `organización/equipo`; un nombre sin `/` es un usuario.
- `apifirst build` e `install` necesitan las imágenes de ci-cd, que están en GitHub Packages:
  `docker login ghcr.io` con un token que pueda leer los paquetes de eagerminds.
- El contenedor del proyecto monta el socket de Docker de la máquina para construir las librerías
  en local: quien ejecuta apifirst controla ese Docker.

## Entorno

- Probado en macOS y en contenedores Linux; no en Windows. En Windows, los comandos de un proyecto
  de contrato (`docker compose run --rm node …`) deberían funcionar igual en PowerShell con Docker
  Desktop, y `.gitattributes` mantiene los finales de línea LF. Para trabajar en el repositorio
  de apifirst (`compose.yaml` monta el checkout en su ruta absoluta, y `--platform <checkout>` del
  archetype también) hace falta WSL 2. Es una de las comprobaciones del [piloto](piloto.md).
- **TypeScript 7** (compilador nativo) se admite en React, Hono y el cliente para backends. Angular no: su compilador y
  ng-packagr exigen TypeScript 6.0, también en la próxima versión de Angular.
- `language.version: "7.1"` usa **7.1.0-beta** mientras 7.1.0 no se publique; al publicarse, se
  actualiza la tabla de versiones del módulo `@api-first/typescript` (`typescriptVersion`) y basta
  regenerar. Para fijar otra versión exacta, incluida una prerelease: `version: "7.1.0-rc"`.
