# apifirst — plataforma corporativa OpenAPI contract-first

Plataforma para trabajar **primero el contrato**: valida contratos OpenAPI modulares contra los
estándares corporativos, detecta cambios incompatibles (en HTTP y en el código generado), calcula
la siguiente versión SemVer y genera librerías de servidor y de cliente para Java, PHP, TypeScript
(Hono, Angular, React), JavaScript y Swift. Es independiente del proveedor de git, de CI/CD y de la nube.

## Qué hay en este workspace

Es el repositorio `eagerminds/apifirst`: un workspace npm con la plataforma y los archetypes, que se
publican juntos y con la misma versión. Los showcases son proyectos de contrato en repositorios
propios, como los de cualquier API:
[eagerminds/orders-api-contracts](https://github.com/eagerminds/orders-api-contracts) y
[eagerminds/inventory-api-contracts](https://github.com/eagerminds/inventory-api-contracts).

| Directorio | Qué es |
|---|---|
| [`platform/`](platform/) | La plataforma: núcleo (`@api-first/core`, CLI `apifirst`) y módulos de generación (`@api-first/java`, `@api-first/php`, `@api-first/api-portal`, `@api-first/swift`, `@api-first/typescript`) |
| [`api-archetype/`](api-archetype/) | `@api-first/create-api`: crea la base de un proyecto de contrato nuevo (configuración, contrato de ejemplo que cumple los estándares, scripts y pipeline) |
| [`api-portal-archetype/`](api-portal-archetype/) | `@api-first/create-api-portal`: crea un portal corporativo de APIs (Swagger UI con las APIs de los portales publicados que lista su `portal.yaml`), sin portales ni despliegue |
| [`.github/workflows/`](.github/workflows/) | CI/CD de apifirst con los workflows reutilizables de [eagerminds/ci-cd](https://github.com/eagerminds/ci-cd): tests, un proyecto de contrato de prueba y la release a npm |
| [`scripts/`](scripts/) | `package-test.mjs`: prueba los paquetes publicables como los instala un usuario |
| [`docs/`](docs/) | Documentación |

## Funcionalidades

| Requisito | Cómo se cubre |
|---|---|
| Contratos OpenAPI modulares | Un fichero por ruta, esquema, parámetro o respuesta; empaquetado determinista con nombres estables |
| Validación y estándares | Estructura OpenAPI 3.0/3.1, construcciones soportadas y 24 reglas corporativas configurables, con fichero y línea |
| Cambios incompatibles | Capa HTTP (por sentido del dato) y capa de código (superficie pública de cada librería, por lenguaje) |
| Impacto SemVer | Calculado contra la última release; sin incrementos acumulados; versiones 0.x |
| Declaraciones y aprobación | Ficheros en `changes/`; los cambios incompatibles exigen declaración y aprobación registrada |
| Eventos | Los `webhooks` de OpenAPI 3.1: tipos, catálogo, manejador y despachador que valida en todas las librerías, y publicador en los servidores; independientes del transporte y con su análisis de compatibilidad |
| Generación Server y Client | Spring Boot 2/3/4, cliente Java 8–25, PHP nativo/Slim 4/Symfony, cliente PHP (PSR-18), Hono, Angular, React, cliente JavaScript (un fichero UMD, sin bundler), cliente Swift 6 (iOS, macOS, Linux) |
| Configuración declarativa | `apifirst.yaml`: lenguaje y versión, framework y versión, generador, módulos y coordenadas |
| Módulos reutilizables y versionados | Paquetes npm con generadores, perfiles y reglas; el núcleo no conoce ningún lenguaje |
| Construir y probar | `apifirst build`: cada librería con ci-cd, en la imagen de su lenguaje y versión, igual en local y en CI/CD |
| Probar en local antes de publicar | `apifirst install`: prerelease `dev.local` en `~/.m2` y `~/.apifirst/repository`, lista para una aplicación y su IDE |
| Portal de documentación | Target `docs` (generador `api-portal` de `@api-first/api-portal`): Swagger UI con todas las versiones publicadas del contrato, un frontend que ci-cd despliega (GitHub Pages, S3 + CloudFront); y un portal corporativo que reúne en el navegador los portales publicados de varias APIs ([los portales de APIs](docs/portal-de-apis.md)) |
| Publicación | Con [eagerminds/ci-cd](https://github.com/eagerminds/ci-cd): cada librería generada es un proyecto Maven, npm, Composer o SwiftPM normal que ci-cd prueba y publica en el destino de su ecosistema (GitHub Packages, npmjs, CodeArtifact, S3) |
| Ejecución local y CI/CD | CLI con códigos de salida e informes JSON estables (`projects.json`, `approval.json`); el archetype crea un pipeline de veinte líneas que llama al workflow reutilizable `projects.yml` de ci-cd |

## Inicio rápido

Requisitos: **Docker**. Todo lo que construye o prueba se ejecuta en contenedores (Node LTS 26 y las
imágenes de ci-cd de cada lenguaje y versión), igual en local que en CI/CD. Para usar la CLI fuera de
Docker: Node.js 26 o superior (el workspace fija 26.15.0 en `.tool-versions`).

```bash
docker compose run --rm node npm install
docker compose run --rm node npm test          # compila, tests de la plataforma y del archetype, y de los paquetes
```

Empezar una API nueva (detalle en [api-archetype](api-archetype/README.md)):

```bash
npm create @api-first/api billing-api-contracts       # con los paquetes publicados
node api-archetype/bin/create.mjs ../billing-api-contracts --platform platform   # con este checkout
```

Cada proyecto de contrato trae su contenedor Node.js (`Dockerfile` y `compose.yaml`), el mismo para
el desarrollo en local y para CI/CD:

```bash
cd ../billing-api-contracts
docker compose run --rm node npm install
docker compose run --rm node npx apifirst validate    # estándares corporativos
docker compose run --rm node npx apifirst generate    # librerías y portal (docs) en build/generated/
docker compose run --rm node npm run build            # apifirst build: cada librería con ci-cd, en su imagen
docker compose run --rm node npm run install:local    # apifirst install: ~/.m2 y ~/.apifirst/repository
```

`build` e `install` usan las imágenes de ci-cd (`ghcr.io/eagerminds/cicd-*`): hace falta
`docker login ghcr.io` con acceso a los paquetes de eagerminds.

## Tecnologías generadas

| Tecnología | API Server | API Client | Perfiles |
|---|---|---|---|
| Java | Spring Boot 2.7 · 3.x · 4.x | Cliente HTTP (JDK 11+ o Apache HttpClient en Java 8) | Java 8 – 25 |
| PHP | Nativo · Slim 4 · Symfony 5.4 / 6.4 / 7 / 8 | Cliente HTTP sobre PSR-18 | PHP 7.4 – 8.5 |
| Angular | — | Servicios sobre `HttpClient` (Angular Package Format) | Angular 19 – 22 |
| TypeScript | Hono 4 | Cliente `fetch` para backends (Node.js), sin dependencias | TypeScript 5.5 – 7.1 |
| React | — | Cliente `fetch` + hooks | React 18 – 19 |
| JavaScript | — | Cliente `fetch` en un fichero UMD sin dependencias (`<script>`, Cordova, CommonJS, AMD) con su `.d.ts` | ECMAScript 2017+ |

Todo se entrega como **librerías importables** con sus tests, su configuración de construcción y
sus metadatos de versión. Detalle en [docs/librerias-generadas.md](docs/librerias-generadas.md).

## Estado de la verificación

Resultados obtenidos en este entorno (detalle y lo no ejecutado en
[docs/limitaciones.md](docs/limitaciones.md)):

| Qué | Resultado |
|---|---|
| Tests de la plataforma (`npm run test:platform`) | 260 correctos |
| Tests de los archetypes (`npm run test:archetype`), con los pipelines `github` y `none` | 15 de `api-archetype` y 4 de `api-portal-archetype`, correctos |
| Paquetes publicables (`npm run test:packages`): un proyecto nuevo y un portal nuevo instalados desde los tarballs | el proyecto valida y genera 11 (con la versión, el `.tool-versions` y el manifiesto que lee ci-cd); el portal corporativo, con dos portales publicados en su `portal.yaml`, pasa `npm test` |
| Ídem con `APIFIRST_DOCKER_TESTS=1`: `apifirst build` e `install` con las imágenes de ci-cd | Java, PHP, React y el portal construidos; instalados en repositorios locales |
| CI de apifirst en GitHub Actions: `project.yml` del workspace y `projects.yml` de un proyecto creado con el archetype (11 librerías, cada una en su imagen) | ver la pestaña Actions |

## Documentación

| Documento | Contenido |
|---|---|
| [Arquitectura](docs/arquitectura.md) | Modelo único, organización modular, perfiles y decisiones técnicas |
| [Primeros pasos](docs/primeros-pasos.md) | De un repositorio vacío a la primera librería publicada y consumida |
| [Guía de uso](docs/guia-de-uso.md) | Estructura de un proyecto, `apifirst.yaml`, comandos y flujo de trabajo |
| [Estándares](docs/estandares.md) | Catálogo de reglas corporativas y restricciones del contrato |
| [Compatibilidad y versionado](docs/compatibilidad-y-versionado.md) | Clasificación de cambios, SemVer, declaraciones y aprobación |
| [Librerías generadas](docs/librerias-generadas.md) | Qué contiene cada librería y cómo se consume |
| [Integración CI/CD](docs/integracion-ci-cd.md) | El pipeline con eagerminds/ci-cd: librerías, aprobaciones y portal; construir e instalar en local; release de apifirst |
| [Los portales de APIs](docs/portal-de-apis.md) | El portal de una API y el portal corporativo que reúne los portales publicados de varias APIs |
| [Extender la plataforma](docs/extension.md) | Crear módulos, generadores, perfiles y reglas |
| [Limitaciones](docs/limitaciones.md) | Qué no está soportado y qué no se ha podido verificar aquí |
| [Piloto](docs/piloto.md) | Qué comprobar con un equipo y una API reales antes de abrirlo a todos |
| [Seguridad](SECURITY.md) | Cómo informar de una vulnerabilidad y qué cubre la plataforma |
| [Changelog](CHANGELOG.md) | Versiones de apifirst |

## Licencia

apifirst es software libre de Eager Minds, con licencia
[Apache License 2.0](LICENSE) (véase también [NOTICE](NOTICE)).

El código que apifirst genera a partir de un contrato no queda sujeto a esa licencia: es de quien
lo genera, que elige su licencia con `project.license` en `apifirst.yaml` (por ejemplo,
`license: MIT`). Sin ella, las librerías se declaran propietarias.
