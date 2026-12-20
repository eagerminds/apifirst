# @api-first/typescript

Módulo de generación de **apifirst** para TypeScript y JavaScript. Se habilita en `apifirst.yaml` y cada target
elige generador, versión del lenguaje y del framework:

```yaml
modules:
  - "@api-first/typescript"
```

| Generador | Librería |
|---|---|
| `typescript-client` | Cliente para backends (Node.js y otros entornos con `fetch`), sin dependencias: timeout y redirecciones devueltas sin seguirlas |
| `typescript-angular-client` | Cliente Angular (servicios *standalone*) |
| `typescript-react-client` | Cliente React 18 y 19 con hooks |
| `javascript-client` | Cliente JavaScript en un fichero UMD (ECMAScript 2017, sin dependencias) con su `.d.ts`: `<script>`, Cordova, CommonJS y AMD |
| `typescript-hono-server` | Servidor Hono con validación del contrato |

`npx apifirst describe` lista los perfiles (versiones soportadas) de cada generador. Qué contiene
cada librería y cómo se usa: [librerías generadas](https://github.com/eagerminds/apifirst/blob/main/docs/librerias-generadas.md).

Necesita [`@api-first/core`](https://www.npmjs.com/package/@api-first/core) con la misma versión
(dependencia *peer*) y Node.js 26 o superior. Software de Eager Minds con licencia
Apache-2.0 (ver `LICENSE`); el código generado es de quien lo genera.
