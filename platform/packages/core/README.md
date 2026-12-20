# @api-first/core

Núcleo de **apifirst**, la plataforma *contract-first* de OpenAPI de Eager Minds: la CLI
`apifirst`, la validación del contrato contra los estándares corporativos, el análisis de
compatibilidad y SemVer entre releases, y la carga de los módulos que generan las librerías.

```bash
npm create @api-first/api billing-api-contracts    # crea un proyecto de contrato
```

En un proyecto de contrato (`apifirst.yaml` + contrato OpenAPI 3.1):

```bash
npx apifirst validate    # estructura OpenAPI y estándares corporativos
npx apifirst analyze     # cambios desde la última release, siguiente versión y política de aprobación
npx apifirst generate    # librerías de servidor y cliente en build/generated/<target>
npx apifirst build       # compila, prueba y empaqueta cada librería en la imagen Docker de su toolchain
npx apifirst install     # prerelease dev.local en ~/.m2 y ~/.apifirst/repository, para probarlas antes de publicar
npx apifirst bundle     # el contrato en un solo documento (--prerelease: con la versión de la ejecución)
npx apifirst release     # fija la versión, guarda la baseline y escribe el CHANGELOG
npx apifirst describe    # módulos, generadores, perfiles y targets
```

Códigos de salida estables (`0` correcto, `1` el contrato o la política fallan, `2` error de uso o
de entorno) e informes JSON en `build/apifirst/` para CI/CD.

Los generadores están en módulos aparte: [`@api-first/java`](https://www.npmjs.com/package/@api-first/java),
[`@api-first/php`](https://www.npmjs.com/package/@api-first/php),
[`@api-first/swift`](https://www.npmjs.com/package/@api-first/swift),
[`@api-first/typescript`](https://www.npmjs.com/package/@api-first/typescript) y
[`@api-first/api-portal`](https://www.npmjs.com/package/@api-first/api-portal) (el portal de documentación). Para escribir uno
propio: `@api-first/core/sdk` y el kit de pruebas `@api-first/core/testing`
([extensión](https://github.com/eagerminds/apifirst/blob/main/docs/extension.md)).

Requiere Node.js 26 o superior. Documentación: [guía de uso](https://github.com/eagerminds/apifirst/blob/main/docs/guia-de-uso.md) ·
[estándares](https://github.com/eagerminds/apifirst/blob/main/docs/estandares.md) · [compatibilidad y versionado](https://github.com/eagerminds/apifirst/blob/main/docs/compatibilidad-y-versionado.md) ·
[integración con CI/CD](https://github.com/eagerminds/apifirst/blob/main/docs/integracion-ci-cd.md).

Software de Eager Minds con licencia Apache-2.0 (ver `LICENSE`). El código generado es de quien lo
genera, que elige su licencia con `project.license`.
