import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Project } from '../config/project.js';
import { canonicalDocument } from '../contract/bundle.js';
import { loadContract } from '../contract/load.js';
import type { LoadedModules } from '../modules/loader.js';
import { fail } from '../util/errors.js';
import { platformVersion } from '../util/platform.js';
import type { CompatibilityReport, ReportedChange } from './analyze.js';
import { writeBaseline } from './baseline.js';
import type { Declaration } from './declarations.js';
import type { Surface } from './surface.js';

/** Rewrites `info.version` in the root contract file, touching nothing else. */
export function setInfoVersion(file: string, version: string): void {
  const text = readFileSync(file, 'utf8');
  if (/\.json$/i.test(file)) {
    const data = JSON.parse(text) as { info?: { version?: string } };
    if (!data.info) fail(`${file} has no "info" object.`);
    data.info.version = version;
    writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
    return;
  }
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^info:\s*(#.*)?$/.test(line));
  for (let index = start + 1; start !== -1 && index < lines.length; index++) {
    const line = lines[index]!;
    if (/^\S/.test(line)) break; // next top-level key
    const match = /^(\s+version:\s*)(["']?)[^"'#\s]+\2(.*)$/.exec(line);
    if (match) {
      lines[index] = `${match[1]}${match[2]}${version}${match[2]}${match[3]}`;
      writeFileSync(file, lines.join('\n'));
      return;
    }
  }
  fail(`Cannot find "info.version" in ${file}.`);
}

function changelogSection(version: string, declarations: Declaration[], changes: ReportedChange[]): string {
  const lines = [`## ${version}`, ''];
  for (const declaration of declarations) {
    const approval = declaration.approval ? ` (approval: ${[declaration.approval.ticket, ...declaration.approval.approvedBy].filter(Boolean).join(', ')})` : '';
    lines.push(`- **${declaration.impact}** — ${declaration.summary}${approval}`);
  }
  if (declarations.length > 0) lines.push('');
  const titles: Array<[ReportedChange['level'], string]> = [
    ['breaking', 'Breaking changes'],
    ['unclassified', 'Declared changes'],
    ['non-breaking', 'Compatible changes'],
    ['patch', 'Fixes and documentation'],
  ];
  for (const [level, title] of titles) {
    const group = changes.filter((change) => change.level === level);
    if (group.length === 0) continue;
    lines.push(`### ${title}`, '', ...group.map((change) => `- ${change.message}`), '');
  }
  return lines.join('\n');
}

export interface ReleaseResult {
  version: string;
  previous: string | null;
  consumedDeclarations: string[];
}

/**
 * Cuts a release in the working tree: stamps `info.version`, replaces the baseline under
 * `release/`, extends CHANGELOG.md and removes the consumed change declarations.
 * Committing, tagging and publishing are left to CI/CD.
 */
export async function cutRelease(
  project: Project,
  modules: LoadedModules,
  report: CompatibilityReport,
  surfaces: Record<string, Surface>,
  declarations: Declaration[],
): Promise<ReleaseResult> {
  if (report.policy.status !== 'pass') fail('The compatibility policy does not pass; fix the violations reported by "apifirst analyze" before releasing.');
  if (report.version.bump === 'none') fail(`Nothing to release: no changes since ${report.version.previous}.`);

  const version = report.version.next;
  setInfoVersion(project.contractFile, version);
  const contract = await loadContract(project.contractFile, project.dir);

  writeBaseline(project.releaseDir, {
    info: {
      schemaVersion: 1,
      project: project.config.project.name,
      version,
      contractDigest: contract.digest,
      platform: platformVersion(),
      modules: modules.packs,
    },
    document: canonicalDocument(contract.bundle.document),
    surfaces,
  });

  const changelog = path.join(project.dir, 'CHANGELOG.md');
  const header = '# Changelog\n\n';
  const existing = existsSync(changelog) ? readFileSync(changelog, 'utf8').replace(/^# Changelog\n+/, '') : '';
  // Obsolete declarations are consumed too, but they describe nothing in this release.
  const applicable = declarations.filter((declaration) => report.declarations.some((entry) => entry.file === declaration.file && entry.applies));
  const section = report.baseline ? changelogSection(version, applicable, report.changes) : `## ${version}\n\n- Initial release.\n`;
  writeFileSync(changelog, `${header}${section.trimEnd()}\n${existing ? `\n${existing}` : ''}`);

  for (const declaration of declarations) rmSync(path.join(project.dir, declaration.file), { force: true });
  return { version, previous: report.version.previous, consumedDeclarations: declarations.map((declaration) => declaration.file) };
}
