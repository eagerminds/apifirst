# @api-first/swift

Módulo de generación de **apifirst** para Swift. Se habilita en `apifirst.yaml` y cada target
elige generador y versión del lenguaje:

```yaml
modules:
  - "@api-first/swift"

targets:
  - id: swift-client
    generator: swift-client
    language: { name: swift, version: "6.4" }
    artifact:
      scope: eagerminds           # registro de paquetes Swift: <scope>.<name>
      name: orders-api-client
      module: OrdersApiClient     # opcional; por defecto, el nombre en PascalCase
```

| Generador | Librería |
|---|---|
| `swift-client` | Cliente Swift (Swift Package Manager) para Swift 6, iOS 15, macOS 12, tvOS 15, watchOS 8 y Linux, sobre `URLSession` y sin dependencias |

`npx apifirst describe` lista los perfiles (versiones soportadas) de cada generador. Qué contiene
cada librería y cómo se usa: [librerías generadas](https://github.com/eagerminds/apifirst/blob/main/docs/librerias-generadas.md).

Necesita [`@api-first/core`](https://www.npmjs.com/package/@api-first/core) con la misma versión
(dependencia *peer*) y Node.js 26 o superior. Software de Eager Minds con licencia
Apache-2.0 (ver `LICENSE`); el código generado es de quien lo genera.
