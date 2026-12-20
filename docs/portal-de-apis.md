# Los portales de APIs

El módulo `@api-first/api-portal` hace dos portales con la misma página: Swagger UI bajo una barra con
un selector de API, otro de versión y enlaces directos (`?api=orders-api&version=latest`).

| Portal | Qué muestra | Quién lo hace |
|---|---|---|
| **El portal de una API** | Todas las versiones publicadas de un contrato, `latest` y `dev` | Cada proyecto de contrato, con el target `docs` (generador `api-portal`), en su pipeline |
| **El portal corporativo** | Las APIs de varios portales de API ya publicados | Un proyecto propio, creado con el archetype `@api-first/create-api-portal`, con el comando `api-portal` |

```
orders-api-contracts ──generate + deploy──► https://docs.example.com/orders/     catalog.json + contratos
products-api-contracts ─generate + deploy─► https://docs.example.com/products/   catalog.json + contratos
                                                          ▲
                                                          │ la página lee los catalog.json
                                            shop-api-portal (portal.yaml: la lista de portales)
                                            ──build + deploy──► https://docs.example.com/
```

El portal corporativo no lee contratos ni repositorios: cada proyecto de contrato ya genera y publica
su portal, y el corporativo solo dice dónde están.

## El portal de una API

Es un target del proyecto de contrato:

```yaml
modules:
  - "@api-first/api-portal"

targets:
  - id: docs
    generator: api-portal
    options: { title: "Orders API", tryItOut: true }   # opcionales
```

`apifirst generate` escribe en `build/generated/docs` un proyecto frontend Node.js con el contrato
unificado de cada versión publicada (las etiquetas `v*` del repositorio). ci-cd lo construye y lo
despliega como sitio estático. Qué contiene y sus opciones:
[librerías generadas](librerias-generadas.md#documentación).

## `catalog.json`

`catalog.json` es lo que une los dos portales. El de una API lista sus versiones, con el contrato de
cada una relativo al propio `catalog.json`:

```json
{
  "title": "Orders API",
  "tryItOut": true,
  "apis": [
    {
      "name": "orders-api",
      "title": "Orders API",
      "default": "latest",
      "versions": [
        { "name": "latest", "version": "1.1.0", "url": "contracts/orders-api/latest/openapi.yaml" },
        { "name": "1.1.0", "version": "1.1.0", "url": "contracts/orders-api/1.1.0/openapi.yaml" }
      ]
    }
  ]
}
```

El de un portal corporativo no tiene APIs propias: nombra los portales que reúne.

```json
{ "title": "Shop APIs", "tryItOut": false, "apis": [], "portals": ["https://docs.example.com/orders/", "../products/"] }
```

## El portal corporativo

### Crearlo

```bash
npm create @api-first/api-portal shop-api-portal
```

Nace sin portales y sin despliegue ([api-portal-archetype](../api-portal-archetype/README.md)). Se
añaden las direcciones de los portales publicados en `portal.yaml` y el sitio se construye con
`npm run build` en `build/portal/dist`. Dónde y cómo se despliega lo decide quien lo usa.

### `portal.yaml`

```yaml
title: APIs de la tienda         # título del portal
tryItOut: false                  # opcional: "Try it out" llama a los servidores de los contratos (solo https)
name: shop-api-portal            # opcional: nombre del proyecto npm del sitio (por defecto, api-portal)
portals:                         # los portales publicados, en el orden del selector de API
  - https://docs.example.com/orders/
  - ../products/                 # en el mismo sitio que el portal corporativo
```

Cada dirección de `portals` es:

- una URL `https` (`http` solo para `localhost`, para probar en local), o
- una ruta relativa a la página, cuando el portal está en el mismo sitio.

No puede llevar consulta (`?`), fragmento (`#`) ni credenciales. Si no acaba en `/`, se le añade: la
página lee el `catalog.json` que hay junto a ella. Una misma dirección no puede estar dos veces.

### En el navegador

Al abrirse, la página lee su `catalog.json` y después el de cada portal de la lista:

- Las APIs aparecen en el orden de `portals`. Si dos portales tienen una API con el mismo nombre, se
  queda la del primero y la página avisa.
- Si un portal no responde o su `catalog.json` no es válido, la página lo avisa y muestra el resto.
- Cuando una API publica una versión nueva, el portal corporativo la muestra sin construirse de nuevo.
- La política de seguridad de la página (`connect-src`) permite los orígenes de los portales de la
  lista. Esos portales tienen que permitir que la página lea sus ficheros con CORS (GitHub Pages ya
  lo hace; en S3 y CloudFront hay que configurarlo).
- No se siguen los `portals` de un portal: un portal corporativo no reúne otros portales corporativos.

### El comando `api-portal`

`api-portal` (en `@api-first/api-portal`) lee `portal.yaml` y escribe un proyecto frontend Node.js, el
mismo que genera el target `docs`, sin contratos:

```bash
npx api-portal --config portal.yaml --out build/portal [--version <semver>]
cd build/portal && npm ci && npm run build      # dist/: el sitio estático
```

- `--out` se sustituye entero en cada ejecución, y solo si es un portal escrito antes por
  `api-portal`.
- Un portal sin portales se escribe igual, con un aviso, y su página dice que todavía no tiene APIs.
  Así, un portal recién creado pasa su CI.
- Códigos de salida: `0` correcto, también si hay avisos; `2` error de uso o de `portal.yaml`.

El portal creado con el archetype lo envuelve en sus scripts: `npm run portal`, `npm run build`,
`npm test` y `npm start`.

### CI/CD y despliegue

El portal es un proyecto Node.js privado: no se publica como paquete. Con `--ci github`, su workflow
llama al workflow reutilizable `project.yml` de ci-cd:

- `cicd test` ejecuta `npm test`;
- `cicd package` construye el sitio y empaqueta `build/portal/dist` como sitio estático.

No lo despliega. Para desplegarlo, el proyecto añade el destino de `cicd deploy` (entradas `deploy` y
`environment` de `project.yml`) o un job propio. Los contratos internos no deben quedar en un sitio
público: hay que proteger el portal corporativo y los portales que reúne con autenticación, una red
interna o una VPN.
