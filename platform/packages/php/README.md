# @api-first/php

Módulo de generación de **apifirst** para PHP. Se habilita en `apifirst.yaml` y cada target
elige generador, versión del lenguaje y del framework:

```yaml
modules:
  - "@api-first/php"
```

| Generador | Librería |
|---|---|
| `php-server` | Servidor PHP 7.4 a 8.5, sin framework o con Slim 4 y Symfony 5.4 a 8 |
| `php-client` | Cliente PSR-18 para PHP 7.4 a 8.5 |

`npx apifirst describe` lista los perfiles (versiones soportadas) de cada generador. Qué contiene
cada librería y cómo se usa: [librerías generadas](https://github.com/eagerminds/apifirst/blob/main/docs/librerias-generadas.md).

Necesita [`@api-first/core`](https://www.npmjs.com/package/@api-first/core) con la misma versión
(dependencia *peer*) y Node.js 26 o superior. Software de Eager Minds con licencia
Apache-2.0 (ver `LICENSE`); el código generado es de quien lo genera.
