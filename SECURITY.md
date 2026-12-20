# Seguridad

## Cómo informar de una vulnerabilidad

No abras un issue público. Usa el informe privado de vulnerabilidades de GitHub: pestaña
**Security** del repositorio `eagerminds/apifirst` → **Report a vulnerability**. Incluye la versión
de apifirst, cómo reproducirla y su impacto. La corrección se publica con un aviso de seguridad
del repositorio.

## Versiones con soporte

Solo la última versión publicada en npm (`@api-first/*`) recibe correcciones de seguridad; no hay
ramas de mantenimiento de versiones anteriores.

## Alcance

- **La plataforma** (`@api-first/*`): la CLI lee el contrato, la configuración y los módulos del
  proyecto. Los módulos son código que se ejecuta (como cualquier dependencia npm), así que solo
  deben habilitarse módulos de confianza. Ningún fichero del contrato puede estar fuera del
  directorio del proyecto, ni a través de un enlace simbólico, y los `$ref` no se descargan de la
  red.
- **El código generado**: las librerías validan las peticiones contra el contrato, pero autenticar,
  autorizar, limitar el tamaño de las peticiones y tratar los ficheros subidos es tarea de la
  aplicación que las usa (véase [docs/limitaciones.md](docs/limitaciones.md)).
- **Los pipelines** (`.github/workflows/` y los que genera `api-archetype`): no usan `pull_request_target`, los valores que llegan
  del contrato o de la pull request se pasan por variables de entorno y nunca se interpolan en los
  scripts, y cada secreto solo llega al paso que lo usa.
