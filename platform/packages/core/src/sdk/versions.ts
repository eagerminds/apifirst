import semver from 'semver';
import type { ArtifactVersion } from '../modules/types.js';

/**
 * Each package ecosystem spells prereleases differently. Generators use these helpers so the same
 * `--prerelease` value works for every library:
 *
 *   --prerelease dev.42   Maven 1.4.0-SNAPSHOT   Composer 1.4.0-dev      npm 1.4.0-dev.42
 *   --prerelease rc.1     Maven 1.4.0-rc.1       Composer 1.4.0-RC1      npm 1.4.0-rc.1
 */
const isDevelopment = (prerelease: string) => /^(dev|snapshot)\b/i.test(prerelease);

export function mavenVersion(version: ArtifactVersion): string {
  if (!version.prerelease) return version.base;
  // Maven sorts unknown qualifiers after the release, so development builds must be SNAPSHOTs.
  return isDevelopment(version.prerelease) ? `${version.base}-SNAPSHOT` : `${version.base}-${version.prerelease}`;
}

export function composerVersion(version: ArtifactVersion): string {
  if (!version.prerelease) return version.base;
  if (isDevelopment(version.prerelease)) return `${version.base}-dev`;
  const [label = '', number = ''] = version.prerelease.split('.');
  const stability = /^rc$/i.test(label) ? 'RC' : /^(alpha|beta)$/i.test(label) ? label.toLowerCase() : 'alpha';
  return `${version.base}-${stability}${/^\d+$/.test(number) ? number : ''}`;
}

export function npmVersion(version: ArtifactVersion): string {
  return version.semver;
}

/** SemVer precedence of two versions (negative, zero or positive), e.g. to sort releases. */
export function compareVersions(a: string, b: string): number {
  return semver.compare(a, b);
}
