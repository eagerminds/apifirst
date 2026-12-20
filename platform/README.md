# Plataforma apifirst

El núcleo y los módulos de generación corporativos, paquetes del workspace npm de la raíz del
repositorio.

| Paquete | Contenido |
|---|---|
| `packages/core` — `@api-first/core` | CLI `apifirst`; empaquetado y validación de contratos; estándares; análisis de compatibilidad y SemVer; carga de módulos y selección de perfiles; SDK (`@api-first/core/sdk`) y kit de pruebas (`@api-first/core/testing`) para módulos |
| `packages/java` — `@api-first/java` | `java-spring-server`, `java-client` |
| `packages/php` — `@api-first/php` | `php-server` (nativo, Slim 4, Symfony), `php-client` |
| `packages/api-portal` — `@api-first/api-portal` | `api-portal`: el portal de documentación de la API (Swagger UI con todas las versiones publicadas del contrato), un proyecto frontend Node.js que construye un sitio estático; y el comando `api-portal`, el portal corporativo que reúne los portales publicados de varias APIs |
| `packages/swift` — `@api-first/swift` | `swift-client` (Swift Package Manager: iOS, macOS y Linux) |
| `packages/typescript` — `@api-first/typescript` | `typescript-client` (backends: Node.js y otros entornos con `fetch`), `typescript-angular-client`, `typescript-react-client`, `javascript-client` (un fichero UMD para `<script>`, Cordova, CommonJS y AMD), `typescript-hono-server` |

Solo necesita Docker. Los comandos se ejecutan, desde la raíz del repositorio, en su contenedor
Node.js (`Dockerfile` y `compose.yaml`, con git para leer las versiones publicadas de un contrato y
la CLI de Docker para `apifirst build`):

```bash
docker compose run --rm node npm install
docker compose run --rm node npm run build           # tsc -b sobre los seis paquetes
docker compose run --rm node npm run test:platform   # tests de la plataforma (runner de Node)
docker compose run --rm node npm test                # todo: plataforma, archetype y paquetes
```

Versiones fijadas: TypeScript 6.0.3, `yaml` 2.9.1, `ajv` 8.20.0, `semver` 7.8.6 y
`@seriousme/openapi-schema-validator` 2.11.0. Las versiones que usan las librerías generadas
(Spring Boot, Jackson, PHPUnit, Angular, React, Swift…) están en los perfiles de cada generador.

Los proyectos de contrato dependen de estos paquetes publicados en npm, con su versión. Un proyecto
creado con `--platform <checkout>` los enlaza con `file:` para probar un cambio sin publicarlo.

Documentación: [arquitectura](../docs/arquitectura.md) · [extensión](../docs/extension.md).

## Publicación

Los seis paquetes y los dos archetypes (`@api-first/create-api` y `@api-first/create-api-portal`) se publican juntos en npm, con acceso
público y la misma versión. El historial está en el [CHANGELOG](../CHANGELOG.md), y el proceso, en
[la integración con CI/CD](../docs/integracion-ci-cd.md#paquetes-de-apifirst): una sección
`## <versión>` en el CHANGELOG, **Actions → Release** (el `release.yml` de ci-cd, que fija la versión
en todos los paquetes y sube la etiqueta) y la CI de la etiqueta, que publica en npmjs.

Cada paquete se compila desde cero al empaquetarse (`prepack`), así que nunca se publica un `dist/`
antiguo, e incluye `dist/src` (y, en el núcleo, `bin` y `schemas`), README, LICENSE y NOTICE.
`npm run test:packages` (`scripts/package-test.mjs`) lo comprueba: empaqueta los paquetes, revisa su
contenido, crea un proyecto con el archetype empaquetado, instala los tarballs (sin enlaces
`file:`), valida y genera todas las librerías, y comprueba lo que lee ci-cd de cada una
(`.tool-versions`, versión del descriptor y `projects.json`). Con `APIFIRST_DOCKER_TESTS=1` también
construye una librería Java, una PHP, una React y el portal con `apifirst build`, y las instala con
`apifirst install`, con las imágenes de ci-cd.
