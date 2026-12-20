# {{title}}

Portal corporativo de APIs: un sitio estático con [Swagger UI](https://swagger.io/tools/swagger-ui/)
que reúne las APIs de varios portales de documentación ya publicados. Tiene un selector de API, otro
de versión y enlaces directos (`?api=orders-api&version=latest`). Lo escribe el comando `api-portal`
(de `@api-first/api-portal`) y no necesita nada más que Node.js: ni CDN, ni servidor de aplicaciones.

## De dónde salen las APIs

Este portal no tiene contratos. Cada API tiene su proyecto de contrato, que genera y despliega su
propio portal de documentación con todas sus versiones (generador `api-portal` de apifirst). Este
portal solo dice dónde están publicados:

```yaml
portals:
  - https://docs.example.com/orders/
  - https://docs.example.com/products/
  - ../billing/            # en el mismo sitio que este portal
```

La página lee el `catalog.json` de cada portal en el navegador, al abrirse. Por eso, cuando una API
publica una versión nueva, aparece aquí sin construir este portal de nuevo.

- El orden de `portals` es el del selector de API.
- Si un portal no responde, la página lo avisa y muestra el resto.
- Si dos portales tienen una API con el mismo nombre, se queda la del primero.
- Los portales de otro dominio tienen que permitir que la página lea sus ficheros (CORS).
  GitHub Pages ya lo permite; en un bucket con CDN hay que configurarlo.

`portal.yaml` también tiene el título del portal y la opción "Try it out".

## Comandos

Solo hace falta Docker: los comandos se ejecutan en el contenedor Node.js del proyecto (`Dockerfile`,
`compose.yaml`).

```bash
docker compose run --rm node npm install
docker compose run --rm node npm test                    # escribe el portal, lo construye y lo comprueba
docker compose run --rm node npm run build               # build/portal/dist: el sitio estático
docker compose run --rm --service-ports node npm start   # lo sirve en http://localhost:8080
```

| Script | Qué hace |
|---|---|
| `npm run portal` | Escribe el proyecto del portal en `build/portal` (`api-portal`) |
| `npm run build` | Lo escribe y lo construye: el sitio queda en `build/portal/dist` |
| `npm test` | Lo escribe, lo construye y comprueba la página y sus recursos |
| `npm start` | Sirve `build/portal/dist` para probarlo en local |

`build/` no se guarda en git: se escribe de nuevo en cada construcción.

## CI/CD

{{ciSection}}

## Desplegar

El portal no trae despliegue: `build/portal/dist` es un sitio estático, sin dependencias de
servidor, que se publica donde decida el proyecto. Por ejemplo, un bucket con CDN, GitHub Pages, un
servidor web o una imagen de contenedor con un servidor de ficheros estáticos.

Los contratos de las APIs suelen ser internos: si lo son, ni este sitio ni los portales que reúne
deben ser públicos. Hay que protegerlos con autenticación, una red interna o una VPN.

## Actualizar

Las versiones de `@api-first/api-portal` y de `@api-first/core` (su dependencia *peer*) están fijadas
en `package.json`. Dependabot propone las nuevas en una sola pull request. Con cada versión llegan
los cambios de la página (estilos y funcionalidades) y, a veces, un Swagger UI más reciente.

## Estructura

```
{{project}}/
├── portal.yaml              título del portal, "Try it out" y la lista de portales publicados
├── package.json             @api-first/api-portal y @api-first/core; los scripts
├── scripts/serve.mjs        servidor local del sitio construido (npm start)
├── Dockerfile               imagen Node.js LTS, para desarrollo
├── compose.yaml             ejecuta los comandos en esa imagen, con el proyecto montado
{{ciTree}}└── .tool-versions           la versión de Node.js, la de la imagen de desarrollo y la de CI/CD
```
