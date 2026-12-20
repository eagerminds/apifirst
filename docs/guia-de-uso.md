# Guía de uso

## Requisitos

- Docker. Las librerías generadas se prueban y empaquetan con ci-cd en la imagen de su lenguaje y
  versión (`apifirst build`), tanto en CI/CD como en local; no hace falta JDK, Maven, PHP ni
  Python. Las imágenes están en GitHub Packages (`docker login ghcr.io`).
- Para trabajar con un proyecto de contrato no hace falta Node.js: cada uno trae su contenedor
  Node.js LTS (`Dockerfile` y `compose.yaml`), el mismo para el desarrollo en local y para CI/CD.
  Con Node.js 26 o superior instalado, la CLI también funciona en el equipo (el proyecto fija
  `nodejs 26.15.0` en `.tool-versions`).

## Preparar el proyecto

```bash
cd orders-api-contracts
docker compose run --rm node npm install      # la plataforma, con las versiones de package-lock.json
```

Cada comando del proyecto se ejecuta igual, con el prefijo `docker compose run --rm node`
(por ejemplo `docker compose run --rm node npx apifirst validate`). En esta guía se omite.

Los proyectos de contrato dependen de versiones publicadas de la plataforma
(`"@api-first/core": "1.0.0"`), fijadas con `package-lock.json`.

## Crear un proyecto de contrato

```bash
npm create @api-first/api billing-api-contracts
```

Crea el repositorio con `apifirst.yaml`, `package.json`, un contrato de ejemplo que cumple los
estándares, un target por tecnología, el portal de documentación, su contenedor Node.js
(`Dockerfile` y `compose.yaml`) y el pipeline. Desde un checkout de apifirst, para probar la
plataforma sin publicarla: `node api-archetype/bin/create.mjs ../billing-api-contracts --platform
platform`. Opciones en [api-archetype](../api-archetype/README.md).

## Estructura de un proyecto de contrato

```
orders-api-contracts/
├── apifirst.yaml            configuración declarativa del proyecto
├── package.json             plataforma y módulos, con sus versiones
├── Dockerfile               imagen Node.js LTS para desarrollo y CI/CD
├── compose.yaml             ejecuta los comandos en esa imagen, con el proyecto montado y el Docker de la máquina
├── .github/workflows/       pipeline de GitHub Actions del proyecto (projects.yml de eagerminds/ci-cd)
├── openapi/
│   ├── openapi.yaml         raíz: info, seguridad y paths, que apuntan a ficheros
│   ├── paths/               un fichero por ruta
│   └── components/          schemas/, parameters/, responses/: un fichero por componente
├── changes/                 declaraciones de cambio pendientes de release
├── release/                 baseline: contrato y superficies de la última release
├── CHANGELOG.md             lo mantiene `apifirst release`
├── examples/                ejemplos de consumo de las librerías
└── build/                   informes y librerías generadas (no se versiona)
```

El contrato se parte como convenga: cualquier `$ref` a otro fichero del proyecto se resuelve. Un
`$ref` que sale del directorio del proyecto (también a través de un enlace simbólico) es un error, y
los `$ref` a URL no se descargan. Cada fichero
referenciado se convierte en un componente con el nombre del fichero (`schemas/Order.yaml` →
`Order`), salvo que la raíz lo registre con otro nombre en `components`. Dos ficheros distintos
que darían el mismo nombre son un error.

## `apifirst.yaml`

```yaml
apiVersion: apifirst/v1

project:
  name: orders-api                  # nombre lógico del contrato
  contract: openapi/openapi.yaml    # raíz del contrato modular
  initialVersion: 1.0.0             # versión de la primera release (por defecto 1.0.0)
  license: MIT                      # licencia de las librerías generadas (SPDX); sin ella, propietarias

standards:
  rules:                            # ajustes por regla: off | warning | error | { severity, options }
    schema-description: error
    error-response-problem-json: { options: { schema: ApiError } }

modules:                            # paquetes de módulos habilitados (npm o ruta local)
  - "@api-first/java"
  - ./generators/python-client

targets:                            # una librería por target
  - id: java-server
    generator: java-spring-server           # servidor o cliente: lo decide el generador
    language: { name: java, version: "17" } # lenguaje y versión objetivo
    framework: { name: spring-boot, version: "3.5" }
    artifact:                               # nombre, namespace y coordenadas (según el generador)
      groupId: tech.eagerminds.orders
      artifactId: orders-api-server
      package: tech.eagerminds.orders.server
```

- El fichero se valida contra `@api-first/core/schemas/apifirst.schema.json` (la primera línea de
  los ejemplos lo enlaza para tener autocompletado en el editor).
- `artifact` y `options` los valida el generador con su propio esquema.
- La versión del framework admite `"3.5"` (se usa la versión probada del perfil) o una versión
  exacta `"3.4.5"` para fijar el BOM de compilación.
- Dónde se publica cada librería no está en `apifirst.yaml`: lo decide el pipeline (variables
  `CICD_*_PUBLISH`), que la publica con las herramientas de su ecosistema
  ([integración con CI/CD](integracion-ci-cd.md#variables-y-secretos)). La sección `publish` se quitó
  en la 3.0.
- `license` es una expresión SPDX (`Apache-2.0`, `MIT OR Apache-2.0`) y la declaran todas las
  librerías: `license` en `package.json` y `composer.json`, `<licenses>` en el `pom.xml`. Sin ella
  son propietarias (`UNLICENSED`, `proprietary`, sin `<licenses>`). El código generado es de quien
  lo genera: la licencia de apifirst no se le aplica.

`apifirst describe` muestra los módulos, generadores, perfiles y reglas disponibles y el perfil
que resuelve cada target.

## Comandos

Todos aceptan `--project <dir>` (por defecto, el directorio actual) y `--format text|json`.

| Comando | Qué hace | Salida en `build/apifirst/` |
|---|---|---|
| `apifirst validate` | Estructura OpenAPI, construcciones no soportadas y estándares corporativos | `validation-report.json` |
| `apifirst bundle [-o fichero] [--prerelease id] [--version x.y.z]` | Empaqueta el contrato en un único documento (JSON o YAML); con `--prerelease` o `--version`, con la versión de las librerías de la ejecución | `openapi.json` |
| `apifirst analyze [--declare fichero]` | Compara con la última release: cambios, impacto SemVer, política | `compatibility-report.json`, `compatibility-report.md`, `approval.json` |
| `apifirst generate [-t id]... [--kind server\|client] [--prerelease id] [--version x.y.z] [-o dir]` | Genera las librerías en `build/generated/<target>` | `artifacts.json`, `openapi.json` (con la versión) |
| `apifirst build [-t id]... [--kind server\|client] [--jobs n]` | Compila, prueba y empaqueta las librerías generadas, cada una en la imagen Docker de su toolchain | `build-report.json`, `build/<target>.log` |
| `apifirst install [-t id]... [--prerelease id] [--maven-repository dir] [--local-repository dir]` | `generate` (prerelease `dev.local`) + `build` + instalación en `~/.m2` y `~/.apifirst/repository` | los de `generate` y `build` |
| `apifirst release` | Corta la release en el árbol de trabajo | — |
| `apifirst describe` | Módulos, generadores, perfiles, reglas y targets | — |

Códigos de salida: `0` correcto · `1` el contrato no valida o la política de compatibilidad no
pasa · `2` error de uso, configuración o entorno.

## Día a día

### 1. Cambiar el contrato

```bash
npx apifirst validate
```

```
components/schemas/Customer.yaml:23  error  property-name-camel-case  Property "Customer.billing_address" must be camelCase.
Contract is NOT valid: 1 error(s), 0 warning(s).
```

### 2. Analizar el cambio

```bash
npx apifirst analyze
```

```
Compared with release 1.0.0: 15 change(s).
  unclassified http:default-changed:GET /orders query.size
               GET /orders query.size: default value changed from 20 to 25
  non-breaking http:operation-added:POST /orders/{orderId}/cancellation
  ...
Version: 1.0.0 -> 1.1.0 (minor)
Policy: PASS
```

Si hay cambios incompatibles o no clasificables sin declarar, la política falla. Para declararlos:

```bash
npx apifirst analyze --declare changes/2026-11-mi-cambio.yaml   # escribe el esqueleto
```

Se completa el resumen (y la aprobación, si es un cambio incompatible) y se incluye el fichero en
la misma pull request. Mientras conserve los `TODO` del esqueleto, la política no pasa. Detalle en [compatibilidad-y-versionado.md](compatibilidad-y-versionado.md).

### 3. Generar

```bash
npx apifirst generate                          # todas las librerías, con la siguiente versión
npx apifirst generate -t java-client           # solo un target
npx apifirst generate --kind client            # solo clientes
npx apifirst generate --prerelease dev.42      # 1.1.0-SNAPSHOT (Maven), 1.1.0-dev (Composer), 1.1.0-dev.42 (npm)
```

La generación exige que el contrato valide y **nunca sobrescribe** un directorio que no haya
creado ella (lo reconoce por `apifirst-manifest.json`).

### 4. Compilar, probar y empaquetar

```bash
npx apifirst build                             # todas las librerías generadas
npx apifirst build -t java-client -t php-client --jobs 2
```

Cada librería se prueba y se empaqueta con ci-cd (`cicd test` y `cicd package`) en la imagen de su
lenguaje y versión (Java 8 con Java 8, PHP 8.1 con PHP 8.1), la misma que usa el pipeline. Un log por
librería queda en `build/apifirst/build/` y el resumen en `build/apifirst/build-report.json`.

### 5. Probar en local antes de publicar

```bash
npx apifirst install                           # generate --prerelease dev.local + build + instalar
npx apifirst install -t java-client
```

Instala la siguiente versión como prerelease (`1.1.0-SNAPSHOT` en Maven, `1.1.0-dev` en Composer,
`1.1.0-dev.local` en npm y Swift), así que nunca ocupa el lugar de una release:

- **Maven**: en `~/.m2/repository`, como `mvn install`. La aplicación pone esa versión en su
  `pom.xml` y Maven y el IDE la resuelven sin configurar nada.
- **npm, Composer y Swift**: en `~/.apifirst/repository/<ecosistema>/`. Al terminar, el comando
  muestra cómo usar cada una (`npm install <ruta del .tgz>`, un repositorio Composer de tipo
  `artifact`, `.package(path: …)`).

Desde el contenedor del proyecto, `docker compose run --rm node npm run install:local`: monta
`~/.m2` y `~/.apifirst` de la máquina y muestra las rutas como las ve el usuario. Publicar es cosa
de CI/CD. Detalle en [integración con CI/CD](integracion-ci-cd.md#probar-en-local-antes-de-publicar-apifirst-install).

### 6. Publicar una release

```bash
npx apifirst release
```

Con la política en verde: escribe la versión en `info.version`, sustituye la baseline de
`release/`, añade la sección a `CHANGELOG.md` y elimina las declaraciones consumidas. Se confirma y
se etiqueta (`v<versión>`); el pipeline genera las librerías con esa versión, ci-cd las publica
con las herramientas de su ecosistema y el portal de documentación añade la versión.

`info.version` no se edita a mano: una regla comprueba que coincide con la última release.

## Los showcases

[eagerminds/orders-api-contracts](https://github.com/eagerminds/orders-api-contracts) (OpenAPI 3.1,
20 librerías, el portal, escenarios y ejemplos de consumo en cada tecnología) y
[eagerminds/inventory-api-contracts](https://github.com/eagerminds/inventory-api-contracts)
(OpenAPI 3.0, con un módulo local: un generador Python y una regla propia) son proyectos de contrato
completos, cada uno en su repositorio y con el pipeline del archetype. Sus README explican cómo
probar sus escenarios.
