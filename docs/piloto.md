# Piloto

Antes de abrir apifirst a todos los equipos, un equipo lo usa con una API real. El piloto sirve para
comprobar lo que el workspace no puede: una API real, otros equipos, otros sistemas operativos y el
CI/CD real.

## Antes de empezar

1. apifirst publicado en npm (organización `api-first`): etiqueta `v1.0.0` en `eagerminds/apifirst`
   con el secreto `NPM_TOKEN`; ci-cd publicado con su etiqueta `v1` y sus imágenes en GHCR.
2. El secreto `CICD_APPROVALS_TOKEN` en la organización y, si el equipo no publica en GitHub
   Packages, las variables de los registros (`CICD_*_PUBLISH`) y de AWS, con sus credenciales.

## Qué hace el equipo

Sigue [primeros pasos](primeros-pasos.md) con una API que ya exista o que esté a punto de
construir, y llega hasta la primera release y una aplicación que consuma la librería generada.

## Qué se comprueba

| Aspecto | Criterio |
|---|---|
| Contrato | La API real se describe sin construcciones no soportadas, o con excepciones justificadas; anotar cada error de `validate` que el equipo considere injusto |
| Limitaciones conocidas | Cuáles de [limitaciones](limitaciones.md) le afectan (parámetros en cookie, `anyOf`, ficheros grandes sin streaming…) y si bloquean |
| Código generado | El servidor se implementa sin tocar el código generado y el cliente se usa desde la aplicación real |
| Compatibilidad | Una pull request con un cambio incompatible exige declaración y aprobación; una compatible no |
| Pipeline | Tiempos de la pull request y de la publicación; las librerías se publican en los registros elegidos y se instalan desde ellos |
| Windows | Si alguien del equipo usa Windows: `docker compose run` en PowerShell y el repositorio clonado con finales de línea LF |
| Documentación | Lo que el equipo tuvo que preguntar, para añadirlo |

## Cómo se recoge

Cada problema o petición, como issue de `eagerminds/apifirst` (hay formularios para errores y para
peticiones). Al terminar, una revisión con el equipo decide qué hay que resolver antes de abrirlo a
todos y qué puede esperar.
