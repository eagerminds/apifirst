# Estándares corporativos y restricciones del contrato

`apifirst validate` aplica cuatro grupos de comprobaciones. La estructura, las construcciones
soportadas y lo que necesita cada target son lo imprescindible para generar las librerías: son
errores siempre y se resuelven en el contrato. Los estándares corporativos son decisiones de
diseño: cada proyecto los ajusta y puede declarar excepciones.

Cada hallazgo indica su regla, y el informe termina con un resumen por regla que dice cómo se
resuelve: corrigiendo el contrato o, si la regla lo admite, con una excepción en `apifirst.yaml`.

```text
openapi.yaml:131  error  inline-schema-name  Inline enumeration without a name, generated as "UnattendedCheckInRequestCompany"; ...
Findings by rule:
  enum-value-upper-snake-case  12 error(s): fix the contract, or declare an exception in apifirst.yaml (standards.exceptions)
  model/union-variant          1 error(s): fix the contract: needed to generate the libraries
```

El contrato es OpenAPI estándar: la plataforma no exige extensiones propias (`x-…`). Lo que es de
la plataforma (ajustes de reglas y excepciones) vive en `apifirst.yaml`.

## 1. Estructura (`structure/*`)

| Regla | Qué comprueba |
|---|---|
| `structure/openapi-version` | El documento es OpenAPI 3.0.x o 3.1.x |
| `structure/schema` | El documento empaquetado cumple el JSON Schema oficial de su versión |

## 2. Construcciones soportadas (`model/*`)

Lo que la plataforma no puede representar de forma fiel en todas las tecnologías se rechaza, con
fichero y línea, en lugar de generarse a medias.

| Regla | Restricción |
|---|---|
| `model/union-discriminator` | Las variantes de un `oneOf` se distinguen por una propiedad: la que declara `discriminator.propertyName` o, si no lo declara, la propiedad obligatoria que cada variante fija a un valor constante distinto (`const` o un `enum` de un solo valor). Sin ella no se puede saber qué variante llega |
| `model/union-variant` | Las variantes de un `oneOf` son objetos: un `$ref` a un objeto o un objeto en línea |
| `model/schema-name` | El `title` que da nombre a un esquema en línea no puede ser el nombre de otro esquema |
| `model/unsupported-anyof` | El polimorfismo se expresa con `oneOf`, no con `anyOf` |
| `model/allof-part` | `allOf` solo combina objetos (se fusionan en uno) |
| `model/additional-properties` | Un objeto con propiedades declaradas no admite además `additionalProperties`; un mapa se declara como propiedad de tipo mapa |
| `model/multiple-types` | Un único tipo por esquema, opcionalmente con `null` |
| `model/operation-id` | Toda operación y todo evento tiene `operationId`, único en el contrato (operaciones y eventos comparten el espacio de nombres, como exige OpenAPI) |
| `model/path-parameter` | Los parámetros de la plantilla de ruta y los declarados coinciden |
| `model/unsupported-parameter` | Parámetros en `path`, `query` o `header`, descritos con `schema`, de tipo primitivo, enumeración o array de ellos |
| `model/form-schema` | El esquema de un cuerpo `multipart/form-data` o `x-www-form-urlencoded` es un objeto |
| `model/identifier-collision` | Dos propiedades de un esquema, dos valores de una enumeración, dos parámetros de una operación o dos eventos no pueden diferenciarse solo en el estilo (`access_token` y `accessToken`, `order.placed` y `order-placed`): darían el mismo campo, constante o argumento en el código generado |
| `model/event-operation` | Un evento (entrada de `webhooks`) se describe con una única operación `post` |
| `model/event-payload` | El payload de un evento es un cuerpo con un único media type JSON (`application/json` o `+json`) cuyo esquema es un objeto o una unión |
| `model/event-parameters`, `model/event-security`, `model/event-reply` | Un evento no declara parámetros (una cabecera de firma), `security` ni respuestas con contenido: pertenecen al transporte, y el código generado no depende de él |
| `model/unsupported-callbacks` | No se admiten `callbacks`: los mensajes que emite la API se describen como eventos en `webhooks` |
| `model/required-property`, `model/unresolved-ref`, `model/circular-alias`, `model/enum-values`, `model/security-scheme` | Coherencia interna del contrato |

Sí se admiten, entre otras cosas: `nullable` en sintaxis 3.0 y 3.1 (`type: [string, 'null']`,
`oneOf` con `null`), esquemas primitivos con nombre (se sustituyen por su tipo), mapas
(`additionalProperties`), esquemas recursivos, `allOf` de objetos, cuerpos JSON (`*/json`,
`*+json`), multipart, binarios y de texto, y eventos en `webhooks` (OpenAPI 3.1), también
declarados en `components.pathItems`.

### Esquemas en línea

Un objeto, una enumeración o una unión escritos en línea (en una propiedad, un cuerpo, una
respuesta o un parámetro) se generan como un tipo con nombre, igual que hacen otros generadores:

- Su `title`, si puede ser un nombre de tipo (sin espacios): `title: Genre`.
- Si no, un nombre compuesto con el lugar donde se usa:

| Dónde | Nombre |
|---|---|
| Propiedad `genre` de `Book` | `BookGenre` |
| Elementos de un array (`Book.tags`) | `BookTagsInner` |
| Valores de un mapa (`Book.ratings`) | `BookRatingsValue` |
| Cuerpo de la petición de `createBook` | `CreateBookRequest` |
| Respuesta 201 de `createBook` | `CreateBook201Response` |
| Parámetro `format` de `listBooks` | `ListBooksFormatParameter` |
| Payload del evento `bookPublished` | `BookPublishedPayload` |
| Variante de la unión `Cover` con `kind: DIGITAL` | `CoverDigital` (`CoverVariant3` si no tiene valor constante) |
| Elemento compartido de `components` (`responses/NotFound`) | `NotFound` |

Si el nombre compuesto ya existe, se le añade un número (`BookCreateAuthor2`). El estándar
corporativo `inline-schema-name` señala los nombres compuestos, para que cada uno se elija (un
`title` o un esquema en `components.schemas`) o se acepte con una excepción.

## 3. Lo que necesita cada target (`target/<id>`)

`apifirst validate` genera en memoria la librería de cada target de `apifirst.yaml`, como haría
`apifirst generate`, y convierte lo que un generador no puede escribir en un error `target/<id>`,
señalado en el esquema afectado: un nombre de esquema que su lenguaje reserva (`Object` en Java,
`List` en PHP) o un struct de Swift que se contiene a sí mismo. Así se descubre al validar, en la
pull request, y no al generar. Se resuelve en el contrato o cambiando de target.

## 4. Estándares corporativos

Viven en `platform/packages/core/src/standards/rules/` y se versionan con la plataforma. Todos
admiten excepciones.

### Nomenclatura

| Regla | Severidad | Estándar |
|---|---|---|
| `path-kebab-case` | error | Segmentos de ruta en `kebab-case`, parámetros de ruta en `camelCase`, sin barra final |
| `operation-id-camel-case` | error | `operationId` en `camelCase`, en operaciones y eventos (es el nombre del método generado) |
| `event-name` | error | Nombres de evento (las claves de `webhooks`) en minúsculas separadas por puntos, `recurso.accion` (`order.placed`). Opciones `pattern` (otra expresión regular) y `convention` (cómo se describe en los mensajes) |
| `schema-name-pascal-case` | error | Esquemas en `PascalCase` (son los nombres de las clases generadas) |
| `property-name-camel-case` | error | Propiedades en `camelCase` |
| `parameter-name-case` | error | Query y path en `camelCase`; cabeceras en `Hyphenated-Pascal-Case` |
| `enum-value-upper-snake-case` | error | Valores de enumeraciones de texto en `UPPER_SNAKE_CASE` |

### Operaciones

| Regla | Severidad | Estándar |
|---|---|---|
| `operation-single-tag` | error | Exactamente un tag por operación, declarado en la raíz con descripción (el tag agrupa las clases generadas) |
| `operation-summary` | error | Toda operación tiene `summary` |
| `operation-success-response` | error | Hay al menos una respuesta de éxito: 2xx, o 3xx para redirecciones y 304. Cada código puede tener su propio esquema |
| `success-responses-same-schema` | desactivada | Las respuestas de éxito con cuerpo comparten esquema. Para los proyectos que lo quieran: `success-responses-same-schema: error` |
| `redirect-location` | error | Las redirecciones (301, 302, 303, 307 y 308) declaran la cabecera `Location` obligatoria: sin ella no se pueden seguir |
| `not-modified-conditional` | warning | Una operación que responde 304 acepta `If-None-Match` o `If-Modified-Since`, y su 2xx declara `ETag` o `Last-Modified` |
| `operation-error-responses` | error | Se declaran 400 (si hay cuerpo o query), 401 (si hay seguridad), 404 (si hay parámetros de ruta) y 500 o `default` |
| `error-response-problem-json` | error | Los errores usan `application/problem+json` (RFC 9457) y comparten un esquema, se llame como se llame (`Problem`, `ProblemDetails`…): el que usan la mayoría. La opción `schema` fija su nombre |
| `operation-security` | error | Toda operación exige un esquema de seguridad declarado o se declara pública con `security: []`, como define OpenAPI |
| `pagination` | error | Una operación que devuelve una página (objeto con `items` obligatorio) está paginada: por número de página (por defecto) o por cursor. Opciones `style`, `cursorParameter` y `nextCursorProperty` (véase [Paginación](#paginación)) |
| `patch-merge-patch` | error | PATCH usa `application/merge-patch+json` (RFC 7396) con un esquema sin propiedades obligatorias: ausente conserva, `null` borra, un valor reemplaza |

### Paginación

Una operación devuelve una página cuando su respuesta de éxito es un objeto con un array `items`
obligatorio. La regla `pagination` admite dos estilos:

| Estilo | La operación acepta | La página tiene | Cuándo |
|---|---|---|---|
| `offset` (por defecto) | `page` y `size` (enteros, `size` con `maximum`) | `items`, `page`, `size` y `totalItems`, obligatorios | Listas pequeñas o medianas en bases de datos relacionales: se puede saltar a la página N y mostrar el total |
| `cursor` | `cursor` (texto, opcional) y `size` (entero con `maximum`) | `items` obligatorio y `nextCursor` (texto) opcional o `null`: falta en la última página | Bases de datos clave-valor o de documentos (DynamoDB, Cassandra, Firestore) y listas grandes, donde contar el total o saltar a la página N obliga a leer todo lo anterior |

La opción `style` elige el estilo del proyecto: `offset`, `cursor` o `any`, con el que cada
operación usa el que le convenga. Con `offset` o `cursor`, una operación del otro estilo es un
error que dice qué se esperaba. El estilo de cada operación se deduce de sus parámetros (`cursor`
o `page`) y, sin ellos, de la página (si tiene `nextCursor`). `cursorParameter` y
`nextCursorProperty` cambian los nombres del cursor:

```yaml
standards:
  rules:
    pagination:
      options:
        style: cursor                   # offset (por defecto), cursor o any
        cursorParameter: after          # por defecto, cursor
        nextCursorProperty: next        # por defecto, nextCursor
```

```yaml
# Una operación paginada por cursor
parameters:
  - { name: cursor, in: query, schema: { type: string, maxLength: 500 } }
  - { name: size, in: query, schema: { type: integer, minimum: 1, maximum: 100, default: 20 } }
# ...y su página
BookFeed:
  type: object
  required: [items]
  properties:
    items: { type: array, items: { $ref: '#/components/schemas/Book' } }
    nextCursor: { type: string, description: Cursor de la página siguiente; falta en la última. }
```

El cursor es opaco para el cliente: lo devuelve el servidor y el cliente solo lo reenvía.

### Eventos

| Regla | Severidad | Estándar |
|---|---|---|
| `event-summary` | error | Todo evento tiene `summary`, como las operaciones: documenta los métodos generados del manejador y del publicador |

A los esquemas de los payloads se les aplican las mismas reglas que a los de las operaciones.

### Esquemas

| Regla | Severidad | Estándar |
|---|---|---|
| `inline-schema-name` | error | Los objetos, enumeraciones y uniones en línea tienen un nombre elegido: un `title` o un esquema en `components.schemas`. Sin él se generan con un nombre compuesto (véase [Esquemas en línea](#esquemas-en-línea)) |
| `discriminator-mapping` | error | El valor del discriminador de cada variante está declarado: en el `mapping` o como la constante a la que la variante fija la propiedad. Así el valor en el cable no depende del nombre del esquema |
| `pattern-requires-example` | error | Un texto con `pattern` aporta un ejemplo (lo usan la documentación y los tests generados) |
| `request-string-max-length` | warning | Los textos libres aceptados en peticiones declaran `maxLength` |
| `schema-description` | warning | Los esquemas de `components.schemas` tienen descripción (uno en línea se describe donde se usa) |

### Versionado

| Regla | Severidad | Estándar |
|---|---|---|
| `info-version` | error | `info.version` es SemVer y coincide con la última release (la mantiene `apifirst release`) |

## Ajustar las reglas en un proyecto

```yaml
standards:
  rules:
    schema-description: error                      # endurecer
    request-string-max-length: off                 # desactivar
    error-response-problem-json:
      options: { schema: ApiError }                # parametrizar
    operation-summary: { severity: warning }
    event-name:                                    # otra convención de nombres de evento
      options: { pattern: '^[A-Z][A-Za-z]+$', convention: be PascalCase }
```

Los avisos (`warning`) aparecen en el informe pero no hacen fallar la validación.

## Excepciones puntuales

A veces un elemento tiene un formato que no decide quien escribe el contrato (OAuth 2.0, SCIM,
avisos con el formato de un proveedor, endpoints heredados) e incumple alguna regla. En lugar de
desactivarla en todo el proyecto, se declara una excepción para ese elemento, con su motivo, en
`apifirst.yaml`. El contrato no cambia: sigue siendo OpenAPI estándar.

```yaml
standards:
  exceptions:
    - operation: createToken
      rules: [error-response-problem-json]
      reason: Errores con el formato fijado por OAuth 2.0 (RFC 6749, apartado 5.2)
    - schema: TokenResponse
      rules: [property-name-camel-case]
      reason: Nombres de campo fijados por OAuth 2.0 (RFC 6749, apartado 5.1)
```

- **Para qué elemento:** exactamente uno de `operation` (un `operationId`), `path` (vale para todas
  sus operaciones), `schema` (un esquema de `components.schemas` o el nombre con el que se genera
  uno en línea, como `CreateBookRequest`) o `event` (una clave de `webhooks`).
- **Qué silencia:** los hallazgos de esas reglas en ese elemento y dentro de él: las propiedades de
  un esquema, o lo que una operación declara en línea (parámetros, cuerpos, respuestas).
- **No se hereda por `$ref`:** un esquema de `components.schemas` que usa una operación exenta
  necesita su propia excepción. Así un esquema compartido no queda exento por accidente.
- **Solo estándares corporativos**, incluidas las reglas de los módulos (salvo las que declaren
  `exceptions: false`). Las comprobaciones `structure/*`, `model/*` y `target/*` no admiten
  excepciones: señalan lo que el contrato necesita para que se puedan generar las librerías.

Es un error (`config/standards-exception`) una regla desconocida o que no admite excepciones, o un
elemento que el contrato no tiene. Falta de motivo, de reglas o de elemento, o más de un elemento,
hacen inválido `apifirst.yaml`. Una declaración con errores no silencia nada. Una excepción que no
silencia ningún hallazgo da el aviso `unused-standards-exception`, para que no se acumulen las
obsoletas; su severidad se ajusta como la de cualquier regla:

```yaml
standards:
  rules:
    unused-standards-exception: error      # o off
```

`apifirst validate` lista las excepciones con su elemento, su motivo y los hallazgos que silencia,
también en el informe JSON (`exceptions`). `apifirst validate --ignore-exceptions` informa como si
no existieran, para auditorías. Añadir o quitar una excepción no cambia la API: `analyze` no lo
cuenta como cambio de versión. El proyecto de orders incluye un ejemplo: el endpoint de token OAuth
(`POST /oauth/token`).

`apifirst describe` lista todas las reglas activas, incluidas las que aportan los módulos
habilitados (véase [extension.md](extension.md)).
