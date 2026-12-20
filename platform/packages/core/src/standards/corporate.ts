import type { Rule } from './rule.js';
import { eventName, eventSummary } from './rules/events.js';
import {
  enumValueUpperSnakeCase,
  operationIdCamelCase,
  parameterNameCase,
  pathKebabCase,
  propertyNameCamelCase,
  schemaNamePascalCase,
} from './rules/naming.js';
import {
  errorResponseProblemJson,
  notModifiedConditional,
  operationErrorResponses,
  operationSecurity,
  operationSingleTag,
  operationSuccessResponse,
  operationSummary,
  pagination,
  patchMergePatch,
  redirectLocation,
  successResponsesSameSchema,
} from './rules/operations.js';
import { discriminatorMapping, infoVersion, inlineSchemaName, patternRequiresExample, requestStringMaxLength, schemaDescription } from './rules/schemas.js';

/** Corporate standards shipped with the platform. Module packs may add more through `rules`. */
export const corporateRules: Rule[] = [
  infoVersion,
  pathKebabCase,
  operationIdCamelCase,
  schemaNamePascalCase,
  propertyNameCamelCase,
  parameterNameCase,
  enumValueUpperSnakeCase,
  operationSingleTag,
  operationSummary,
  eventName,
  eventSummary,
  operationSuccessResponse,
  successResponsesSameSchema,
  redirectLocation,
  notModifiedConditional,
  operationErrorResponses,
  errorResponseProblemJson,
  operationSecurity,
  pagination,
  patchMergePatch,
  inlineSchemaName,
  discriminatorMapping,
  patternRequiresExample,
  requestStringMaxLength,
  schemaDescription,
];
