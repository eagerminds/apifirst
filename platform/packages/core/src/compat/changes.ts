/**
 * - breaking: existing consumers or implementations can stop working (MAJOR).
 * - non-breaking: backwards compatible addition or relaxation (MINOR).
 * - patch: no effect on behaviour or generated signatures, e.g. documentation (PATCH).
 * - unclassified: the platform cannot tell; a change declaration must state the impact.
 */
export type ChangeLevel = 'breaking' | 'non-breaking' | 'patch' | 'unclassified';

export type Impact = 'major' | 'minor' | 'patch';

export interface Change {
  /** Stable fingerprint; change declarations refer to it. */
  id: string;
  /** `http`: what travels on the wire. `code`: public surface of the generated libraries. */
  layer: 'http' | 'code';
  rule: string;
  level: ChangeLevel;
  /** What changed: an operation, a schema, a generated symbol... */
  subject: string;
  message: string;
  /** Code layer only: targets whose generated library is affected. */
  targets?: string[];
}

const LEVEL_RANK: Record<ChangeLevel, number> = { patch: 0, 'non-breaking': 1, unclassified: 2, breaking: 3 };

export function worstLevel(levels: ChangeLevel[]): ChangeLevel {
  return levels.reduce((worst, level) => (LEVEL_RANK[level] > LEVEL_RANK[worst] ? level : worst), 'patch' as ChangeLevel);
}

const IMPACT_RANK: Record<Impact, number> = { patch: 0, minor: 1, major: 2 };

export function maxImpact(impacts: Array<Impact | undefined>): Impact | undefined {
  let max: Impact | undefined;
  for (const impact of impacts) {
    if (impact && (!max || IMPACT_RANK[impact] > IMPACT_RANK[max])) max = impact;
  }
  return max;
}

/** SemVer impact of a classified change; unclassified changes get theirs from a declaration. */
export function impactOf(level: ChangeLevel): Impact | undefined {
  switch (level) {
    case 'breaking':
      return 'major';
    case 'non-breaking':
      return 'minor';
    case 'patch':
      return 'patch';
    case 'unclassified':
      return undefined;
  }
}

export function sortChanges(changes: Change[]): Change[] {
  return [...changes].sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level] || a.layer.localeCompare(b.layer) || a.id.localeCompare(b.id));
}
