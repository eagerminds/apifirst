# Arquitectura

## Qué resuelve

Un contrato OpenAPI es la única fuente de verdad de una API. La plataforma lo valida contra los
estándares corporativos, analiza cómo cambia respecto a la última release, calcula la siguiente
versión y genera, para cada tecnología, **librerías** (nunca aplicaciones) que los equipos importan.

Tres piezas, tres ciclos de vida:

| Pieza | Qué es | Quién la mantiene |
|---|---|---|
| **Plataforma** (`platform/`) | Núcleo + módulos de generación corporativos, publicados como paquetes npm versionados | Equipo de plataforma de APIs |
| **Proyecto de contrato** (un repositorio por API, como `eagerminds/orders-api-contracts`) | Contrato modular + `apifirst.yaml` + baseline de la última release | Equipo dueño de la API |
| **CI/CD** ([eagerminds/ci-cd](https://github.com/eagerminds/ci-cd): workflows reutilizables, la action y las imágenes por toolchain) | apifirst valida, analiza y genera, y escribe el manifiesto de proyectos (`projects.json`) y el `.tool-versions` de cada librería. ci-cd comenta el informe, comprueba las aprobaciones, prueba y publica cada librería con las herramientas de su ecosistema y despliega el portal. apifirst llama a ci-cd, nunca al revés | El equipo de plataforma mantiene ci-cd; cada proyecto llama a `projects.yml@v1` desde un workflow de veinte líneas que crea el archetype |

## Un modelo, cuatro consumidores

```
 contrato modular          documento           modelo
 (paths/, schemas/...) ──► empaquetado ──────► normalizado ──┬──► reglas de estándares
        bundle                (un fichero,       (ApiModel)   ├──► diff HTTP vs. baseline
                               refs internas)                 ├──► generadores ──► librerías
                                                              └──► superficie pública ──► diff de código
```

1. **Empaquetado** (`contract/bundle.ts`). Resuelve los `$ref` entre ficheros y eleva cada fichero
   externo a `components` con un **nombre estable** (el registrado en la raíz o el nombre del
   fichero). El resultado es determinista y conserva de qué fichero y línea procede cada nodo.
2. **Validación estructural** contra el JSON Schema oficial de OpenAPI 3.0 / 3.1.
3. **Modelo normalizado** (`model/`). Aquí se resuelven las diferencias de sintaxis entre 3.0 y 3.1
   (`nullable`, límites exclusivos), se fusiona `allOf` y los esquemas con nombre que solo
   renombran un primitivo, un array o un mapa se sustituyen por su tipo. Lo que los generadores no saben representar se rechaza con un error localizado, en vez
   de ignorarse.
4. Sobre ese modelo trabajan las **reglas**, el **análisis de compatibilidad** y los
   **generadores**. Todos ven exactamente la misma API: no puede ocurrir que el diff acepte algo
   que un generador interpreta de otra manera.

Invariante del modelo en el que se apoyan los generadores: *objetos, enumeraciones y uniones solo
existen como esquemas con nombre*; en cualquier otro sitio hay referencias, primitivos, arrays o
mapas. Los nombres de las clases generadas salen de ahí, y por eso son estables.

## Organización modular

```
platform/
├── packages/core            @api-first/core: CLI `apifirst`, API, SDK de módulos y kit de pruebas
│   └── src/
│       ├── contract/        carga, empaquetado y validación estructural
│       ├── model/           modelo normalizado
│       ├── standards/       motor de reglas + estándares corporativos
│       ├── compat/          diff HTTP, superficie de código, declaraciones, SemVer, baseline, release
│       ├── modules/         contrato de módulos, carga y selección de perfiles
│       ├── generate/        ejecución de generadores, manifiestos e índice de artefactos
│       ├── sdk/             ayudas compartidas por los generadores (nombres, muestras, versiones)
│       └── cli/             interfaz de línea de comandos
├── packages/java            @api-first/java: java-spring-server, java-client
├── packages/php             @api-first/php: php-server (nativo, Slim 4, Symfony), php-client
├── packages/api-portal      @api-first/api-portal: api-portal (portal de documentación) y el portal corporativo
├── packages/swift           @api-first/swift: swift-client
└── packages/typescript      @api-first/typescript: typescript-client, typescript-angular-client, typescript-react-client, javascript-client, typescript-hono-server
```

El núcleo **no conoce ningún lenguaje**. Su única dependencia hacia los módulos es el contrato de
`modules/types.ts`:

- un **paquete de módulos** exporta `{ apiVersion, generators, rules }`;
- un **generador** declara `id`, `kind` (server, client o docs), `language`, sus **perfiles** y los
  JSON Schema de sus coordenadas y opciones, e implementa `generate(context)`;
- un **perfil** declara el rango de versiones del lenguaje y del framework que cubre y los ajustes
  que el generador necesita (flags de capacidades, versiones fijadas).

El núcleo elige el perfil a partir de `language.version` y `framework.version` del target; si
ninguno encaja, falla listando las combinaciones admitidas. Añadir un lenguaje, un framework o un
perfil es publicar o modificar un paquete de módulos: `inventory-api-contracts` lo demuestra con
un generador de Python y una regla propia que viven en su repositorio.

Un generador cuyo resultado no depende de una versión del lenguaje que elija el proyecto (el portal
de documentación, que se construye con el Node.js de la plataforma) declara `languageVersion`, y sus
targets pueden omitir `language` y `artifact`.

Durante la generación, cada generador declara además la **superficie pública** de su librería
(`context.symbol(clave, firma)`) y describe el artefacto para CI/CD (`context.artifact(...)`):
ecosistema, coordenadas, versión, toolchain y variables de ci-cd. El núcleo guarda la superficie de
cada release y la compara con la actual para detectar cambios incompatibles de código. Con la
toolchain escribe el `.tool-versions` de la librería, y con todos los artefactos, el manifiesto que
lee ci-cd.

**Construir no es cosa de los generadores.** Un módulo no dice qué imagen usar ni qué comandos
ejecutar: ci-cd prueba, empaqueta y publica cada librería con las herramientas estándar de su
ecosistema (`mvn verify`, `npm test`, `composer`, `swift test`), en la imagen que corresponde a su
`.tool-versions`. `apifirst build` e `install` son envoltorios que ejecutan esas mismas operaciones
de ci-cd (`cicd test`, `package`, `install`) en las mismas imágenes, para probar en local lo que
hará el pipeline.

## Perfiles: adaptar el código a cada versión

| Generador | Perfiles | Qué cambia entre perfiles |
|---|---|---|
| `java-spring-server` | `spring-boot-2` (Java 8–21), `spring-boot-3` y `spring-boot-4` (Java 17–25) | `javax.*` frente a `jakarta.*`; Jackson 2 frente a 3 (solo en tests: los DTO usan únicamente anotaciones); interfaces `sealed` desde Java 17 |
| `java-client` | `java8-apache-httpclient` (Java 8–10), `java11-jdk-httpclient` (Java 11–25) | Transporte: Java 8 no tiene `java.net.http` y `HttpURLConnection` no envía PATCH, así que usa Apache HttpClient 5; desde Java 11, cero dependencias HTTP |
| `php-server` | `php74-*` y `php81-*` × nativo, Slim 4, Symfony 5.4 / 6.4 / 7 / 8 | Enumeraciones nativas, `mixed` y `jsonSerialize(): mixed` desde PHP 8.1; adaptador de framework; versión de PHPUnit |
| `php-client` | `php74-psr18`, `php81-psr18` | Igual que el servidor, sin framework |
| `typescript-client` | `fetch` (TypeScript 5.5–7.1, Node.js 22+) | Un solo perfil: solo usa la API `fetch` estándar |
| `typescript-angular-client` | `angular19` … `angular22` | Cada major de Angular solo compila con un rango de TypeScript; toolchain fijada por perfil |
| `typescript-react-client` | `react18`, `react19` | El contexto como proveedor (React 19) frente a `Context.Provider` |
| `typescript-hono-server` | `hono4` (TypeScript 5.5–7.1) | Un solo perfil: la API de Hono usada es estable en toda la versión 4 |
| `javascript-client` | `es2017` (ECMAScript 2017 o posterior) | Un solo perfil: la librería se escribe en ECMAScript 2017, que entienden todas las ediciones posteriores |
| `api-portal` | `swagger-ui5` (Node.js 26) | Un solo perfil: Swagger UI 5 (`swagger-ui-dist` fijado con su lockfile); el target no indica `language`, toma el Node.js de la plataforma |

Las combinaciones imposibles se rechazan antes de generar: Symfony 7 con PHP 8.1, Spring Boot 3
con Java 8 o Angular 22 con TypeScript 5.9 no tienen perfil.

## Decisiones principales

**Generadores propios sobre un modelo común, en lugar de envolver OpenAPI Generator.** Los
requisitos piden cosas que sus plantillas no dan sin reescribirlas: PHP nativo con metadatos de
rutas, semántica idéntica de ausente/null/valor en siete tecnologías, código adaptado de Java 8 a
25 y, sobre todo, análisis de compatibilidad del *código generado*. Con generadores propios la
superficie pública sale de las mismas funciones que escriben el código, la toolchain no necesita
JVM y un cambio de plantilla es TypeScript tipado contra el modelo. El coste —mantener las
plantillas— se acota porque cada generador es pequeño y comparte el modelo, el SDK y los tests de
contrato. Nada impide que un módulo envuelva OpenAPI Generator: el contrato de módulos no lo sabe.

**Diff propio en dos capas.** La capa HTTP es estructural y dirigida por el sentido del dato
(peticiones contravariantes, respuestas covariantes). La capa de código compara la superficie que
declara cada generador, así que es específica de cada lenguaje: pasar de `int32` a `int64` rompe
Java (`Integer` → `Long`) pero no TypeScript ni PHP. Renombrar un `operationId` o un esquema no
cambia nada en HTTP y lo rompe todo en código; solo la segunda capa lo ve.

**Baseline versionada en el repositorio, no historial de git.** `release/` guarda el contrato
empaquetado y las superficies de la última release. El análisis no depende del proveedor de git,
de clones superficiales ni de etiquetas, y por construcción no acumula incrementos: la siguiente
versión es `última release + mayor impacto desde entonces`, se integren una o veinte PR.

**El portal de documentación sí lee las etiquetas.** El generador `api-portal` muestra todas las
versiones publicadas del contrato, y esas son las etiquetas `v<semver>` del repositorio:
`context.releases()` lee el árbol de cada etiqueta con git (`git ls-tree` y `git cat-file`, nunca el
directorio de trabajo), empaqueta su contrato como el actual y deja fuera la etiqueta cuyo contrato
declara otra `info.version` (la release de otro proyecto del mismo repositorio). No depende de
GitHub Releases ni de ningún registro; sin git o sin etiquetas, el portal tiene solo la versión de la
ejecución. Solo lo pide quien lo necesita: el resto de generadores y el análisis no leen git.

**Una versión por contrato.** Todas las librerías de un proyecto comparten versión, que es la del
contrato. Es lo que los consumidores esperan (`orders-api 1.4.0` en Maven, Composer y npm) y evita
N líneas de versión por proyecto. Contrapartida asumida: un cambio incompatible en un solo
generador sube la versión de todas.

**DTO mutables con setters fluidos; no `record` de Java ni constructores posicionales.** Añadir
una propiedad opcional es un cambio MINOR del contrato; con `record` cambiaría el constructor
canónico y sería incompatible para quien lo use. Lo mismo vale para los parámetros de query y
cabecera: viajan en un objeto `<OperationId>Params`, de modo que añadir uno opcional nunca cambia
una firma.

**Ausente / null / valor sin dependencias.** Las propiedades opcionales y anulables llevan una
marca de presencia (`hasX()`, `unsetX()`); en Java se serializan con una vista `@JsonAnyGetter`.
Solo se usan anotaciones de Jackson, por lo que los mismos DTO funcionan con Jackson 2 y 3 y con
Spring Boot 2, 3 y 4 sin módulos adicionales.

**Controladores neutrales en PHP.** Un `ApiRequest`/`ApiResponse` propios y un `Dispatcher`
contienen toda la lógica; nativo, Slim y Symfony son puentes de pocas líneas. Los tres comparten
los mismos tests de contrato a través de un arnés por framework.

**Tests generados con muestras del contrato.** Cada librería incluye tests que construyen
peticiones y respuestas a partir de valores de ejemplo derivados del contrato (`sdk/samples.ts`).
Así, todas las librerías de todos los lenguajes se comprueban contra los mismos datos en el
cable, y un contrato nuevo tiene tests desde el primer día.

**TypeScript sobre Node, con dependencias mínimas.** El núcleo depende de cuatro paquetes (`yaml`,
`ajv`, `semver` y el validador de esquemas OpenAPI); los tests usan el runner de Node. Todas las
versiones están fijadas.

## Reproducibilidad

- Sin marcas de tiempo ni datos del entorno en lo generado; orden de ficheros y claves estable.
- Cada librería lleva `apifirst-manifest.json` con el hash de cada fichero y un digest global:
  dos generaciones con las mismas entradas dan el mismo digest (hay tests que lo comprueban).
- Versiones fijadas de herramientas en la plataforma y de plugins y dependencias de desarrollo en
  las librerías; los JAR usan `project.build.outputTimestamp` fijo.
