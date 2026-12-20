# @api-first/api-portal

Módulo de generación de **apifirst** para la documentación de las APIs, con dos portales que
comparten la misma página (Swagger UI con un selector de API y otro de versión):

- **El portal de una API** (generador `api-portal`): todas las versiones publicadas de su contrato.
  Es un target del proyecto de contrato:

  ```yaml
  modules:
    - "@api-first/api-portal"

  targets:
    - id: docs
      generator: api-portal
      options: { title: "Orders API", tryItOut: true }   # opcionales
  ```

  Genera un proyecto frontend Node.js (sin bundler) cuyo `npm run build` deja en `dist/` un sitio
  estático: Swagger UI servido por el propio sitio, `catalog.json` y el contrato unificado de cada
  versión publicada (las etiquetas `v*` del repositorio), `latest` y `dev`.

- **El portal corporativo** (comando `api-portal`): reúne las APIs de varios portales ya publicados.
  No lee contratos ni repositorios: su `portal.yaml` lista dónde están los portales, y la página lee
  el `catalog.json` de cada uno en el navegador.

  ```yaml
  title: APIs de la tienda
  portals:
    - https://docs.example.com/orders/
    - ../products/            # en el mismo sitio
  ```

  ```bash
  npx api-portal --config portal.yaml --out build/portal   # y después npm ci && npm run build
  ```

  Un portal corporativo nuevo se crea con `npm create @api-first/api-portal`.

Los dos portales los construye y los despliega el CI/CD corporativo como cualquier frontend Node.js;
el destino (S3 y CloudFront, GitHub Pages, una imagen Docker) lo elige el workflow del proyecto.
Detalle en [los portales de APIs](https://github.com/eagerminds/apifirst/blob/main/docs/portal-de-apis.md)
y en [librerías generadas](https://github.com/eagerminds/apifirst/blob/main/docs/librerias-generadas.md#documentación).

Necesita [`@api-first/core`](https://www.npmjs.com/package/@api-first/core) con la misma versión
(dependencia *peer*), Node.js 26 o superior y, para el portal de una API, git para leer las versiones
publicadas. Software de Eager Minds con licencia Apache-2.0 (ver `LICENSE`); el código generado es
de quien lo genera. Swagger UI (`swagger-ui-dist`) es de SmartBear Software, con licencia Apache-2.0, que el
portal incluye.
