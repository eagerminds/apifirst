import type { ApiModel, Finding } from '../model/types.js';
import { joinPointer } from '../util/pointer.js';
import { isObject } from '../util/stable.js';
import type { Rule, RuleSetting } from './rule.js';

/** Id of the findings about the exceptions declared in apifirst.yaml (unknown rule, missing element...). */
export const EXCEPTION_RULE = 'config/standards-exception';

/** Id of the warning given for an exception that silences nothing; its severity is configurable. */
export const UNUSED_EXCEPTION_RULE = 'unused-standards-exception';

/** Elements of the contract an exception can name. */
export const EXCEPTION_TARGETS = ['operation', 'path', 'schema', 'event'] as const;
export type ExceptionTarget = (typeof EXCEPTION_TARGETS)[number];

/**
 * An exception as written in standards.exceptions of apifirst.yaml: the rules that do not apply to
 * one element of the contract, and why. The contract itself stays standard OpenAPI.
 */
export interface ExceptionDeclaration {
  rules: string[];
  reason: string;
  operation?: string;
  path?: string;
  schema?: string;
  event?: string;
}

/** A valid exception, with the findings of the standards it silences. */
export interface StandardsException {
  /** Position in standards.exceptions. */
  index: number;
  target: { kind: ExceptionTarget; name: string };
  rules: string[];
  reason: string;
  silenced: Finding[];
}

export interface StandardsSettings {
  rules?: Record<string, RuleSetting>;
  exceptions?: ExceptionDeclaration[];
}

export interface ExceptionScan {
  exceptions: StandardsException[];
  /** Errors in the declarations themselves, at pointers of apifirst.yaml (/standards/exceptions/0). */
  findings: Finding[];
  /** Tells whether a finding of the standards is silenced, recording it in its exception. */
  exempts(finding: Finding): boolean;
}

/** Pointer, in apifirst.yaml, of an exception declaration. */
export function exceptionPointer(index: number): string {
  return joinPointer('/standards/exceptions', index);
}

/**
 * The parts of the bundled document an element covers: findings at those pointers, or inside them,
 * are the element's. An event covers its webhooks entry and the path item it may point to.
 */
function elementPointers(kind: ExceptionTarget, name: string, model: ApiModel, document: Record<string, unknown>): string[] {
  switch (kind) {
    case 'operation': {
      const operation = model.operations.find((candidate) => candidate.id === name);
      return operation ? [operation.pointer] : [];
    }
    case 'path':
      return isObject(document.paths) && isObject(document.paths[name]) ? [joinPointer('/paths', name)] : [];
    case 'schema': {
      const schema = model.schemas[name];
      return schema ? [schema.pointer] : [];
    }
    case 'event': {
      const event = model.events.find((candidate) => candidate.name === name);
      if (!event) return [];
      const item = event.pointer.slice(0, event.pointer.lastIndexOf('/'));
      return [...new Set([joinPointer('/webhooks', name), item])];
    }
  }
}

const NOUNS: Record<ExceptionTarget, string> = { operation: 'operation with operationId', path: 'path', schema: 'schema', event: 'event' };

/**
 * Resolves the exceptions declared in apifirst.yaml against the contract and checks them. Declarations
 * with errors are reported and silence nothing.
 */
export function scanExceptions(declarations: ExceptionDeclaration[], model: ApiModel, document: Record<string, unknown>, rules: Rule[]): ExceptionScan {
  const known = new Map(rules.map((rule) => [rule.id, rule]));
  const exceptions: Array<StandardsException & { pointers: string[] }> = [];
  const findings: Finding[] = [];

  declarations.forEach((declaration, index) => {
    const pointer = exceptionPointer(index);
    const errors: string[] = [];
    // The configuration schema guarantees exactly one element.
    const kind = EXCEPTION_TARGETS.find((candidate) => declaration[candidate] !== undefined)!;
    const name = declaration[kind]!;
    const pointers = elementPointers(kind, name, model, document);
    if (pointers.length === 0) errors.push(`The contract has no ${NOUNS[kind]} "${name}".`);
    for (const id of declaration.rules) {
      const rule = known.get(id);
      if (id.startsWith('structure/') || id.startsWith('model/') || id.startsWith('target/')) {
        errors.push(`"${id}" cannot be exempted: it checks what the contract needs to be generated. Fix the contract.`);
      } else if (!rule) errors.push(`"${id}" is not a rule of the standards (apifirst describe lists them).`);
      else if (rule.exceptions === false) errors.push(`Rule "${id}" admits no exceptions.`);
    }
    if (errors.length > 0) {
      for (const message of errors) findings.push({ rule: EXCEPTION_RULE, severity: 'error', pointer, message });
      return;
    }
    exceptions.push({ index, target: { kind, name }, rules: declaration.rules, reason: declaration.reason.trim(), silenced: [], pointers });
  });

  return {
    exceptions,
    findings,
    exempts(finding) {
      const exception = exceptions.find(
        (candidate) =>
          candidate.rules.includes(finding.rule) && candidate.pointers.some((pointer) => finding.pointer === pointer || finding.pointer.startsWith(`${pointer}/`)),
      );
      if (!exception) return false;
      exception.silenced.push(finding);
      return true;
    },
  };
}

/** One warning per rule an exception lists without silencing any of its findings. */
export function unusedExceptions(exceptions: StandardsException[], settings: StandardsSettings): Finding[] {
  const setting = settings.rules?.[UNUSED_EXCEPTION_RULE];
  const severity = (typeof setting === 'string' ? setting : setting?.severity) ?? 'warning';
  if (severity === 'off') return [];
  return exceptions.flatMap((exception) =>
    exception.rules
      .filter((rule) => !exception.silenced.some((finding) => finding.rule === rule))
      .map((rule) => ({
        rule: UNUSED_EXCEPTION_RULE,
        severity,
        pointer: exceptionPointer(exception.index),
        message: `The exception to "${rule}" for ${exception.target.kind} "${exception.target.name}" silences nothing; remove it.`,
      })),
  );
}
