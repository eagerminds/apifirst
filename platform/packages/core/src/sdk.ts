/**
 * SDK for module authors: the module contract plus the helpers shared by generators.
 * A module pack imports only from "@api-first/core/sdk".
 */
export {
  MODULE_API_VERSION,
  definePack,
  type ArtifactDescriptor,
  type ArtifactVersion,
  type GenerateContext,
  type Generator,
  type GeneratorFeature,
  type GeneratorKind,
  type ModulePack,
  type Profile,
  type PublishedContract,
  type ResolvedTarget,
} from './modules/types.js';
export type { Rule, RuleContext, Severity } from './standards/rule.js';
export type * from './model/types.js';
export {
  errorResponses,
  eventSchemas,
  isSecured,
  isTriState,
  objectSchema,
  parametersIn,
  payloadSchema,
  primaryContent,
  reachableSchemas,
  schemaUsage,
  successResponse,
  successResponses,
  type SchemaUsage,
} from './model/helpers.js';
export { apiGroups, compactJson, eventConstant, eventSample, isRedirect, mapPath, statusName, viewOf, type ApiGroup, type HeaderView, type OperationView, type OutcomeView } from './sdk/codegen.js';
export { camelCase, kebabCase, pascalCase, snakeCase, upperSnakeCase } from './sdk/naming.js';
export { sampleObject, sampleOf, type SampleMode } from './sdk/samples.js';
export { compareVersions, composerVersion, mavenVersion, npmVersion } from './sdk/versions.js';
export { toYamlFile } from './util/stable.js';
export { PlatformError, fail } from './util/errors.js';
export { joinPointer } from './util/pointer.js';
