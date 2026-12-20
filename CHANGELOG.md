# Changelog

Versiones de apifirst: los paquetes `@api-first/core`, `@api-first/java`, `@api-first/php`,
`@api-first/api-portal`, `@api-first/swift`, `@api-first/typescript`, `@api-first/create-api` y
`@api-first/create-api-portal` se publican juntos y con la misma versión
(**Actions → Release**, con `cicd release --changelog`).

## 1.0.0

Primera versión de apifirst, la plataforma corporativa OpenAPI contract-first. Valida contratos
modulares contra los estándares corporativos, analiza la compatibilidad de cada cambio, calcula la
siguiente versión SemVer y genera librerías de servidor y de cliente, y el portal de documentación de
cada API. Es independiente del proveedor de git, de CI/CD y de la nube.

### Plataforma (`@api-first/core`, CLI `apifirst`)

- **Contratos modulares** OpenAPI 3.0 y 3.1: un fichero por ruta, esquema, parámetro o respuesta.
  `apifirst bundle` los empaqueta en un solo documento, determinista y con nombres estables.
- **Validación** (`apifirst validate`): estructura OpenAPI, construcciones soportadas, lo que necesita
  cada target y 24 reglas corporativas configurables, con fichero y línea.
- **Compatibilidad y versionado** (`apifirst analyze`):
  - cambios incompatibles en la capa HTTP (según el sentido del dato) y en la capa de código (la
    superficie pública de cada librería, por lenguaje);
  - impacto SemVer calculado contra la última release, sin incrementos acumulados, con versiones 0.x;
  - declaraciones de cambios en `changes/` y aprobación registrada de los incompatibles
    (`approval.json`).
- **Eventos**: los `webhooks` de OpenAPI 3.1, con tipos, catálogo, manejador y despachador que valida
  en todas las librerías, y publicador en los servidores. Son independientes del transporte y tienen
  su propio análisis de compatibilidad.
- **Configuración declarativa**: `apifirst.yaml`, con su esquema JSON. Declara los módulos, los
  targets (lenguaje y versión, framework y versión, coordenadas) y la licencia del código generado.
- **Módulos**: paquetes npm con generadores, perfiles y reglas; el núcleo no conoce ningún lenguaje.
  `apifirst describe` muestra los activos. Los módulos propios se escriben con el SDK
  (`@api-first/core/sdk` y `@api-first/core/testing`).
- **Generación** (`apifirst generate`): cada librería en `build/generated/<target>`, con sus tests, su
  configuración de construcción y sus metadatos de versión. Escribe también `artifacts.json` y
  `projects.json`, el manifiesto que lee ci-cd.
- **Construir y probar en local**: `apifirst build` prueba y empaqueta cada librería con ci-cd, en la
  imagen de su lenguaje y versión, igual que en CI/CD. `apifirst install` deja una prerelease
  `dev.local` en `~/.m2` y `~/.apifirst/repository`, lista para una aplicación y su IDE.
- **Release** (`apifirst release`): fija la versión y actualiza la línea base y el changelog del
  contrato.
- Códigos de salida e informes JSON estables, para la ejecución en local y en CI/CD.

### Generadores

| Módulo | Servidor | Cliente |
|---|---|---|
| `@api-first/java` | Spring Boot 2.7, 3.x y 4.x | Cliente HTTP (JDK 11+, o Apache HttpClient en Java 8); Java 8 a 25 |
| `@api-first/php` | Nativo, Slim 4 y Symfony 5.4, 6.4, 7 y 8 | Cliente sobre PSR-18; PHP 7.4 a 8.5 |
| `@api-first/typescript` | Hono 4 | `fetch` para Node.js (TypeScript 5.5 a 7.1), Angular 19 a 22, React 18 y 19 con hooks, y JavaScript en un fichero UMD sin dependencias, con su `.d.ts` |
| `@api-first/swift` | — | Swift 6 (iOS, macOS y Linux), como paquete de registro SwiftPM |

Cada librería es un proyecto Maven, npm, Composer o SwiftPM normal, que se importa como cualquier otra
dependencia: sin `main`, sin servidor embebido y sin ficheros de despliegue.

### Portales de documentación (`@api-first/api-portal`)

- **El portal de una API** (generador `api-portal`, target `docs`): Swagger UI 5 con todas las
  versiones publicadas del contrato (las etiquetas `v<semver>` de su repositorio), `latest` y `dev`.
  Es un proyecto frontend Node.js que construye un sitio estático sin CDN.
- **El portal corporativo** (comando `api-portal`): reúne en el navegador las APIs de los portales ya
  publicados que lista su `portal.yaml`. No lee contratos ni repositorios, así que una versión nueva
  de una API aparece sin construirlo de nuevo.
- `catalog.json` es el formato que une los dos portales.

### Archetypes

- `@api-first/create-api` (`npm create @api-first/api`): proyecto de contrato con su configuración,
  un contrato de ejemplo que cumple los estándares, su entorno Docker y, con `--ci github`, un
  pipeline de veinte líneas que llama al workflow reutilizable `projects.yml` de ci-cd.
- `@api-first/create-api-portal` (`npm create @api-first/api-portal`): portal corporativo, sin
  portales ni despliegue. Con `--ci github`, un pipeline que lo prueba y lo empaqueta con
  `project.yml` de ci-cd.

### CI/CD y requisitos

- apifirst valida, analiza y genera. [eagerminds/ci-cd](https://github.com/eagerminds/ci-cd) prueba,
  empaqueta, publica (GitHub Packages, npmjs, CodeArtifact, S3) y despliega cada librería y cada
  portal.
- Node.js 26 o superior: el workspace y los proyectos que crean los archetypes fijan 26.15.0. Todo lo
  que construye o prueba se ejecuta en contenedores, igual en local que en CI/CD.
- Licencia Apache-2.0. El código generado es de quien lo genera, que elige su licencia en
  `apifirst.yaml`.
