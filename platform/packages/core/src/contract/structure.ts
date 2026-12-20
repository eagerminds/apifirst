import { Validator } from '@seriousme/openapi-schema-validator';
import type { Finding } from '../model/types.js';

const SUPPORTED = /^3\.[01]\.\d+$/;

/** Keywords whose failure only restates that some nested branch failed. */
const COMPOSITE_KEYWORDS = new Set(['oneOf', 'anyOf', 'if', 'not', 'unevaluatedProperties']);

/** Validates the bundled document against the official OpenAPI 3.0 / 3.1 JSON Schema. */
export async function validateStructure(document: Record<string, unknown>): Promise<Finding[]> {
  const version = document.openapi;
  if (typeof version !== 'string' || !SUPPORTED.test(version)) {
    return [
      {
        rule: 'structure/openapi-version',
        severity: 'error',
        pointer: '/openapi',
        message: `Unsupported OpenAPI version "${String(version)}"; the platform supports 3.0.x and 3.1.x.`,
      },
    ];
  }

  const result = await new Validator().validate(structuredClone(document));
  if (result.valid) return [];
  if (!Array.isArray(result.errors)) {
    return [{ rule: 'structure/schema', severity: 'error', pointer: '', message: String(result.errors ?? 'Invalid OpenAPI document.') }];
  }

  // Schema validators report every failed branch of the meta-schema. Keep the most specific
  // errors: the ones not explained by another error deeper in the document.
  const errors = result.errors.filter((error) => !COMPOSITE_KEYWORDS.has(error.keyword));
  const candidates = errors.length > 0 ? errors : result.errors;
  const paths = candidates.map((error) => error.instancePath);
  const findings = new Map<string, Finding>();
  for (const error of candidates) {
    if (paths.some((other) => other !== error.instancePath && other.startsWith(`${error.instancePath}/`))) continue;
    const extra = error.keyword === 'additionalProperties' ? ` ("${String(error.params.additionalProperty)}")` : '';
    const message = `${error.message ?? 'is invalid'}${extra}`;
    findings.set(`${error.instancePath}|${message}`, {
      rule: 'structure/schema',
      severity: 'error',
      pointer: error.instancePath,
      message: `Invalid OpenAPI structure: ${message}.`,
    });
  }
  return [...findings.values()];
}
