import semver from 'semver';
import { joinPointer, resolvePointer } from '../../util/pointer.js';
import { isObject } from '../../util/stable.js';
import { schemaUsage } from '../../model/helpers.js';
import type { TypeUse } from '../../model/types.js';
import type { Rule } from '../rule.js';

export const schemaDescription: Rule = {
  id: 'schema-description',
  description: 'Schemas of components.schemas have a description (an inline schema is described where it is used).',
  severity: 'warning',
  check({ model, report }) {
    for (const schema of Object.values(model.schemas)) {
      if (schema.origin === 'components' && !schema.description) report(schema.pointer, `Schema "${schema.name}" should have a description.`);
    }
  },
};

export const discriminatorMapping: Rule = {
  id: 'discriminator-mapping',
  description:
    'The discriminator value of every union variant is declared: in the mapping or as the constant the variant fixes the property to (const or a one-value enum), so wire values do not depend on schema names.',
  severity: 'error',
  check({ document, model, report }) {
    for (const schema of Object.values(model.schemas)) {
      if (schema.kind !== 'union' || schema.discriminator.propertyName === '') continue;
      const mapping = resolvePointer(document, `${schema.pointer}/discriminator/mapping`);
      const declared = isObject(mapping) ? Object.values(mapping).map(String) : [];
      for (const [value, variant] of Object.entries(schema.discriminator.mapping)) {
        // A value equal to the schema name is the default of the specification, unless declared.
        if (value === variant && !declared.some((target) => target === variant || target.endsWith(`/${variant}`))) {
          report(schema.pointer, `Union "${schema.name}" must declare the discriminator value of variant "${variant}": map it, or fix "${schema.discriminator.propertyName}" to a constant in the variant.`);
        }
      }
    }
  },
};

export const inlineSchemaName: Rule = {
  id: 'inline-schema-name',
  description:
    'Inline objects, enumerations and unions have a chosen name: a title or an entry in components.schemas. Without one they are generated with a name composed from where they are used.',
  severity: 'error',
  check({ model, report }) {
    for (const schema of Object.values(model.schemas)) {
      if (schema.origin !== 'generated') continue;
      report(schema.pointer, `Inline ${schema.kind === 'enum' ? 'enumeration' : schema.kind} without a name, generated as "${schema.name}"; name it with a title or declare it in components.schemas.`);
    }
  },
};

/** Visits every string type use reachable from a property, through arrays and maps. */
function strings(use: TypeUse, visit: (use: TypeUse) => void): void {
  if (use.type.kind === 'string') visit(use);
  else if (use.type.kind === 'array') strings(use.type.items, visit);
  else if (use.type.kind === 'map') strings(use.type.values, visit);
}

export const patternRequiresExample: Rule = {
  id: 'pattern-requires-example',
  description: 'Strings constrained by a pattern provide an example; documentation and generated tests need a valid value.',
  severity: 'error',
  check({ model, report }) {
    for (const schema of Object.values(model.schemas)) {
      if (schema.kind !== 'object') continue;
      for (const property of schema.properties) {
        strings(property.type, (use) => {
          if (use.constraints.pattern !== undefined && typeof use.example !== 'string') {
            report(joinPointer(schema.pointer, 'properties', property.name), `"${schema.name}.${property.name}" has a pattern and must provide an example.`);
          }
        });
      }
    }
    for (const operation of model.operations) {
      for (const parameter of operation.parameters) {
        strings(parameter.type, (use) => {
          if (use.constraints.pattern !== undefined && typeof use.example !== 'string') {
            report(operation.pointer, `Parameter "${parameter.name}" of ${operation.id} has a pattern and must provide an example.`);
          }
        });
      }
    }
  },
};

export const requestStringMaxLength: Rule = {
  id: 'request-string-max-length',
  description: 'Free-text strings accepted in requests declare maxLength.',
  severity: 'warning',
  check({ model, report }) {
    const usage = schemaUsage(model);
    for (const schema of Object.values(model.schemas)) {
      if (schema.kind !== 'object' || !usage.get(schema.name)?.request) continue;
      for (const property of schema.properties) {
        strings(property.type, (use) => {
          const bounded = use.constraints.maxLength !== undefined || use.constraints.pattern !== undefined;
          const formatted = use.type.kind === 'string' && use.type.format !== undefined;
          if (!bounded && !formatted && property.name !== schema.discriminator?.propertyName) {
            report(joinPointer(schema.pointer, 'properties', property.name), `"${schema.name}.${property.name}" is accepted in requests and should declare maxLength.`);
          }
        });
      }
    }
  },
};

export const infoVersion: Rule = {
  id: 'info-version',
  description: 'info.version is a SemVer version equal to the last release; "apifirst release" maintains it.',
  severity: 'error',
  check({ model, releasedVersion, report }) {
    const version = model.info.version;
    if (!semver.valid(version)) {
      report('/info/version', `info.version "${version}" must be a SemVer version (MAJOR.MINOR.PATCH).`);
    } else if (releasedVersion !== undefined && version !== releasedVersion) {
      report('/info/version', `info.version is "${version}" but the last release is "${releasedVersion}". Do not edit it by hand: the next version is computed from the changes.`);
    }
  },
};
