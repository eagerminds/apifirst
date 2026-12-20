import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { isObject } from '../util/stable.js';
import { fail } from '../util/errors.js';
import type { Impact } from './changes.js';

/**
 * A change declaration is a small YAML file under `changes/`, added in the same pull request as the
 * contract change. It states the impact of what the platform cannot classify, acknowledges
 * breaking changes and records who approved them. Declarations accumulate until the next release.
 *
 *   summary: Remove the legacy cancel endpoint
 *   impact: major
 *   changes:
 *     - "http:operation-removed:POST /orders/{orderId}/cancel"
 *     - "code:symbol-removed:*"
 *   approval:
 *     ticket: ARCH-123
 *     approvedBy: [jane.doe]
 */
export interface Declaration {
  /** File name, relative to the project directory. */
  file: string;
  summary: string;
  impact: Impact;
  /** Change ids covered by the declaration; `*` matches any run of characters. */
  changes: string[];
  approval?: { ticket?: string; approvedBy: string[] };
}

const IMPACTS = new Set(['major', 'minor', 'patch']);

export function loadDeclarations(changesDir: string, projectDir: string): Declaration[] {
  if (!existsSync(changesDir)) return [];
  const declarations: Declaration[] = [];
  for (const name of readdirSync(changesDir).sort()) {
    if (!/\.ya?ml$/.test(name)) continue;
    const file = path.join(changesDir, name);
    const relative = path.relative(projectDir, file).split(path.sep).join('/');
    let data: unknown;
    try {
      data = parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`Invalid YAML in ${relative}: ${(error as Error).message.split('\n')[0]}`);
    }
    if (!isObject(data)) fail(`${relative}: a change declaration must be a YAML mapping.`);
    if (typeof data.summary !== 'string' || data.summary.trim() === '') fail(`${relative}: "summary" is required.`);
    if (typeof data.impact !== 'string' || !IMPACTS.has(data.impact)) fail(`${relative}: "impact" must be major, minor or patch.`);
    const changes = data.changes ?? [];
    if (!Array.isArray(changes) || !changes.every((entry) => typeof entry === 'string')) fail(`${relative}: "changes" must be a list of change ids.`);

    const declaration: Declaration = { file: relative, summary: data.summary.trim(), impact: data.impact as Impact, changes: changes as string[] };
    if (data.approval !== undefined) {
      if (!isObject(data.approval)) fail(`${relative}: "approval" must be a mapping with "ticket" and/or "approvedBy".`);
      const approvedBy = data.approval.approvedBy ?? [];
      if (!Array.isArray(approvedBy) || !approvedBy.every((entry) => typeof entry === 'string')) fail(`${relative}: "approval.approvedBy" must be a list of names.`);
      // Placeholders left from the skeleton ("TODO") do not record an approval.
      const ticket = typeof data.approval.ticket === 'string' && !isPlaceholder(data.approval.ticket) ? data.approval.ticket.trim() : undefined;
      declaration.approval = {
        ...(ticket ? { ticket } : {}),
        approvedBy: (approvedBy as string[]).filter((name) => !isPlaceholder(name)).map((name) => name.trim()),
      };
    }
    declarations.push(declaration);
  }
  return declarations;
}

/** True for empty values and for the placeholders of the skeleton (`TODO …`, `TBD`, `FIXME`). */
export function isPlaceholder(value: string): boolean {
  return /^\s*((TODO|TBD|FIXME)\b.*)?$/is.test(value);
}

/** A declaration applies when it covers some detected change, or when it lists none (behaviour change). */
export function appliesTo(declaration: Declaration, changeIds: string[]): boolean {
  return declaration.changes.length === 0 || declaration.changes.some((pattern) => changeIds.some((id) => matchesPattern(pattern, id)));
}

export function isApproved(declaration: Declaration): boolean {
  return Boolean(declaration.approval && (declaration.approval.ticket || declaration.approval.approvedBy.length > 0));
}

export function matchesPattern(pattern: string, id: string): boolean {
  if (!pattern.includes('*')) return pattern === id;
  const expression = pattern
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${expression}$`).test(id);
}

/** Skeleton of a declaration covering the given change ids, for the author to complete. */
export function declarationTemplate(ids: string[], impact: Impact, needsApproval: boolean): string {
  const lines = [
    '# Change declaration. Complete the summary, keep only the changes this declaration covers',
    '# and commit the file with the contract change.',
    'summary: TODO describe the change and its motivation',
    `impact: ${impact}`,
    'changes:',
    ...ids.map((id) => `  - ${JSON.stringify(id)}`),
  ];
  if (needsApproval) {
    lines.push('# Breaking changes must be approved before merging.', 'approval:', '  ticket: TODO', '  approvedBy: []');
  }
  return `${lines.join('\n')}\n`;
}
