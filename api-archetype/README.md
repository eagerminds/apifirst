# api-archetype — base de un proyecto apifirst

Crea la base de un **proyecto de contrato**: el repositorio Node donde vive el contrato OpenAPI de
una API y desde el que apifirst lo valida, analiza sus cambios y genera las librerías. Se usa una
vez, al empezar la API; a partir de ahí el proyecto es del equipo.

Paquete npm `@api-first/create-api`, sin dependencias en tiempo de ejecución.

## Uso

```bash
npm create @api-first/api orders-api-contracts
```

Desde un checkout de apifirst, para probar la plataforma sin publicarla:

```bash
node api-archetype/bin/create.mjs ../orders-api-contracts --platform platform
```

| Opción | Por defecto | Qué es |
|---|---|---|
| `<directorio>` | — | Dónde crear el proyecto; debe estar vacío o no existir |
| `--name` | el directorio sin `-contracts` | Nombre lógico del contrato, en kebab-case (`orders-api`) |
| `--title` | derivado del nombre (`Orders API`) | Título de la API (`info.title`) |
| `--organization` | `eagerminds` | Organización de las coordenadas: `eagerminds/…`, `eagerminds/…`, `@eagerminds/…`. Si las librerías npm se publican en GitHub Packages, debe ser el propietario del repositorio: solo acepta paquetes con su *scope* |
| `--domain` | `eagerminds.tech` con la organización `eagerminds`; si no, `<organización>.com` | Dominio de la organización; invertido, es el prefijo de las coordenadas y paquetes Java: `tech.eagerminds.…` |
| `--targets` | todos | Librerías a generar, separadas por comas |
| `--initial-version` | `0.1.0` | Versión de la primera release |
| `--license` | ninguna (propietarias) | Licencia de las librerías generadas, como expresión SPDX (`Apache-2.0`, `MIT`); se escribe en `project.license` |
| `--platform` | la versión del archetype | Versión de los paquetes `@api-first/*`, o ruta a un checkout de la plataforma (se enlaza con `file:`). El archetype se publica con la plataforma y con su misma versión |
| `--ci` | `github` | Pipeline: `github` (un workflow de GitHub Actions que llama al workflow reutilizable `eagerminds/ci-cd/.github/workflows/projects.yml@v1`: apifirst genera, ci-cd prueba y publica cada librería y despliega el portal) o `none` (ninguno; el README explica qué ejecutar). El workflow es del proyecto y se puede adaptar |

Targets disponibles, uno por tecnología que genera la plataforma:

| Target | Generador | Perfil inicial |
|---|---|---|
| `java-server` | `java-spring-server` | Java 25 + Spring Boot 4.2 |
| `java-client` | `java-client` | Java 25 |
| `php-server` | `php-server` | PHP 8.5, sin framework |
| `php-client` | `php-client` | PHP 8.5 |
| `hono-server` | `typescript-hono-server` | Hono 4 + TypeScript 7.0 |
| `typescript-client` | `typescript-client` | TypeScript 7.0 para backends (Node.js), sin framework |
| `angular-client` | `typescript-angular-client` | Angular 22 + TypeScript 6.0 |
| `react-client` | `typescript-react-client` | React 19 + TypeScript 7.0 |
| `javascript-client` | `javascript-client` | ECMAScript 2017 (un fichero UMD, sin bundler) |
| `swift-client` | `swift-client` | Swift 6.4 (iOS, macOS y Linux) |
| `docs` | `api-portal` | Portal de documentación: Swagger UI con todas las versiones publicadas del contrato |

Son un punto de partida: versiones, frameworks y coordenadas se cambian después en `apifirst.yaml`.

## Qué crea

```
orders-api-contracts/
├── apifirst.yaml            proyecto, módulos y un target por librería elegida
├── package.json             @api-first/core y los módulos que usan los targets; scripts
├── Dockerfile               imagen Node.js LTS y CLI de Docker, para desarrollo
├── compose.yaml             ejecuta los comandos en esa imagen, con el proyecto, el socket de Docker,
│                            ~/.m2 y ~/.apifirst montados
├── README.md                estructura, día a día, probar en local, CI/CD y primera release
├── .gitignore
├── .dockerignore            la imagen no copia nada del proyecto
├── .gitattributes           finales de línea LF, también en Windows
├── .github/                 con --ci github: workflows/apifirst.yml (llama a projects.yml de ci-cd)
│                            y dependabot.yml
├── changes/                 vacío: declaraciones de cambio
└── openapi/
    ├── openapi.yaml         raíz del contrato (OpenAPI 3.1), seguridad bearer
    ├── paths/               items.yaml, item.yaml
    ├── webhooks/            item-created.yaml: un evento de ejemplo
    └── components/          schemas/, parameters/, responses/
```

El contrato trae un recurso de ejemplo (`Items`: listar con paginación, crear y consultar, y el
evento `item.created`) que
cumple los estándares corporativos sin errores ni avisos, para que el equipo empiece sustituyendo
y no escribiendo desde cero. Recién creado, el proyecto ya valida, genera sus librerías y puede
cortar su primera release.

Solo necesita Docker: `docker compose run --rm node <comando>` ejecuta cualquier comando en la
imagen Node.js LTS del proyecto, con el proyecto montado. El pipeline usa la imagen `node` de ci-cd de
la misma versión mayor (la de `.tool-versions`). Con `--platform <checkout>`, `compose.yaml` monta
también el checkout, en su misma ruta, para que el enlace `file:` funcione dentro.

Las librerías se prueban en local antes de publicarlas, con ci-cd y en las mismas imágenes que en el
pipeline: `npm run build` las prueba y empaqueta (`cicd test` y `cicd package`), y
`npm run install:local` las instala en `~/.m2` y `~/.apifirst/repository` como prerelease
(`-SNAPSHOT`, `-dev`), donde las encuentran las aplicaciones y el IDE. Las imágenes están en GitHub
Packages: hace falta `docker login ghcr.io`.

## Desarrollo

El archetype es un paquete del workspace de la raíz del repositorio. Sus tests usan la plataforma de
ese mismo checkout:

```bash
docker compose run --rm node npm install                 # desde la raíz del repositorio
docker compose run --rm node npm run test:archetype
```

Los tests crean proyectos en un directorio temporal y ejecutan sobre ellos la plataforma real
(`validate`, `describe`, `generate`, `analyze`, `release`). También comprueban las opciones, los
argumentos rechazados y la estructura del workflow.

- `template/`: ficheros que se copian tal cual, con marcadores `{{nombre}}`. El `.gitignore` se
  guarda como `gitignore` porque npm no incluye los `.gitignore` en los paquetes publicados.
- `bin/create.mjs`: opciones, catálogo de targets (`TARGETS`) y los ficheros que dependen de ellos
  (`package.json`, `apifirst.yaml` y `compose.yaml`), los pipelines (`PIPELINES`) y la versión de
  Node.js de la imagen (`NODE_VERSION`). Un test comprueba que es la de `.tool-versions`.
- `template/.github/`: el pipeline de GitHub Actions. No depende de los targets: el manifiesto que
  escribe `apifirst generate` (`build/apifirst/projects.json`) dice a ci-cd qué proyectos hay.

Si la plataforma añade un generador o cambia las versiones recomendadas, se actualiza el catálogo
`TARGETS`; el test de perfiles falla si un target deja de resolverse.
