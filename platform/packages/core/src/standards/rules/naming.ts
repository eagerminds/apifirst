import { joinPointer } from '../../util/pointer.js';
import type { Rule } from '../rule.js';

const CAMEL = /^[a-z][A-Za-z0-9]*$/;
const PASCAL = /^[A-Z][A-Za-z0-9]*$/;
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const HEADER = /^[A-Z][A-Za-z0-9]*(-[A-Z0-9][A-Za-z0-9]*)*$/;
const UPPER_SNAKE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;

export const pathKebabCase: Rule = {
  id: 'path-kebab-case',
  description: 'Path segments are lowercase kebab-case, path parameters camelCase, and paths have no trailing slash.',
  severity: 'error',
  check({ model, report }) {
    const seen = new Set<string>();
    for (const operation of model.operations) {
      if (seen.has(operation.path)) continue;
      seen.add(operation.path);
      const pointer = joinPointer('/paths', operation.path);
      if (operation.path.length > 1 && operation.path.endsWith('/')) {
        report(pointer, `Path "${operation.path}" must not end with a slash.`);
      }
      for (const segment of operation.path.split('/').filter(Boolean)) {
        const parameter = /^\{(.+)\}$/.exec(segment)?.[1];
        if (parameter !== undefined ? !CAMEL.test(parameter) : !KEBAB.test(segment)) {
          report(pointer, `Segment "${segment}" of "${operation.path}" must be ${parameter !== undefined ? 'a camelCase parameter' : 'lowercase kebab-case'}.`);
        }
      }
    }
  },
};

export const operationIdCamelCase: Rule = {
  id: 'operation-id-camel-case',
  description: 'operationId is camelCase, in operations and events; generated method names derive from it.',
  severity: 'error',
  check({ model, report }) {
    for (const operation of [...model.operations, ...model.events]) {
      if (!CAMEL.test(operation.id)) report(operation.pointer, `operationId "${operation.id}" must be camelCase.`);
    }
  },
};

export const schemaNamePascalCase: Rule = {
  id: 'schema-name-pascal-case',
  description: 'Schema names are PascalCase; generated type names derive from them.',
  severity: 'error',
  check({ model, report }) {
    for (const schema of Object.values(model.schemas)) {
      if (!PASCAL.test(schema.name)) report(schema.pointer, `Schema name "${schema.name}" must be PascalCase.`);
    }
  },
};

export const propertyNameCamelCase: Rule = {
  id: 'property-name-camel-case',
  description: 'Property names are camelCase.',
  severity: 'error',
  check({ model, report }) {
    for (const schema of Object.values(model.schemas)) {
      if (schema.kind !== 'object') continue;
      for (const property of schema.properties) {
        if (!CAMEL.test(property.name)) {
          report(joinPointer(schema.pointer, 'properties', property.name), `Property "${schema.name}.${property.name}" must be camelCase.`);
        }
      }
    }
  },
};

export const parameterNameCase: Rule = {
  id: 'parameter-name-case',
  description: 'Query and path parameters are camelCase; header parameters are Hyphenated-Pascal-Case.',
  severity: 'error',
  check({ model, report }) {
    for (const operation of model.operations) {
      for (const parameter of operation.parameters) {
        const valid = parameter.in === 'header' ? HEADER.test(parameter.name) : CAMEL.test(parameter.name);
        if (!valid) {
          report(operation.pointer, `${parameter.in} parameter "${parameter.name}" of ${operation.id} must be ${parameter.in === 'header' ? 'Hyphenated-Pascal-Case' : 'camelCase'}.`);
        }
      }
    }
  },
};

export const enumValueUpperSnakeCase: Rule = {
  id: 'enum-value-upper-snake-case',
  description: 'String enum values are UPPER_SNAKE_CASE.',
  severity: 'error',
  check({ model, report }) {
    for (const schema of Object.values(model.schemas)) {
      if (schema.kind !== 'enum' || schema.valueType !== 'string') continue;
      for (const value of schema.values) {
        if (!UPPER_SNAKE.test(String(value))) {
          report(schema.pointer, `Value "${value}" of enum "${schema.name}" must be UPPER_SNAKE_CASE.`);
        }
      }
    }
  },
};
