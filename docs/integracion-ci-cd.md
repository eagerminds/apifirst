# Integración con CI/CD

apifirst valida el contrato, analiza su compatibilidad y genera las librerías y el portal de
documentación. Todo lo demás es del CI/CD corporativo,
[eagerminds/ci-cd](https://github.com/eagerminds/ci-cd). Cada librería generada es un proyecto Maven,
npm, Composer o SwiftPM normal. ci-cd la prueba, la empaqueta y la publica con las herramientas de su
ecosistema, en la imagen de su toolchain. El portal es un frontend Node.js que ci-cd construye y
despliega como cualquier sitio estático. apifirst llama a ci-cd, nunca al revés: ci-cd no sabe nada de
apifirst.

| Responsabilidad | apifirst | ci-cd |
|---|---|---|
| Validar el contrato y los estándares | ✔ (`apifirst analyze`, `validate`) | lo ejecuta en cada pull request |
| Detectar cambios, calcular la versión, evaluar la política | ✔ | bloquea la pull request |
| Comentar el informe en la pull request | escribe `compatibility-report.md` | `projects.yml` (`cicd pr comment`) |
| Comprobar las aprobaciones que piden los cambios | escribe `approval.json` | `projects.yml` (`cicd pr approvals`) |
| Generar las librerías y el portal, con la versión de la ejecución | ✔ (`apifirst generate --prerelease`) | |
| Elegir la imagen de cada librería | escribe su `.tool-versions` | `image: auto` |
| Probar, empaquetar y publicar cada librería | escribe el manifiesto `projects.json` | `projects.yml` → `project.yml` (`cicd test`, `package`, `publish`) |
| Decidir dónde se publica cada ecosistema | | variables `CICD_PUBLISH_<ECOSISTEMA>` |
| Desplegar el portal | | `cicd deploy` (`github-pages`, `s3`…) |
| Probar e instalar en local antes de publicar | `apifirst build`, `install` | las mismas imágenes y operaciones (`cicd test`, `package`, `install`) |

El archetype crea el pipeline de GitHub Actions (`--ci github`, por defecto): unas veinte líneas que
llaman al workflow reutilizable `projects.yml` de ci-cd. Es del proyecto y se puede adaptar. Con
`--ci none`, el proyecto no trae pipeline ([otro CI](#otro-ci)).

## Interfaz estable

### Comandos y códigos de salida

```
apifirst validate | bundle | analyze | generate | build | install | release | describe   [--project <dir>] [--format json]
```

`0` correcto · `1` el contrato no valida o la política falla · `2` error de uso, configuración o
entorno. Con `--format json`, la salida estándar es el mismo documento que se escribe en disco.
`apifirst ci` y `apifirst publish` se quitaron en la 3.0 (salen con `2` y lo explican).

### Informes (`<proyecto>/build/apifirst/`)

Todos llevan `schemaVersion`; un cambio incompatible de formato lo incrementará.

**`validation-report.json`**

```json
{
  "schemaVersion": 1,
  "project": "orders-api",
  "contract": { "openapi": "3.1.0", "title": "Orders API", "version": "1.0.0", "digest": "sha256:…", "files": ["openapi.yaml", "…"] },
  "valid": false,
  "summary": { "errors": 1, "warnings": 0 },
  "findings": [
    { "rule": "property-name-camel-case", "severity": "error", "message": "…", "pointer": "/components/schemas/Customer/properties/billing_address", "file": "components/schemas/Customer.yaml", "line": 23 }
  ]
}
```

**`compatibility-report.json`** (y `compatibility-report.md`, listo para un comentario de PR)

```json
{
  "schemaVersion": 1,
  "project": "orders-api",
  "baseline": { "version": "1.0.0", "contractDigest": "sha256:…" },
  "contract": { "digest": "sha256:…", "changed": true },
  "changes": [
    { "id": "http:operation-added:POST /orders/{orderId}/cancellation", "layer": "http", "rule": "operation-added", "level": "non-breaking", "impact": "minor", "subject": "…", "message": "…", "declaredBy": [] },
    { "id": "code:symbol-added:api:Orders.cancelOrder", "layer": "code", "level": "non-breaking", "impact": "minor", "targets": ["java-client", "…"], "declaredBy": [] }
  ],
  "summary": { "breaking": 0, "non-breaking": 13, "patch": 0, "unclassified": 2 },
  "declarations": [ { "file": "changes/2026-11-default-page-size.yaml", "impact": "minor", "applies": true, "approved": false, "approvedBy": [], "coveredChanges": 2 } ],
  "version": { "previous": "1.0.0", "next": "1.1.0", "bump": "minor", "detected": "minor", "declared": "minor" },
  "policy": {
    "status": "pass",
    "violations": [],
    "warnings": [],
    "approval": { "required": false, "reasons": [], "approvedBy": [], "tickets": [] }
  }
}
```

`version.bump` es `initial` antes de la primera release y `none` si nada ha cambiado desde la
última (no hay nada que publicar).

**`projects.json`**: el traspaso a CI/CD. Es el manifiesto del workflow reutilizable `projects.yml` de
ci-cd, con una entrada por librería generada:

```json
{
  "projects": [
    { "name": "java-server", "dir": "build/generated/java-server", "version": "1.1.0-SNAPSHOT" },
    { "name": "angular-client", "dir": "build/generated/angular-client", "version": "1.1.0-dev.42", "env": { "CICD_PACKAGE_KIND": "library", "CICD_NODE_PUBLISH_DIR": "dist" } },
    { "name": "docs", "dir": "build/generated/docs", "version": "1.1.0-dev.42", "publish": false }
  ]
}
```

- `dir` es relativo a la raíz del repositorio git, aunque el proyecto esté en un subdirectorio.
- `version` va en la sintaxis del ecosistema, la misma que escribe el descriptor de la librería
  (`pom.xml`, `package.json`, `composer.json`, `VERSION`). ci-cd publica exactamente esa
  (`CICD_VERSION`).
- `env` son las variables de ci-cd que la librería necesita.
- El portal (`kind: docs`) lleva `publish: false`: se despliega, no se publica.

**`artifacts.json`**: el índice de las librerías generadas, para `build`, `install` y `describe`. Por
librería: `target`, `kind`, `path`, lenguaje y framework, generador y perfil, `ecosystem`,
`coordinates`, `version`, `toolchain`, `env` y `digest`, que identifica el contenido generado.

**`.tool-versions` de cada librería** (formato asdf/mise): su toolchain, por ejemplo `java 25`,
`php 8.5`, `nodejs 26.15.0` o `swift 6.4`. Con él, ci-cd elige la imagen (`image: auto`) y asdf o mise
instalan la misma versión en la máquina de quien la abre.

**`build-report.json`**: lo escribe `apifirst build`. Por librería: estado (`passed` o `failed`),
segundos, imagen de ci-cd, log (`build/apifirst/build/<target>.log`) y paquetes.

**`openapi.json`**: el contrato empaquetado con la versión de los artefactos, el mismo que llevan las
librerías de servidor. `apifirst bundle --prerelease <id>` (o `--version`) escribe ese mismo contrato
sin generar las librerías.

**`approval.json`**: lo escribe `apifirst analyze`. Contiene las aprobaciones que piden las
declaraciones de los cambios, en el formato de `cicd pr approvals --require-file`:

```json
{ "required": true, "approvers": ["eagerminds/api-governance", "alice"], "reason": "2 change(s) of orders-api need an approval (tickets: GOV-12)." }
```

Cada aprobador es un usuario de GitHub o un equipo (`organización/equipo`). Sin aprobadores (la
declaración solo registra un ticket), basta con cualquier aprobación. Con `required: false` no se
comprueba nada.

### Versiones por ecosistema

`apifirst generate` usa `version.next` del análisis. `--prerelease <id>` añade el identificador, y
cada generador lo escribe como pide su ecosistema:

| `--prerelease` | Maven | Composer | npm y Swift |
|---|---|---|---|
| (ninguno) | `1.1.0` | `1.1.0` | `1.1.0` |
| `dev.42` | `1.1.0-SNAPSHOT` | `1.1.0-dev` | `1.1.0-dev.42` |
| `dev.local` (`apifirst install`) | `1.1.0-SNAPSHOT` | `1.1.0-dev` | `1.1.0-dev.local` |
| `rc.1` | `1.1.0-rc.1` | `1.1.0-RC1` | `1.1.0-rc.1` |

`--version x.y.z` sustituye la versión base si CI/CD necesita imponerla. La librería Swift lleva su
versión en `VERSION`, porque SwiftPM no tiene campo de versión.

## El pipeline de GitHub Actions

`.github/workflows/apifirst.yml` se ejecuta en cada pull request (y al aprobarla), en la rama
principal y en las etiquetas `v<versión>`. Es una llamada a
`eagerminds/ci-cd/.github/workflows/projects.yml@v1`:

```yaml
jobs:
  pipeline:
    uses: eagerminds/ci-cd/.github/workflows/projects.yml@v1
    with:
      prepare: >-
        npm ci && npm run check &&
        npx apifirst generate ${{ github.ref_type != 'tag' && format('--prerelease dev.{0}', github.run_number) || '' }}
      manifest: build/apifirst/projects.json
      pr-comment-file: build/apifirst/compatibility-report.md
      approvals-file: build/apifirst/approval.json
      deploy: ${{ vars.APIFIRST_DEPLOY }}
      deploy-environment: api-docs
    secrets: inherit
```

| Job de `projects.yml` | Qué hace | Cuándo |
|---|---|---|
| `prepare` | `prepare` en la imagen de `node` del proyecto: `apifirst analyze` y `generate`. Comenta el informe en la pull request (también si el análisis falla) y comprueba las aprobaciones de `approval.json` | siempre; el comentario y las aprobaciones, en la pull request |
| un job por librería (`project.yml`) | `cicd test` y `cicd package` en la imagen de su `.tool-versions` (`java:25`, `node:26`, `php:8.5`, `swift:6.4`…); `cicd publish` al destino de su ecosistema; `cicd deploy` del portal | siempre; la publicación y el despliegue, en la rama principal y en las etiquetas |

En una etiqueta no hay `--prerelease`: las librerías llevan la versión de la release, y ci-cd
comprueba que es la de la etiqueta. Fuera de las etiquetas, la versión es
`<siguiente>-dev.<ejecución>`. Una review de la pull request (`pull_request_review`) solo vuelve a
comprobar las aprobaciones.

### Variables y secretos

Todo es opcional. Sin configurar nada, las librerías Maven y npm se publican en GitHub Packages del
repositorio, y el portal se construye pero no se despliega. Las variables pueden ser de la
organización o del repositorio:

| Variable | Uso |
|---|---|
| `CICD_PUBLISH_MAVEN`, `CICD_PUBLISH_NPM` | destino de `cicd publish` con sus opciones (por defecto `github`): `codeartifact`, `npmjs`, `none`… |
| `CICD_PUBLISH_COMPOSER` | p. ej. `s3 --bucket <bucket> --composer-url <url>` o `codeartifact`; sin ella no se publican (GitHub Packages no aloja Composer) |
| `CICD_PUBLISH_SWIFT` | `codeartifact` (registro Swift); sin ella no se publican |
| `CICD_CODEARTIFACT_DOMAIN`, `CICD_CODEARTIFACT_PUBLISH_REPOSITORY` | dominio y repositorio de CodeArtifact |
| `APIFIRST_DEPLOY` | dónde se despliega el portal, una línea `docs: <destino de cicd deploy>`: `docs: github-pages`, `docs: s3 --bucket <bucket> --prefix orders-api --distribution-id <id>`… |
| `CICD_AWS_ROLE_ARN`, `CICD_BUILD_ROLE_ARN`, `CICD_AWS_REGION` | roles de IAM que se asumen con OIDC (CodeArtifact, S3, CloudFront…) |

| Secreto | Uso |
|---|---|
| `CICD_APPROVALS_TOKEN` | token con `read:org` para que un equipo apruebe a través de cualquiera de sus miembros |
| `NPM_TOKEN` | publicar en npmjs |

El despliegue del portal usa el environment `api-docs`, donde van sus reglas de protección. Las
opciones de cada destino están en la documentación de ci-cd (`docs/configuracion.md` y
`docs/operaciones.md`).

### Aprobaciones

Una declaración `major` registra quién la aprueba (`approval.approvedBy`, usuarios o equipos
`organización/equipo`) o un ticket. `apifirst analyze` los reúne en `approval.json`, y
`cicd pr approvals` comprueba la última review de cada usuario. Cada usuario debe aprobar en persona,
y cada equipo, a través de alguno de sus miembros (con `CICD_APPROVALS_TOKEN`). Aprobar vuelve a lanzar
la comprobación.

## El portal de documentación

El target `docs` (generador `api-portal` de `@api-first/api-portal`) genera un proyecto frontend
Node.js con Swagger UI. Lleva todas las versiones publicadas del contrato: las etiquetas `v*` del
repositorio, leídas con git, por eso `projects.yml` hace checkout con todo el historial. Lleva también
`latest` (la release más alta) y `dev` (la ejecución, si no es una release). ci-cd lo prueba, construye
el sitio estático (`npm run build` → `dist/`) y lo despliega según `APIFIRST_DEPLOY`. Cada despliegue
lleva el sitio entero:

| Destino | Qué hace ci-cd |
|---|---|
| `github-pages` | publica el sitio en GitHub Pages (en repositorios privados, Pages es público salvo en GitHub Enterprise Cloud) |
| `s3` | sincroniza el bucket (con `--prefix`, varias APIs en uno) e invalida CloudFront |

Un portal común con los contratos de varias APIs usa la misma UI y el mismo `catalog.json`: ver
[el portal de APIs](portal-de-apis.md).

## Construir y probar en local: `apifirst build`

```bash
docker compose run --rm node npx apifirst generate
docker compose run --rm node npx apifirst build --jobs 3        # o -t <target>, --kind client
```

Cada librería se prueba y se empaqueta con ci-cd (`cicd test` y `cicd package`), en la misma imagen
que en CI/CD: `ghcr.io/eagerminds/cicd-<tecnología>:<toolchain>-1`, elegida por su `.tool-versions`.
Una librería Java 8 se prueba con Java 8 y una PHP 8.1 con PHP 8.1. Las imágenes están en GitHub
Packages: hace falta `docker login ghcr.io` con un token que pueda leer los paquetes de eagerminds.

- `APIFIRST_CICD_VERSION` elige la versión de las imágenes: `1` por defecto, la última 1.x de ci-cd;
  también `1.1.1` o `dev`. `APIFIRST_CICD_REGISTRY` elige el registro (por defecto,
  `ghcr.io/eagerminds`).
- La librería entra en el contenedor con `docker cp`, sin montar directorios, y solo vuelven sus
  paquetes (`.cicd/artifacts/`). Así funciona igual desde el contenedor del proyecto, en un runner de
  CI y con Docker-in-Docker.
- Las cachés de dependencias (Maven, npm, Composer, SwiftPM…) se guardan en volúmenes de Docker
  (`apifirst-cache-*`).
- Deja un log por librería en `build/apifirst/build/` y `build/apifirst/build-report.json`. Sale con
  `1` si alguna falla y con `2` si no hay Docker o no se ha ejecutado `apifirst generate`.

## Probar en local antes de publicar: `apifirst install`

```bash
docker compose run --rm node npm run install:local     # npx apifirst install
```

Genera las librerías con la siguiente versión como prerelease `dev.local`, y las prueba y las
instala con `cicd install` en los repositorios locales. Así una instalación local nunca ocupa el lugar
de una release publicada. El portal no se instala.

| Ecosistema | Versión | Dónde se instala | Cómo la usa una aplicación |
|---|---|---|---|
| Maven | `1.1.0-SNAPSHOT` | `~/.m2/repository`, como `mvn install` | la versión en el `pom.xml`: Maven y el IDE la resuelven sin configurar nada |
| npm | `1.1.0-dev.local` | `~/.apifirst/repository/npm/` (el `.tgz`) | `npm install ~/.apifirst/repository/npm/<paquete>.tgz` |
| Composer | `1.1.0-dev` | `~/.apifirst/repository/composer/` | `"repositories": [{ "type": "artifact", "url": "~/.apifirst/repository/composer" }]`, con la extensión `zip` de PHP |
| Swift | `1.1.0-dev.local` | `~/.apifirst/repository/swift/<paquete>/<versión>/<paquete>/` | `.package(path: "…")` |

Al terminar muestra cómo usar cada librería. Opciones: `-t`, `--kind`, `--jobs`, `--prerelease`,
`--version`, `--maven-repository <dir>` y `--local-repository <dir>` (o `APIFIRST_MAVEN_REPOSITORY`
y `APIFIRST_LOCAL_REPOSITORY`).

El contenedor del proyecto (`compose.yaml`) monta el socket de Docker de la máquina, `~/.m2` y
`~/.apifirst`, y pasa `APIFIRST_HOST_HOME` para mostrar las rutas como las ve el usuario. Si apifirst
corre como root en el contenedor (Linux), los ficheros instalados toman el propietario del
repositorio o, si Docker acaba de crearlo, el del proyecto: nunca quedan ficheros de root en `~/.m2`.

## Otro CI

Sin el pipeline de GitHub Actions, los mismos pasos son comandos:

```bash
npm ci && npm run check                                              # validar y analizar
npx apifirst generate --prerelease "dev.$BUILD_NUMBER"               # librerías en build/generated/<target>
jq -r '.projects[] | "\(.name) \(.dir) \(.version)"' build/apifirst/projects.json
```

Cada librería se prueba y se publica en su carpeta, con la versión del manifiesto: con la CLI de
ci-cd (`CICD_VERSION=<versión> cicd test`, `cicd publish …`) o con las herramientas de cada
ecosistema (`mvn deploy`, `npm publish`, el repositorio Composer o el registro Swift).
`approval.json` dice qué aprobaciones necesita la pull request.

## Paquetes de apifirst

El repositorio `eagerminds/apifirst` es un workspace npm: los seis paquetes de `platform/packages/`
y el archetype (`api-archetype`), con una sola versión. Su `.github/workflows/ci.yml` usa los
workflows reutilizables de ci-cd:

- **`workspace`** (`project.yml`): `npm test` en la imagen de `node` de su `.tool-versions`. Compila,
  pasa los tests de la plataforma y del archetype, y ejecuta el test de paquetes
  (`scripts/package-test.mjs`). Ese test empaqueta los paquetes, crea proyectos con el archetype
  empaquetado, los instala desde los tarballs, genera todas las librerías y comprueba lo que lee
  ci-cd de cada una.
- **`contract`** (`projects.yml`): un proyecto de contrato creado con el archetype, cuyas librerías
  y portal se prueban y se empaquetan cada uno en su imagen de ci-cd, como en un repositorio de
  contratos. Nunca se publican.

Para publicar una versión:

1. Se describe la versión en `CHANGELOG.md` (`## 1.1.0 - <fecha>`).
2. Se lanza **Actions → Release** con el incremento (`patch`, `minor` o `major`). Es el workflow
   `release.yml` de ci-cd con `--changelog`: exige esa sección, fija la versión en todos los paquetes
   (con los rangos entre ellos y el lockfile) y sube la etiqueta `v<versión>`.
3. La CI de la etiqueta publica en npmjs (organización `api-first`) los paquetes que no son privados,
   en el orden de sus dependencias, con `--provenance --sbom`. El destino lo da la variable
   `CICD_PUBLISH_NPM=npmjs` del repositorio, y hace falta el secreto `NPM_TOKEN`. ci-cd se salta una
   versión que ya está en npm (una release fallida se puede repetir con **Run workflow** de CI sobre
   la etiqueta) y pone la etiqueta `next` a las prereleases.

Los paquetes son públicos en npm, con licencia Apache-2.0 (véase `LICENSE`).

Dependabot (`.github/dependabot.yml`) propone cada semana las actualizaciones de las dependencias
npm, de la imagen de Node.js y de las acciones de GitHub. Los proyectos de contrato traen la suya:
una sola pull request con la nueva versión de todos los `@api-first/*`.

### Actualizar el pipeline de un proyecto

El pipeline es del proyecto: una versión nueva de apifirst no lo cambia. Como solo llama a
`projects.yml@v1`, las mejoras de ci-cd le llegan sin tocarlo. Los cambios que traiga el archetype
se anuncian en el [CHANGELOG](../CHANGELOG.md). Para aplicarlos basta con comparar el pipeline del
proyecto con el que crea `npm create @api-first/api` en un directorio temporal. Añadir un target en
`apifirst.yaml` no cambia el pipeline: el manifiesto lo incluye.
