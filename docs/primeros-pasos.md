# Primeros pasos para un equipo

Del repositorio vacío a la primera librería publicada y consumida. Solo hace falta Docker y un
repositorio de GitHub: el proyecto trae su pipeline, hecho con la action corporativa de CI/CD
([eagerminds/ci-cd](https://github.com/eagerminds/ci-cd)); cualquier otro CI ejecuta los mismos
pasos ([integración con CI/CD](integracion-ci-cd.md#otro-ci)). Los ejemplos usan la organización
`eagerminds`.

## 1. Crear el proyecto de contrato

Sin Node.js en el equipo, con la imagen de Node.js:

```bash
docker run --rm -it -v "$PWD:/work" -w /work node:26-bookworm-slim npm create @api-first/api@latest billing-api-contracts
```

En Linux, añade `--user "$(id -u):$(id -g)" -e npm_config_cache=/tmp/npm` para que los ficheros
sean tuyos y no de root. Con Node.js 26 instalado: `npm create @api-first/api billing-api-contracts`. Opciones (nombre,
título, targets, licencia de las librerías, `--ci github|none`…):
[api-archetype](../api-archetype/README.md).

El proyecto trae el contrato de ejemplo, `apifirst.yaml`, su contenedor (`Dockerfile`,
`compose.yaml`), el pipeline (`.github/workflows/apifirst.yml`) y Dependabot. Se instala la
plataforma, que fija sus versiones en `package-lock.json` (el pipeline usa `npm ci`), y se sube a un
repositorio nuevo de la organización:

```bash
cd billing-api-contracts
docker compose run --rm node npm install
git init -b main && git add . && git commit -m "Proyecto de contrato"
git remote add origin git@github.com:eagerminds/billing-api-contracts.git
git push -u origin main
```

## 2. Configurar el repositorio

En GitHub:

- **Protección de `main`**: exigir pull request con al menos una aprobación y el check
  `pipeline / prepare` (validación, análisis y aprobaciones). Los de las librerías,
  `pipeline / <target> / <target>`, también, si se quiere que una librería rota bloquee.
- **Imágenes de CI/CD**: las imágenes de `eagerminds/ci-cd` están en GHCR. Mientras sean privadas,
  el repositorio necesita acceso de lectura a cada paquete (Package settings → Manage Actions access).
- **Aprobaciones de equipos**: para que `approvedBy: [eagerminds/api-governance]` lo satisfaga
  cualquier miembro del equipo, la organización define el secreto `CICD_APPROVALS_TOKEN` (permiso de
  lectura de miembros). Sin él, `approvedBy` debe nombrar usuarios.

**Dónde se publican las librerías**: lo decide ci-cd, con una variable por ecosistema, de la
organización o del repositorio. Sin configurar nada, las librerías npm y Maven van a GitHub Packages
del repositorio, con el token del propio pipeline. `CICD_PUBLISH_NPM=npmjs` lleva una API pública a
npmjs, y `codeartifact` la lleva a CodeArtifact. Las librerías PHP y Swift se publican con
`CICD_PUBLISH_COMPOSER` (un repositorio Composer en S3) y `CICD_PUBLISH_SWIFT` (el registro Swift de
CodeArtifact). Lo que no tenga destino se genera y se prueba, pero no se publica.

**Portal de documentación**: la variable `APIFIRST_DEPLOY` (`docs: github-pages`, o
`docs: s3 --bucket <bucket> --prefix billing-api --distribution-id <id>`) lo despliega en el
environment `api-docs`, con todas las versiones del contrato. Variables, secretos y destinos:
[integración con CI/CD](integracion-ci-cd.md#variables-y-secretos).

## 3. Diseñar el contrato

Se sustituye el recurso de ejemplo (`Items`) por los de la API y se valida en local:

```bash
docker compose run --rm node npm install
docker compose run --rm node npm run validate     # estándares corporativos, con fichero y línea
docker compose run --rm node npm run generate     # librerías en build/generated/, para revisarlas
```

Las reglas están en [estándares](estandares.md). Cada error indica su regla y el informe termina con
un resumen que dice cómo se resuelve: en el contrato o, si la regla no encaja con un caso concreto
(un formato impuesto por un tercero), con una excepción y su motivo en `apifirst.yaml`.

### Probar las librerías en local antes de publicarlas

```bash
docker compose run --rm node npm run build           # prueba y empaqueta cada librería con ci-cd
docker compose run --rm node npm run install:local   # y las instala en ~/.m2 y ~/.apifirst
```

`install:local` instala la siguiente versión como prerelease (`0.2.0-SNAPSHOT` en Maven,
`0.2.0-dev.local` en npm…), así que nunca ocupa el lugar de una release. Una aplicación Java la usa
con solo poner esa versión en su `pom.xml` (el IDE la resuelve desde `~/.m2`); al terminar, el
comando muestra cómo usar las de npm, Composer y Swift. Cada librería se construye con ci-cd en la
imagen de su lenguaje y versión, la misma que en el pipeline (hace falta `docker login ghcr.io`): el
contenedor del proyecto usa el Docker de la máquina.

## 4. Pull requests

En cada pull request, el pipeline valida y analiza el contrato y comenta el informe de
compatibilidad: qué cambia, si es compatible y qué versión toca. Después genera las librerías y el
portal, y ci-cd prueba cada uno en la imagen de su lenguaje y versión.

Un cambio incompatible necesita una declaración en `changes/`, con su aprobación
(`docker compose run --rm node npx apifirst analyze --declare changes/<fichero>.yaml` escribe el
esqueleto), y la aprobación de la pull request de quien la declaración nombra. Detalle en
[compatibilidad y versionado](compatibilidad-y-versionado.md).

Cada push a la rama principal publica versiones de desarrollo (`1.1.0-SNAPSHOT`, `1.1.0-dev.42`) para probar
los cambios antes de la release.

## 5. Primera release

```bash
docker compose run --rm node npm run release      # versión, baseline y CHANGELOG
git commit -am "Release 0.1.0" && git tag v0.1.0
git push && git push origin v0.1.0
```

La etiqueta publica las librerías con esa versión y, si se ha configurado `APIFIRST_DEPLOY`,
despliega el portal con la nueva versión.

## 6. Consumir las librerías

Cada librería se instala del registro en el que el proyecto la publica. Con los destinos por
defecto (GitHub Packages del repositorio) y los que se configuren para PHP y Swift:

| Librería | Configuración en el proyecto que la usa |
|---|---|
| npm (`@eagerminds/billing-api-react`…) | `.npmrc` con `@eagerminds:registry=https://npm.pkg.github.com` y un token con `read:packages` |
| Maven (`tech.eagerminds.billing:billing-api-client`…) | repositorio `https://maven.pkg.github.com/eagerminds/billing-api-contracts` y sus credenciales en `settings.xml` |
| Composer (`eagerminds/billing-api-client`…) | el repositorio Composer configurado, p. ej. `"repositories": [{ "type": "composer", "url": "<URL>" }]` |
| Swift (`eagerminds.billing-api-client`) | el registro de paquetes Swift configurado: `.package(id: "eagerminds.billing-api-client", from: "0.1.0")` |

Cómo se usa cada librería (implementar el servidor, llamar al cliente):
[librerías generadas](librerias-generadas.md).

## 7. Mantenerse al día

En GitHub, Dependabot abre una pull request con cada versión nueva de apifirst (todos los `@api-first/*`
juntos). El pipeline dice si cambia el código generado: una versión de generador nueva es, como
mínimo, un *patch* de las librerías.

## Ayuda

Dudas, errores y peticiones (un generador o una versión de framework nuevos, una regla que no
encaja): issues de [`eagerminds/apifirst`](https://github.com/eagerminds/apifirst/issues).
