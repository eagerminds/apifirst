# @api-first/java

Módulo de generación de **apifirst** para Java. Se habilita en `apifirst.yaml` y cada target
elige generador, versión del lenguaje y del framework:

```yaml
modules:
  - "@api-first/java"
```

| Generador | Librería |
|---|---|
| `java-spring-server` | Servidor Spring Boot 2.7, 3.x y 4.x: interfaces de la API, controladores y modelos |
| `java-client` | Cliente HTTP para Java 8 a 25 (cliente del JDK desde Java 11; Apache HttpClient en Java 8) |

`npx apifirst describe` lista los perfiles (versiones soportadas) de cada generador. Qué contiene
cada librería y cómo se usa: [librerías generadas](https://github.com/eagerminds/apifirst/blob/main/docs/librerias-generadas.md).

Necesita [`@api-first/core`](https://www.npmjs.com/package/@api-first/core) con la misma versión
(dependencia *peer*) y Node.js 26 o superior. Software de Eager Minds con licencia
Apache-2.0 (ver `LICENSE`); el código generado es de quien lo genera.
