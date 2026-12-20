# {{project}}

Proyecto de contrato de **{{title}}**. El contrato OpenAPI de `openapi/` es la fuente de verdad:
apifirst lo valida contra los estándares corporativos, analiza cómo cambia entre versiones y genera
de él las librerías de servidor y de cliente.

## Requisitos

Docker. El proyecto se usa en su contenedor Node.js (`Dockerfile` y `compose.yaml`), así que no hace
falta instalar Node.js, Java, PHP ni Swift: apifirst compila y prueba cada librería en el contenedor
de su toolchain, con el Docker de la máquina.

```bash
docker compose run --rm node npm install
```

La plataforma (`@api-first/*`) se instala desde npm, con la versión fijada en `package.json` y
`package-lock.json`.

Con Node.js 26 o superior instalado, los comandos de esta guía funcionan también sin el prefijo
`docker compose run --rm node`.

## Estructura

```
{{project}}/
├── apifirst.yaml            configuración: módulos y una librería por target
├── package.json             plataforma y módulos, con sus versiones
├── Dockerfile               imagen Node.js LTS (y CLI de Docker) para desarrollo
├── compose.yaml             ejecuta los comandos en esa imagen, con el proyecto montado
{{ciTree}}├── openapi/
│   ├── openapi.yaml         raíz: info, seguridad y paths, que apuntan a ficheros
│   ├── paths/               un fichero por ruta
│   ├── webhooks/            un fichero por evento que emite la API
│   └── components/          schemas/, parameters/, responses/: un fichero por componente
├── changes/                 declaraciones de cambio pendientes de release
├── release/                 baseline de la última release (la crea `apifirst release`)
└── build/                   informes y librerías generadas (no se versiona)
```

El contrato trae un recurso de ejemplo, `Items`, que cumple los estándares (paginación, errores en
`application/problem+json`, seguridad), y un evento, `item.created`. Sustitúyelos por los recursos
y los eventos de la API; si no emite eventos, quita la sección `webhooks`.

## Día a día

```bash
docker compose run --rm node npm run validate     # estructura OpenAPI y estándares corporativos
docker compose run --rm node npm run analyze      # cambios desde la última release y siguiente versión
docker compose run --rm node npm run generate     # librerías en build/generated/<target>
docker compose run --rm node npm run bundle       # el contrato en un solo documento (build/apifirst/openapi.json)
docker compose run --rm node npm run describe     # módulos, generadores, perfiles y targets
```

## Probar en local antes de publicar

```bash
docker compose run --rm node npm run build           # compila, prueba y empaqueta las librerías generadas
docker compose run --rm node npm run install:local   # genera, construye e instala en los repositorios locales
```

`build` prueba y empaqueta cada librería con ci-cd (`cicd test` y `cicd package`), en la imagen de su
toolchain (`ghcr.io/eagerminds/cicd-<tecnología>`, la misma que en CI/CD); los logs quedan en
`build/apifirst/build/`. Las imágenes están en GitHub Packages: la primera vez hay que identificarse
en el contenedor, con un token de GitHub que pueda leer los paquetes de eagerminds
(`docker compose run --rm node docker login ghcr.io -u <usuario>`; el volumen `docker-config` lo
conserva).
`install:local` instala con `cicd install` la siguiente versión como
prerelease (`<versión>-SNAPSHOT` en Maven, `<versión>-dev` en Composer, `<versión>-dev.local` en npm y
Swift), así que nunca ocupa el lugar de una release publicada, y al terminar muestra cómo usar cada
librería:

| Ecosistema | Dónde se instala | Cómo la usa una aplicación |
|---|---|---|
| Maven | `~/.m2/repository` | la versión `-SNAPSHOT` en el `pom.xml`: Maven y el IDE la encuentran sin más |
| npm | `~/.apifirst/repository/npm` | `npm install ~/.apifirst/repository/npm/<paquete>.tgz` |
| Composer | `~/.apifirst/repository/composer` | un repositorio `artifact` con esa ruta y la versión `-dev` |
| Swift | `~/.apifirst/repository/swift/<paquete>/<versión>/<paquete>/` | `.package(path: …)` |

El contenedor monta el socket de Docker de la máquina, `~/.m2` y `~/.apifirst` (`compose.yaml`).

Publicar es cosa de CI/CD: cada librería generada es un proyecto Maven, npm, Composer o SwiftPM normal,
que se prueba y se publica con las herramientas de su ecosistema (ver CI/CD). El portal de
documentación (`docs`) es un proyecto Node.js que construye un sitio estático: no se instala, se
despliega.

## CI/CD

{{ciSection}}

## Librerías

{{targetsTable}}

Los targets se añaden, quitan o cambian en `apifirst.yaml`.

## Primera release

```bash
docker compose run --rm node npm run release   # fija la versión {{initialVersion}}, crea release/ y CHANGELOG.md
```

Se hace commit, se etiqueta ese commit como `v{{initialVersion}}` y se publica la etiqueta: el
pipeline publica las librerías con esa versión.

`info.version` no se edita a mano: la mantiene `apifirst release`. A partir de la primera release,
los cambios incompatibles necesitan una declaración en `changes/`; el esqueleto lo escribe
`docker compose run --rm node npx apifirst analyze --declare changes/<fichero>.yaml`.
