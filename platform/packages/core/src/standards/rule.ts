import type { ApiModel, Finding } from '../model/types.js';

export type Severity = 'error' | 'warning';

export interface RuleContext {
  /** Bundled OpenAPI document, for checks that need details the model does not keep. */
  document: Record<string, unknown>;
  model: ApiModel;
  /** Options given to the rule in the project configuration. */
  options: Record<string, unknown>;
  /** Version of the last release, when the project has one. */
  releasedVersion?: string;
  /** Reports a violation at a JSON pointer of the bundled document. */
  report(pointer: string, message: string): void;
}

/** A corporate standard. Rules are plain objects so module packs can contribute their own. */
export interface Rule {
  id: string;
  description: string;
  /** Default severity; 'off' for a rule that projects enable themselves. */
  severity: Severity | 'off';
  /** false: the rule admits no exceptions (standards.exceptions in apifirst.yaml). */
  exceptions?: boolean;
  check(context: RuleContext): void;
}

export type RuleSetting = 'off' | Severity | { severity?: 'off' | Severity; options?: Record<string, unknown> };

/**
 * Runs the rules with the project settings. A finding for which exempts returns true (an exception
 * declared in the project) is left out.
 */
export function runRules(
  rules: Rule[],
  settings: Record<string, RuleSetting>,
  input: Pick<RuleContext, 'document' | 'model' | 'releasedVersion'>,
  exempts: (finding: Finding) => boolean = () => false,
): Finding[] {
  const findings: Finding[] = [];
  for (const rule of rules) {
    const setting = settings[rule.id];
    const configured = typeof setting === 'string' ? setting : setting?.severity;
    const severity = configured ?? rule.severity;
    if (severity === 'off') continue;
    const options = typeof setting === 'object' ? (setting.options ?? {}) : {};
    rule.check({
      ...input,
      options,
      report: (pointer, message) => {
        const finding: Finding = { rule: rule.id, severity, pointer, message };
        if (!exempts(finding)) findings.push(finding);
      },
    });
  }
  return findings;
}
