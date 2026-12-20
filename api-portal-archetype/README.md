# api-portal-archetype — base de un portal corporativo de APIs

Crea un **portal corporativo de APIs**: un proyecto Node cuyo `portal.yaml` lista los portales de
documentación ya publicados de varias APIs, los que cada proyecto de contrato genera y despliega
(generador `api-portal`). Con esa lista, el comando `api-portal` (de `@api-first/api-portal`) escribe
y construye un sitio estático con Swagger UI que reúne sus APIs en el navegador. El portal nace sin
portales y sin despliegue: el equipo añade las direcciones y decide dónde y cómo se publica el sitio.

Paquete npm `@api-first/create-api-portal`, sin dependencias en tiempo de ejecución.

## Uso

```bash
npm create @api-first/api-portal api-portal
```

Desde un checkout de apifirst, para probar la plataforma sin publicarla:

```bash
node api-portal-archetype/bin/create.mjs ../api-portal --platform platform
```

| Opción | Por defecto | Qué es |
|---|---|---|
| `<directorio>` | — | Dónde crear el portal; debe estar vacío o no existir. Su nombre es el del proyecto npm |
| `--title` | derivado del directorio (`API Portal`) | Título del portal (`portal.yaml`) |
| `--platform` | la versión del archetype | Versión de `@api-first/core` y `@api-first/api-portal`, o ruta a un checkout de la plataforma (se enlaza con `file:`). El archetype se publica con la plataforma y con su misma versión |
| `--ci` | `github` | Pipeline: `github` (un workflow de GitHub Actions que llama al workflow reutilizable `eagerminds/ci-cd/.github/workflows/project.yml@v1`: prueba y empaqueta el sitio, sin publicarlo ni desplegarlo) o `none` (ninguno) |

## Qué crea

```
api-portal/
├── portal.yaml              título del portal, "Try it out" y la lista de portales publicados (vacía)
├── package.json             @api-first/api-portal y @api-first/core; scripts portal, build, test y start
├── scripts/serve.mjs        servidor local del sitio construido
├── Dockerfile               imagen Node.js LTS, para desarrollo
├── compose.yaml             ejecuta los comandos en esa imagen
├── .github/                 pipeline (project.yml de eagerminds/ci-cd) y Dependabot (con --ci github)
├── .tool-versions           Node.js LTS
├── .gitattributes, .gitignore, .dockerignore
└── README.md                de dónde salen las APIs, cómo construir el portal y desplegarlo
```

Cómo se reúnen las APIs y qué hace `api-portal`:
[el portal de APIs](https://github.com/eagerminds/apifirst/blob/main/docs/portal-de-apis.md).

Software de Eager Minds con licencia Apache-2.0 (ver `LICENSE`); los ficheros que crea son de quien
crea el portal (ver `NOTICE`).
