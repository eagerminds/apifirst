import type { Project } from '../config/project.js';
import { modelOf, type LoadedContract } from '../contract/load.js';
import { generateLibraries } from '../generate/generate.js';
import type { LoadedModules } from '../modules/loader.js';
import type { Baseline } from './baseline.js';
import { impactOf, maxImpact, sortChanges, type Change, type ChangeLevel, type Impact } from './changes.js';
import { appliesTo, isApproved, isPlaceholder, matchesPattern, type Declaration } from './declarations.js';
import { diffHttp } from './http-diff.js';
import { diffSurfaces, type Surface } from './surface.js';
import { artifactVersion, nextVersion } from './versioning.js';

export interface ReportedChange extends Change {
  /** SemVer impact of the change; null while an unclassified change has no declaration. */
  impact: Impact | null;
  /** Declaration files covering the change. */
  declaredBy: string[];
}

export interface PolicyViolation {
  code: 'undeclared-breaking-change' | 'unclassified-change' | 'declaration-impact-too-low' | 'breaking-change-not-approved' | 'incomplete-declaration';
  message: string;
  changes?: string[];
  declaration?: string;
}

export interface CompatibilityReport {
  schemaVersion: 1;
  project: string;
  /** Last release the contract is compared against; null before the first release. */
  baseline: { version: string; contractDigest: string } | null;
  contract: { digest: string; changed: boolean };
  changes: ReportedChange[];
  summary: Record<ChangeLevel, number>;
  /** `applies` is false for obsolete declarations: none of their changes is detected any more. */
  declarations: Array<{ file: string; summary: string; impact: Impact; applies: boolean; approved: boolean;ticket?: string; approvedBy: string[]; coveredChanges: number }>;
  version: {
    previous: string | null;
    next: string;
    /** `initial` before the first release, `none` when nothing changed since the last one. */
    bump: Impact | 'none' | 'initial';
    /** Impact derived from the detected changes. */
    detected: Impact | null;
    /** Highest impact stated by the change declarations. */
    declared: Impact | null;
  };
  policy: {
    status: 'pass' | 'fail';
    violations: PolicyViolation[];
    warnings: string[];
    /** Input for the approval policy of the CI/CD platform. */
    approval: { required: boolean; reasons: string[]; approvedBy: string[]; tickets: string[] };
  };
}

export interface Analysis {
  report: CompatibilityReport;
  /** Public surfaces of the libraries as they would be generated now. */
  surfaces: Record<string, Surface>;
}

const DEFAULT_INITIAL_VERSION = '1.0.0';

/** Compares the working contract and its generated surfaces with the last release. */
export async function analyzeProject(
  project: Project,
  contract: LoadedContract,
  modules: LoadedModules,
  baseline: Baseline | undefined,
  declarations: Declaration[],
): Promise<Analysis> {
  const initial = project.config.project.initialVersion ?? DEFAULT_INITIAL_VERSION;
  const libraries = await generateLibraries({
    project,
    model: contract.model,
    document: contract.bundle.document,
    contractDigest: contract.digest,
    modules,
    version: artifactVersion(baseline?.info.version ?? initial),
  });
  const surfaces = Object.fromEntries(libraries.map((library) => [library.target.id, library.surface]));

  const detected = baseline ? [...diffHttp(modelOf(baseline.document), contract.model), ...diffSurfaces(baseline.surfaces, surfaces)] : [];
  const report = evaluate(project.config.project.name, contract.digest, baseline, sortChanges(detected), declarations, initial);
  return { report, surfaces };
}

/** Applies declarations and policy to a list of detected changes. Pure: no I/O. */
export function evaluate(
  project: string,
  contractDigest: string,
  baseline: Pick<Baseline, 'info'> | undefined,
  detected: Change[],
  declarations: Declaration[],
  initialVersion: string = DEFAULT_INITIAL_VERSION,
): CompatibilityReport {
  const violations: PolicyViolation[] = [];
  const warnings: string[] = [];
  const covered = new Map<string, number>(declarations.map((declaration) => [declaration.file, 0]));

  const changes: ReportedChange[] = detected.map((change) => {
    const covering = declarations.filter((declaration) => declaration.changes.some((pattern) => matchesPattern(pattern, change.id)));
    for (const declaration of covering) covered.set(declaration.file, covered.get(declaration.file)! + 1);
    const declaredImpact = maxImpact(covering.map((declaration) => declaration.impact));
    return {
      ...change,
      impact: impactOf(change.level) ?? declaredImpact ?? null,
      declaredBy: covering.map((declaration) => declaration.file),
    };
  });

  const breaking = changes.filter((change) => change.level === 'breaking');
  const undeclared = breaking.filter((change) => change.declaredBy.length === 0);
  if (undeclared.length > 0) {
    violations.push({
      code: 'undeclared-breaking-change',
      message: `${undeclared.length} breaking change(s) are not covered by a change declaration with "impact: major".`,
      changes: undeclared.map((change) => change.id),
    });
  }
  const underDeclared = breaking.filter(
    (change) => change.declaredBy.length > 0 && !declarations.some((declaration) => change.declaredBy.includes(declaration.file) && declaration.impact === 'major'),
  );
  if (underDeclared.length > 0) {
    violations.push({
      code: 'declaration-impact-too-low',
      message: `${underDeclared.length} breaking change(s) are covered only by declarations with an impact lower than major.`,
      changes: underDeclared.map((change) => change.id),
    });
  }
  const unclassified = changes.filter((change) => change.level === 'unclassified' && change.declaredBy.length === 0);
  if (unclassified.length > 0) {
    violations.push({
      code: 'unclassified-change',
      message: `${unclassified.length} change(s) cannot be classified automatically; declare their impact in a change declaration.`,
      changes: unclassified.map((change) => change.id),
    });
  }
  // A declaration whose changes are no longer detected (reverted, or superseded by a later pull
  // request) is obsolete: it neither raises the version nor requires an approval.
  const ids = detected.map((change) => change.id);
  const applicable = declarations.filter((declaration) => appliesTo(declaration, ids));
  for (const declaration of declarations) {
    if (!applicable.includes(declaration)) {
      warnings.push(`${declaration.file}: none of its changes is detected; it is ignored (it does not affect the version) and should be deleted.`);
      continue;
    }
    if (isPlaceholder(declaration.summary)) {
      violations.push({
        code: 'incomplete-declaration',
        message: `${declaration.file} still has the placeholder summary of the skeleton; describe the change and its motivation.`,
        declaration: declaration.file,
      });
    }
    if (declaration.impact === 'major' && !isApproved(declaration)) {
      violations.push({
        code: 'breaking-change-not-approved',
        message: `${declaration.file} declares a major change and must record its approval ("approval.ticket" and/or "approval.approvedBy"; placeholders such as TODO do not count).`,
        declaration: declaration.file,
      });
    }
    for (const pattern of declaration.changes) {
      if (!ids.some((id) => matchesPattern(pattern, id))) {
        warnings.push(`${declaration.file}: "${pattern}" does not match any detected change.`);
      }
    }
  }

  const detectedImpact = maxImpact(changes.map((change) => change.impact ?? (change.level === 'unclassified' ? 'major' : undefined)));
  const declaredImpact = maxImpact(applicable.map((declaration) => declaration.impact));
  const impact = maxImpact([detectedImpact, declaredImpact]);

  const majorDeclarations = applicable.filter((declaration) => declaration.impact === 'major');
  const approvalReasons = [...breaking.map((change) => change.id), ...majorDeclarations.filter((declaration) => declaration.changes.length === 0).map((declaration) => declaration.file)];
  const summary: Record<ChangeLevel, number> = { breaking: 0, 'non-breaking': 0, patch: 0, unclassified: 0 };
  for (const change of changes) summary[change.level]++;

  const previous = baseline?.info.version ?? null;
  return {
    schemaVersion: 1,
    project,
    baseline: baseline ? { version: baseline.info.version, contractDigest: baseline.info.contractDigest } : null,
    contract: { digest: contractDigest, changed: baseline ? baseline.info.contractDigest !== contractDigest : true },
    changes,
    summary,
    declarations: declarations.map((declaration) => ({
      file: declaration.file,
      summary: declaration.summary,
      impact: declaration.impact,
      applies: applicable.includes(declaration),
      approved: isApproved(declaration),
      ...(declaration.approval?.ticket ? { ticket: declaration.approval.ticket } : {}),
      approvedBy: declaration.approval?.approvedBy ?? [],
      coveredChanges: covered.get(declaration.file) ?? 0,
    })),
    version: {
      previous,
      next: previous === null ? initialVersion : nextVersion(previous, impact),
      bump: previous === null ? 'initial' : (impact ?? 'none'),
      detected: detectedImpact ?? null,
      declared: declaredImpact ?? null,
    },
    policy: {
      status: violations.length === 0 ? 'pass' : 'fail',
      violations,
      warnings,
      approval: {
        required: approvalReasons.length > 0 || majorDeclarations.length > 0,
        reasons: approvalReasons,
        approvedBy: [...new Set(majorDeclarations.flatMap((declaration) => declaration.approval?.approvedBy ?? []))].sort(),
        tickets: [...new Set(majorDeclarations.flatMap((declaration) => (declaration.approval?.ticket ? [declaration.approval.ticket] : [])))].sort(),
      },
    },
  };
}

/** Change ids a new declaration should cover so the policy passes, and the impact it must state. */
export function pendingDeclaration(report: CompatibilityReport): { ids: string[]; impact: Impact; needsApproval: boolean } | undefined {
  const pending = report.changes.filter(
    (change) =>
      (change.level === 'breaking' && !report.declarations.some((declaration) => change.declaredBy.includes(declaration.file) && declaration.impact === 'major')) ||
      (change.level === 'unclassified' && change.declaredBy.length === 0),
  );
  if (pending.length === 0) return undefined;
  const hasBreaking = pending.some((change) => change.level === 'breaking');
  return { ids: pending.map((change) => change.id), impact: hasBreaking ? 'major' : 'minor', needsApproval: hasBreaking };
}
