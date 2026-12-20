# Extender la plataforma

Lenguajes, frameworks, perfiles y reglas se añaden con **paquetes de módulos**. El núcleo no se
toca: solo conoce el contrato de módulos de `@api-first/core/sdk`.

`generators/python-client/` del showcase
[eagerminds/inventory-api-contracts](https://github.com/eagerminds/inventory-api-contracts) es un
ejemplo completo en un único fichero JavaScript: añade un cliente Python (un lenguaje que la
plataforma no trae) y una regla propia.

## Paquete de módulos

Un paquete de módulos es un paquete npm, o un directorio local, cuyo `export default` es:

```js
export default {
  apiVersion: 1,            // versión del contrato de módulos para la que se escribió
  generators: [/* … */],    // opcional
  rules: [/* … */],         // opcional
};
```

Se habilita en `apifirst.yaml`:

```yaml
modules:
  - "@api-first/java"              # paquete npm: su versión la fijan package.json y el lockfile
  - ./generators/python-client    # ruta local, relativa a apifirst.yaml
```

- El nombre y la versión del paquete (de su `package.json`) quedan registrados en cada librería
  generada y en la baseline de cada release.
- Si `apiVersion` no es la que ofrece la plataforma instalada, la carga falla con un mensaje claro.
- Dos paquetes no pueden aportar el mismo `id` de generador o de regla.

## Un generador

```js
const generator = {
  id: 'python-client',                 // lo referencian los targets
  kind: 'client',                      // 'server' | 'client' | 'docs'
  language: 'python',
  // languageVersion: '26',           // solo si la salida no depende de una versión que elija el proyecto
  description: 'Python HTTP client over the standard library.',
  features: ['events'],                // partes del contrato que genera además de operaciones y esquemas
  profiles: [
    { id: 'python39', description: 'Python 3.9+', language: '>=3.9 <3.15', settings: {} },
  ],
  artifactSchema: { /* JSON Schema del bloque `artifact` del target */ },
  optionsSchema: { /* JSON Schema del bloque `options` (opcional) */ },
  generate(context) { /* … */ },
};
```

Si el contrato tiene eventos (`webhooks`) y el generador no declara `features: ['events']`,
`apifirst generate` falla para ese target en lugar de generar una librería sin ellos. Un generador
que los soporta recorre `context.model.events` (nombre, `operationId`, payload y ejemplo) y genera
el catálogo, el manejador y el despachador y, si es de servidor, el publicador; véase
[librerías generadas](librerias-generadas.md#eventos-webhooks).

`kind` es `server`, `client` o `docs` (la documentación de la API, como el portal de `api-portal`):
`apifirst generate --kind` filtra por él. Un generador cuya salida no depende de una versión del
lenguaje que elija el proyecto declara `languageVersion`: sus targets pueden omitir `language`
(toman `{ name: <language>, version: <languageVersion> }`) y `artifact` (un bloque vacío, que valida
su `artifactSchema`). El resto de targets deben dar los dos.

### Perfiles

Un perfil declara qué versiones cubre y lo que el generador necesita saber de ellas:

```ts
{
  id: 'php82-symfony7',
  description: 'PHP 8.2+ with Symfony 7',
  language: '>=8.2 <8.6',                               // rango SemVer de versiones del lenguaje
  framework: { name: 'symfony', versions: '>=7 <8' },   // se omite si el perfil no usa framework
  settings: { dialect: { enums: true, mixed: true }, framework: 'symfony' },  // libre
}
```

El núcleo recorre los perfiles en orden y elige el primero compatible con `language.version` y
`framework` del target; el generador lo recibe en `context.target.profile`. Si ninguno encaja,
la plataforma falla listando los perfiles disponibles.

**Añadir un perfil** es añadir una entrada a la lista (y, si hace falta, una rama en las
plantillas gobernada por `settings`). Reglas prácticas:

- un perfil nuevo cuando hay una incompatibilidad real (API que no existe, paquete renombrado,
  rango de toolchain distinto), no por cada versión menor;
- las versiones fijadas (framework de compilación, herramientas de test) viven en `settings`;
- las combinaciones inviables simplemente no tienen perfil.

### `generate(context)`

| Miembro | Uso |
|---|---|
| `context.model` | Modelo normalizado de la API (`ApiModel`) |
| `context.project`, `context.contract` | Nombre del proyecto; versión y digest del contrato, y en `context.contract.openapi` el contrato empaquetado, en JSON y con `info.version` igual a la de la librería: el que `apifirst generate` deja en `build/apifirst/openapi.json`. Un generador de servidor lo escribe en la librería como `openapi.json` y lo publica con el paquete |
| `context.license` | Licencia de las librerías (`project.license`, expresión SPDX), o `undefined` si son propietarias; el generador la escribe en el manifiesto del paquete |
| `context.version` | Versión de los artefactos: `{ semver, base, prerelease? }` |
| `context.releases()` | Las versiones publicadas del contrato, de la más antigua a la más nueva: `[{ version, openapi }]`, una por etiqueta `v<semver>` del repositorio del proyecto, con el contrato del árbol de la etiqueta empaquetado como `context.contract.openapi`. Deja fuera la etiqueta cuyo contrato declara otra `info.version`; vacío sin git, fuera de un repositorio o sin etiquetas (lo que impide leerlas sale como aviso de `apifirst generate`). Se lee solo si un generador lo pide: es para los que documentan todas las versiones |
| `context.target` | `id`, `language`, `framework`, `profile`, `artifact` y `options` ya validados |
| `context.generator` | `id`, módulo, versión del módulo y versión de la plataforma |
| `context.write(ruta, contenido)` | Añade un fichero a la librería (ruta relativa, con `/`) |
| `context.symbol(clave, firma)` | Declara un símbolo de la superficie pública |
| `context.artifact(descriptor)` | Describe la librería para CI/CD; obligatorio, una sola vez |

El generador **no escribe en disco**: el núcleo recoge los ficheros, normaliza los finales de
línea, calcula el manifiesto y los escribe. La salida debe depender solo del contexto (nada de
fechas, rutas ni orden de iteración no determinista).

```js
generate(context) {
  for (const group of apiGroups(context.model)) {
    context.write(`src/${group.name}Api.py`, render(group));
    for (const view of group.operations) {
      context.symbol(`api:${group.name}.${view.operation.id}`, signatureOf(view));
    }
  }
  context.symbol('requires:python', '>=3.9');
  context.artifact({
    ecosystem: 'pypi',
    coordinates: { name: context.target.artifact.name },
    version: context.version.semver,
    toolchain: { python: context.target.language.version },   // .tool-versions: python 3.13
  });
}
```

El descriptor es lo que CI/CD necesita para tratar la librería sin conocer su lenguaje. El módulo no
dice cómo se construye: ci-cd prueba, empaqueta y publica cada librería con las herramientas estándar
de su ecosistema, en la imagen de su toolchain, y `apifirst build` e `install` hacen lo mismo en local.
La librería generada debe ser un proyecto normal de su ecosistema, que se prueba con su comando de
siempre (`mvn verify`, `npm test`, `composer test`, `swift test`, `python -m pytest`).

| Campo | Para qué |
|---|---|
| `ecosystem`, `coordinates`, `version` | Con qué herramientas se publica y con qué identidad; `version` debe ser la que escribe el descriptor de la librería (`pom.xml`, `package.json`, `composer.json`, `VERSION`), porque es la que publica CI/CD |
| `toolchain` | El lenguaje y su versión: `{ java: '25' }`, `{ node: '26.15.0' }`, `{ php: '8.5' }`, `{ swift: '6.4' }`, `{ python: '3.13' }`, `{ dotnet: '10.0' }`. El núcleo escribe con ella el `.tool-versions` de la librería (`java 25`, `nodejs 26.15.0`…), con el que ci-cd elige la imagen (`cicd-java:25`, `cicd-node:26`…). Conviene que dependa de la versión del target, para probar cada librería con la versión de su lenguaje. Un generador que escribe su propio `.tool-versions` manda sobre ella |
| `env` | Opcional: variables de ci-cd que la librería necesita, solo `CICD_*`. Por ejemplo `CICD_PACKAGE_KIND: 'library'` (un paquete npm, no un sitio) o `CICD_NODE_PUBLISH_DIR: 'dist'` (Angular publica `dist/`). Van al manifiesto `projects.json` y a `apifirst build` |

### Superficie pública

`context.symbol(clave, firma)` alimenta el análisis de compatibilidad de código:

- **clave**: identifica el símbolo y conviene que sea neutra respecto al lenguaje, para que el
  mismo cambio en varias librerías se agrupe. Los módulos corporativos usan
  `api:<Tag>.<operationId>`, `model:<Esquema>`, `model:<Esquema>.<propiedad>`,
  `enum:<Esquema>.<valor>`, `union:<Esquema>.<valor>`, `params:<Tipo>.<parámetro>`,
  `event:<evento>` (método del manejador), `publisher:<evento>` (método del publicador) y
  `requires:<plataforma>`.
- **firma**: cómo se ve el símbolo en el código generado (tipos de argumentos y de retorno). Si
  cambia entre releases, el cambio es incompatible. No incluyas opcionalidad ni nulabilidad: la
  capa HTTP ya las clasifica según el sentido del dato.

Declara la superficie con las mismas funciones que escriben el código, para que no diverjan.

### Convenciones que conviene respetar

Las librerías de todos los lenguajes se parecen porque los generadores comparten `apiGroups()` y
`viewOf()` del SDK:

- una clase o interfaz por **tag**, un método por **operación**, con el `operationId` como nombre;
- argumentos: parámetros de path, luego el cuerpo, luego un objeto `<OperationId>Params` con los
  de query y cabecera (añadir uno opcional no cambia la firma);
- las propiedades opcionales y anulables (`isTriState`) distinguen ausente, null y valor;
- clientes tolerantes al leer (ignoran propiedades desconocidas); servidores estrictos.

### SDK (`@api-first/core/sdk`)

| Grupo | Exporta |
|---|---|
| Contrato | `MODULE_API_VERSION`, `definePack`, tipos `Generator`, `Profile`, `GenerateContext`, `ArtifactDescriptor`, `Rule`… |
| Modelo | tipos de `ApiModel`; `objectSchema`, `isTriState`, `primaryContent`, `successResponse(s)`, `errorResponses`, `parametersIn`, `isSecured`, `schemaUsage`, `reachableSchemas` |
| Operaciones | `apiGroups`, `viewOf`, `mapPath`, `compactJson` |
| Eventos | `payloadSchema` (esquema del payload), `eventSchemas` (esquemas alcanzables desde los payloads), `eventConstant` (`order.placed` → `ORDER_PLACED`), `eventSample` (ejemplo del contrato o muestra generada) |
| Nombres | `camelCase`, `pascalCase`, `snakeCase`, `upperSnakeCase`, `kebabCase` |
| Muestras | `sampleOf`, `sampleObject`: valores de ejemplo deterministas para generar tests |
| Versiones | `mavenVersion`, `composerVersion`, `npmVersion`; `compareVersions` (precedencia SemVer, para ordenar releases) |
| Ficheros | `toYamlFile` (YAML de un documento JSON, como `apifirst bundle` a un `.yaml`) |
| Errores | `fail(mensaje, { schema })`, `PlatformError` (errores que el usuario puede corregir; `schema` señala el esquema afectado) |

### Probar un generador

`@api-first/core/testing` ejecuta un generador en memoria sobre un contrato de ejemplo:

```ts
import { SAMPLE_CONTRACT, generateForTest } from '@api-first/core/testing';
import pack from '../src/index.js';

const library = await generateForTest({
  pack,
  target: { generator: 'java-client', language: { name: 'java', version: '17' }, artifact: { /* … */ } },
  // contract: otro YAML · version: '2.0.0' · prerelease: 'dev.1'
  // releases: [{ version: '1.0.0', contract: '…' }]: lo que devuelve context.releases()
});
library.files;            // Map<ruta, contenido>
library.surface.symbols;  // superficie declarada
library.artifact;         // descriptor para CI/CD
library.target.profile;   // perfil elegido
```

Los tests de `platform/packages/*/test` usan este kit para comprobar la selección de perfiles, las
diferencias entre perfiles, el determinismo y la superficie. La comprobación de que el código
generado compila y pasa sus tests se hace construyendo las librerías (`apifirst build`).

## Una regla de estándares

```js
const operationVerb = {
  id: 'inventory-operation-verb',
  description: 'operationId starts with one of the agreed verbs.',
  severity: 'error',                              // severidad por defecto: 'error' | 'warning'
  check({ model, document, options, releasedVersion, report }) {
    for (const operation of model.operations) {
      if (!/^(list|get|create|update|delete|register)/.test(operation.id)) {
        report(operation.pointer, `operationId "${operation.id}" must start with an agreed verb.`);
      }
    }
  },
};
```

- `model` es el modelo normalizado; `document`, el OpenAPI empaquetado, para lo que el modelo no
  conserva (extensiones `x-…`, por ejemplo).
- `report(puntero, mensaje)` recibe un JSON Pointer del documento empaquetado (`joinPointer` ayuda
  a construirlo); la plataforma lo traduce a fichero y línea del contrato modular.
- Cada proyecto puede cambiar la severidad, desactivar la regla o pasarle `options` en
  `standards.rules`, y declarar excepciones en `standards.exceptions`. Una regla que no deba
  admitirlas lo declara con `exceptions: false`.
- `schema.pointer` es dónde está un esquema: su entrada de `components.schemas` o el esquema en
  línea, que se genera con un nombre (`schema.origin`: `components`, `title` o `generated`).

## Lo que un generador no puede escribir

Si un contrato tiene algo que el lenguaje del generador no admite (un nombre de esquema que el
lenguaje reserva, una construcción que no puede representar), el generador llama a
`fail(mensaje, { schema })` en lugar de generar a medias. `apifirst validate` genera en memoria la
librería de cada target y convierte ese fallo en un error `target/<id>` señalado en el esquema, así
que se descubre al validar el contrato, no al generar.

## Evolucionar un módulo

- La versión del paquete sigue SemVer respecto al **código que genera**: si cambia la superficie
  pública de las librerías, es una versión mayor del módulo.
- Al actualizar un módulo en un proyecto, `apifirst analyze` lo refleja aunque el contrato no
  cambie: `generator-updated` (parche) si la superficie es la misma, cambios de símbolos si no.
- Si el contrato de módulos cambia de forma incompatible, la plataforma subirá
  `MODULE_API_VERSION` y rechazará los paquetes escritos para la anterior. La versión actual es `1`.
