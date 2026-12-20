# Compatibilidad y versionado

## Contra qué se compara

Cada proyecto guarda en `release/` la **baseline**: la foto de su última release.

```
release/
├── release.json          versión, digest del contrato, versiones de plataforma y módulos
├── openapi.json          contrato empaquetado de la release
└── surfaces/<target>.json  superficie pública de cada librería en esa release
```

`apifirst analyze` compara el contrato de trabajo con esa foto. No usa el historial de git ni la
rama destino, así que el resultado es el mismo en local y en cualquier proveedor de CI.

## Dos capas de análisis

### Capa HTTP: lo que viaja por el cable

Comparación **estructural** de los modelos: sigue las referencias en ambos lados y clasifica cada
diferencia según el sentido en que viaja el dato.

- **Peticiones** (parámetros y cuerpos de petición): se puede aceptar más, nunca menos.
- **Respuestas** (cuerpos y cabeceras de respuesta): se puede devolver menos, nunca más.
- **Eventos** (payloads de `webhooks`): viajan de la API al consumidor, como una respuesta, y se
  clasifican igual.
- Un esquema usado en varios sentidos recibe la peor de las clasificaciones.

| Cambio | En peticiones | En respuestas y eventos |
|---|---|---|
| Propiedad opcional añadida | compatible | compatible |
| Propiedad obligatoria añadida | **incompatible** | compatible |
| Propiedad eliminada | **incompatible** | **incompatible** |
| Opcional → obligatoria | **incompatible** | compatible |
| Obligatoria → opcional | compatible | **incompatible** |
| Admite `null` donde no lo admitía | compatible | **incompatible** |
| Deja de admitir `null` | **incompatible** | compatible |
| Valor de enumeración añadido | compatible | **incompatible** |
| Valor de enumeración eliminado | **incompatible** | compatible |
| Restricción más estricta (`maxLength` menor, `minimum` mayor, `pattern` o `format` nuevos…) | **incompatible** | compatible |
| Restricción más laxa | compatible | **incompatible** |
| `integer` → `number`, `int32` → `int64` | compatible | **incompatible** |
| Tipo distinto | **incompatible** | **incompatible** |
| Variante de `oneOf` añadida | compatible | **incompatible** |
| Variante de `oneOf` eliminada | **incompatible** | compatible |
| `pattern` distinto, `multipleOf` distinto, `default` distinto | no clasificable | no clasificable |
| Descripciones, ejemplos | parche | parche |

A nivel de operación:

| Cambio | Clasificación |
|---|---|
| Operación eliminada · parámetro eliminado · respuesta o media type eliminados | incompatible |
| Parámetro obligatorio añadido · parámetro o cuerpo que pasan a ser obligatorios | incompatible |
| Serialización de un parámetro (`explode`) distinta | incompatible |
| Seguridad más exigente (las credenciales válidas antes pueden dejar de serlo) | incompatible |
| Respuesta de éxito añadida (`success-response-added`, 2xx o 3xx): los clientes tienen que tratar un código nuevo | incompatible |
| Operación, parámetro opcional, respuesta de error, 304, media type o cabecera de respuesta añadidos | compatible |
| Seguridad más laxa o con una alternativa nueva · operación o parámetro marcados `deprecated` | compatible |
| Definición de un esquema de seguridad distinta | no clasificable |
| Parámetro de path renombrado · `summary`, `description`, `tags`, `servers`, `info` | parche |

A nivel de evento:

| Cambio | Clasificación |
|---|---|
| Evento eliminado · media type del payload distinto | incompatible |
| `operationId` de un evento distinto (`code:event-id-changed`): cambian los métodos generados | incompatible |
| Evento añadido: los consumidores ignoran los que no conocen y los métodos del manejador tienen implementación por defecto | compatible |
| Evento marcado `deprecated` | compatible |
| `summary`, `description` | parche |

Renombrar un esquema no aparece aquí: no cambia nada en el cable.

### Capa de código: la superficie pública de las librerías

Cada generador declara los símbolos que sus consumidores compilan —métodos de API, tipos y sus
miembros, valores de enumeración, requisitos de plataforma— con la firma que tienen **en su
lenguaje**. Se comparan con los de la baseline:

| Cambio | Clasificación |
|---|---|
| Símbolo eliminado o con otra firma | incompatible |
| Coordenadas de la librería distintas | incompatible |
| Símbolo añadido | compatible |
| Misma superficie generada por otra versión de módulo o perfil (`generator-updated`) | parche |
| Librería nueva (`target-added`) | parche |
| Librería que deja de generarse (`target-removed`) | no clasificable |

Además, dos cambios que afectan a cualquier generador se señalan una sola vez: `operationId`
distinto (`code:operation-id-changed`) y operación que cambia de tag
(`code:operation-tag-changed`).

Ejemplos de lo que solo ve esta capa:

- **Renombrar `listOrders` a `searchOrders`**: cero cambios HTTP, incompatible en las 16 librerías
  del showcase (desaparece el método, y en React también el hook `useListOrders`).
- **`page` de `int32` a `int64`**: compatible en HTTP; incompatible solo en las librerías Java
  (`Integer` → `Long`), sin efecto en PHP (`int`) ni TypeScript (`number`).
- **Subir de versión un módulo de generación** sin tocar el contrato: como mínimo un parche, e
  incompatible si la superficie cambia.

Las firmas no incluyen opcionalidad ni nulabilidad: de eso ya se ocupa la capa HTTP con el sentido
correcto, y así se evitan falsos positivos.

Las operaciones con **resultado tipado** (varias respuestas de éxito o cabeceras en ellas; véase
[librerias-generadas.md](librerias-generadas.md)) declaran además un símbolo por código de éxito,
con sus cabeceras obligatorias, y otro por cada cabecera opcional (`result:<operationId>.<código>`).
Así:

| Cambio en una operación | En código |
|---|---|
| Añadir una cabecera opcional a una operación que ya devuelve un resultado | compatible (símbolo añadido) |
| Añadir una cabecera obligatoria | incompatible (cambia la factoría o el tipo del resultado) |
| Añadir la primera cabecera, o un segundo código de éxito, a una operación simple | incompatible: pasa a devolver un resultado, aunque la cabecera sea opcional |

Los cambios de código iguales en varias librerías se agrupan en uno, con la lista de `targets`.

## Del análisis a la versión

| Clasificación | Impacto SemVer |
|---|---|
| incompatible (`breaking`) | MAJOR |
| compatible (`non-breaking`) | MINOR |
| parche (`patch`) | PATCH |
| no clasificable (`unclassified`) | el que diga su declaración; MAJOR mientras no la tenga |

```
siguiente versión = última release + el mayor impacto entre lo detectado y lo declarado
```

Se calcula siempre desde la última release, no PR a PR. Si antes de publicar se integran una
corrección, un endpoint nuevo y otro endpoint nuevo, la siguiente versión pasa de 1.4.0 a 1.4.1,
luego a 1.5.0 y **se queda en 1.5.0**: no hay incrementos acumulados.

Mientras el major es 0 (desarrollo inicial) el incremento baja un nivel, como es habitual: un
cambio incompatible sube el minor (0.1.0 → 0.2.0) y uno compatible, el patch. El campo `bump` del
informe conserva el impacto real.

Antes de la primera release, la versión es `project.initialVersion`.

## Declaraciones de cambio

Una declaración es un YAML en `changes/` que viaja en la misma pull request que el cambio y se
consume al cortar la release.

```yaml
# changes/2026-11-rename-list-orders.yaml
summary: listOrders pasa a llamarse searchOrders
impact: major                   # major | minor | patch
changes:                        # identificadores de los cambios que cubre; * es comodín
  - "code:operation-id-changed:GET /orders"
  - "code:symbol-*:*"
approval:                       # obligatorio si impact es major
  ticket: ARCH-481
  approvedBy: [eagerminds/api-governance]   # usuarios de GitHub o equipos (organización/equipo)
```

Sirven para tres cosas:

1. **Reconocer un cambio incompatible.** Todo cambio `breaking` debe estar cubierto por una
   declaración con `impact: major`.
2. **Clasificar lo no clasificable.** La declaración fija el impacto de un `default` o un
   `pattern` distintos, de una librería retirada, etc.
3. **Declarar lo que el contrato no muestra.** Sin lista `changes`, una declaración sube el
   impacto por un cambio de comportamiento que no altera el contrato.

Los identificadores son estables y los imprime `apifirst analyze`;
`apifirst analyze --declare <fichero>` escribe el esqueleto con los que faltan.

## Política y aprobación

La política falla (código de salida 1, `policy.status: "fail"`) cuando:

| Violación | Causa |
|---|---|
| `undeclared-breaking-change` | Hay cambios incompatibles sin declaración |
| `declaration-impact-too-low` | Un cambio incompatible solo está cubierto por declaraciones de impacto menor |
| `unclassified-change` | Hay cambios no clasificables sin declaración |
| `breaking-change-not-approved` | Una declaración `major` no registra su aprobación (`ticket` y/o `approvedBy`) |
| `incomplete-declaration` | Una declaración conserva el resumen de relleno del esqueleto (`TODO …`) |

Los valores de relleno del esqueleto (vacíos o que empiezan por `TODO`, `TBD` o `FIXME`) no
cuentan: `ticket: TODO` o `approvedBy: [TODO]` no registran ninguna aprobación.

Si un patrón de una declaración no coincide con ningún cambio, se avisa, no falla. Si **ninguno**
de sus patrones coincide (el cambio se revirtió o lo sustituyó otra PR), la declaración está
obsoleta: se ignora, no sube la versión ni exige aprobación, y se avisa para borrarla. En el
informe aparece con `applies: false`; la release la elimina sin añadirla al CHANGELOG. Una
declaración sin lista `changes` (cambio de comportamiento) siempre se aplica.

La plataforma **exige** la declaración y que la aprobación conste; **quién puede aprobar** es
política de CI/CD. Para aplicarla, el informe expone:

```json
"policy": {
  "status": "pass",
  "approval": {
    "required": true,
    "reasons": ["code:operation-id-changed:GET /orders", "code:symbol-removed:api:Orders.listOrders"],
    "approvedBy": ["eagerminds/api-governance"],
    "tickets": ["ARCH-481"]
  }
}
```

`apifirst analyze` lo escribe también como `build/apifirst/approval.json`, y el pipeline que crea
el archetype lo comprueba con `cicd pr approvals --require-file`: cada usuario de `approvedBy` debe
aprobar la pull request en persona, y cada equipo (`organización/equipo`), a través de alguno de sus
miembros. Sin `approvedBy` (solo un ticket) basta con cualquier aprobación
([integración con CI/CD](integracion-ci-cd.md#aprobaciones)).

## Qué versión identifica qué

| Qué | Dónde se ve |
|---|---|
| Versión del contrato | `info.version` (última release), `release/release.json`, `version.next` del informe |
| Contenido exacto del contrato | `contractDigest` (sha256 del documento empaquetado) en la baseline, los informes y cada librería |
| Plataforma y módulos | `release/release.json`, `apifirst describe`, `generator` en cada manifiesto |
| Generador y perfil de una librería | `apifirst-manifest.json`, `artifacts.json` |
| Versión del artefacto | `artifacts.json`, `pom.xml` / `composer.json` / `package.json` |
| En tiempo de ejecución | `ApiInfo` (Java, PHP), `API_INFO` (TypeScript), manifiesto del JAR, `extra.apifirst` de Composer, campo `apifirst` de `package.json` |

`apifirst-manifest.json` incluye el hash de cada fichero y un digest de la librería: dos
librerías con el mismo digest son idénticas byte a byte.
