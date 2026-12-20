import { readFileSync } from 'node:fs';
import path from 'node:path';
import { LineCounter, parseDocument } from 'yaml';
import type { Project } from '../config/project.js';
import type { LoadedContract } from '../contract/load.js';
import type { Finding } from '../model/types.js';
import type { LoadedModules } from '../modules/loader.js';
import { corporateRules } from './corporate.js';
import { EXCEPTION_RULE, exceptionPointer, scanExceptions, unusedExceptions, type ExceptionTarget } from './exceptions.js';
import { runRules, type Rule } from './rule.js';
import { checkTargets } from './targets.js';

export interface ReportedFinding extends Finding {
  /** Source file: a file of the contract, relative to its root directory, or apifirst.yaml. */
  file: string;
  line?: number;
}

/** An exception to the standards declared in apifirst.yaml, with the findings it silences. */
export interface ReportedException {
  file: string;
  line?: number;
  target: { kind: ExceptionTarget; name: string };
  rules: string[];
  reason: string;
  silenced: ReportedFinding[];
}

/**
 * Findings of one rule, and how they are solved: changing the contract always works; when the rule
 * admits exceptions, an exception in apifirst.yaml is the alternative.
 */
export interface RuleSummary {
  rule: string;
  errors: number;
  warnings: number;
  admitsExceptions: boolean;
}

export interface ValidationReport {
  schemaVersion: 1;
  project: string;
  contract: { openapi: string; title: string; version: string; digest: string; files: string[] };
  valid: boolean;
  summary: { errors: number; warnings: number; exceptions: number; rules: RuleSummary[] };
  findings: ReportedFinding[];
  exceptions: ReportedException[];
}

export interface ValidationOptions {
  /** Report as if the project declared no exceptions (audits). */
  ignoreExceptions?: boolean;
}

export function availableRules(modules: LoadedModules): Rule[] {
  return [...corporateRules, ...modules.rules];
}

/** Rules whose findings can be exempted: the standards, unless a rule says otherwise. */
function admitsExceptions(id: string, rules: Rule[]): boolean {
  const rule = rules.find((candidate) => candidate.id === id);
  return rule !== undefined && rule.exceptions !== false;
}

/** Finds the line of a pointer of apifirst.yaml (/standards/exceptions/2). */
function configLocator(project: Project): (pointer: string) => { file: string; line?: number } {
  const file = path.basename(project.configFile);
  let lines: ((pointer: string) => number | undefined) | undefined;
  return (pointer) => {
    if (!lines) {
      const counter = new LineCounter();
      const document = parseDocument(readFileSync(project.configFile, 'utf8'), { lineCounter: counter });
      lines = (target) => {
        const keys = target.split('/').slice(1).map((key) => (/^\d+$/.test(key) ? Number(key) : key));
        const node = document.getIn(keys, true) as { range?: [number, number, number] } | undefined;
        return node?.range ? counter.linePos(node.range[0]).line : undefined;
      };
    }
    const line = lines(pointer);
    return line === undefined ? { file } : { file, line };
  };
}

/**
 * Applies the structural checks, the corporate standards with the exceptions the project declares,
 * and what each target's generator needs from the contract.
 */
export async function validateContract(
  project: Project,
  contract: LoadedContract,
  modules: LoadedModules,
  releasedVersion?: string,
  options: ValidationOptions = {},
): Promise<ValidationReport> {
  const rules = availableRules(modules);
  const standardsConfig = project.config.standards ?? {};
  const settings = standardsConfig.rules ?? {};
  // Rules run on the model, which is only trustworthy when the document is structurally sound.
  const structural = contract.findings.filter((finding) => finding.rule.startsWith('structure/'));
  const sound = structural.length === 0;
  const scan = sound && !options.ignoreExceptions ? scanExceptions(standardsConfig.exceptions ?? [], contract.model, contract.bundle.document, rules) : undefined;
  const standards = sound
    ? runRules(
        rules,
        settings,
        {
          document: contract.bundle.document,
          model: contract.model,
          ...(releasedVersion !== undefined ? { releasedVersion } : {}),
        },
        scan?.exempts,
      )
    : [];
  // Generators only see a model without errors, as `apifirst generate` would give them.
  const generatable = sound && !contract.findings.some((finding) => finding.severity === 'error');
  const targets = generatable ? await checkTargets(project, contract, modules) : [];
  const declared = scan ? [...scan.findings, ...unusedExceptions(scan.exceptions, standardsConfig)] : [];

  const inConfig = configLocator(project);
  const locate = <T extends { pointer: string }>(finding: T): T & { file: string; line?: number } => ({ ...finding, ...contract.bundle.locate(finding.pointer) });
  const byPosition = (a: ReportedFinding, b: ReportedFinding) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0) || a.rule.localeCompare(b.rule) || a.message.localeCompare(b.message);
  const findings: ReportedFinding[] = [...[...contract.findings, ...standards, ...targets].map(locate), ...declared.map((finding) => ({ ...finding, ...inConfig(finding.pointer) }))];
  findings.sort(byPosition);
  const exceptions: ReportedException[] = (scan?.exceptions ?? []).map((exception) => ({
    ...inConfig(exceptionPointer(exception.index)),
    target: exception.target,
    rules: exception.rules,
    reason: exception.reason,
    silenced: exception.silenced.map(locate).sort(byPosition),
  }));

  const byRule = new Map<string, RuleSummary>();
  for (const finding of findings) {
    const summary = byRule.get(finding.rule) ?? { rule: finding.rule, errors: 0, warnings: 0, admitsExceptions: finding.rule !== EXCEPTION_RULE && admitsExceptions(finding.rule, rules) };
    if (finding.severity === 'error') summary.errors += 1;
    else summary.warnings += 1;
    byRule.set(finding.rule, summary);
  }
  const errors = findings.filter((finding) => finding.severity === 'error').length;
  return {
    schemaVersion: 1,
    project: project.config.project.name,
    contract: {
      openapi: contract.model.openapi,
      title: contract.model.info.title,
      version: contract.model.info.version,
      digest: contract.digest,
      files: contract.bundle.files,
    },
    valid: errors === 0,
    summary: {
      errors,
      warnings: findings.length - errors,
      exceptions: exceptions.length,
      rules: [...byRule.values()].sort((a, b) => b.errors - a.errors || b.warnings - a.warnings || a.rule.localeCompare(b.rule)),
    },
    findings,
    exceptions,
  };
}
