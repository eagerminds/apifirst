import semver from 'semver';
import { fail } from '../util/errors.js';
import type { ArtifactVersion } from '../modules/types.js';
import type { Impact } from './changes.js';

/**
 * Next version for a release line. While the major version is 0 (initial development) the
 * impact is shifted down one level, the usual convention: breaking changes bump the minor.
 */
export function nextVersion(previous: string, impact: Impact | undefined): string {
  if (!impact) return previous;
  const parsed = semver.parse(previous);
  if (!parsed) fail(`"${previous}" is not a SemVer version.`);
  const effective: Impact = parsed.major > 0 ? impact : impact === 'major' ? 'minor' : 'patch';
  return semver.inc(previous, effective)!;
}

export function artifactVersion(base: string, prerelease?: string): ArtifactVersion {
  const version = prerelease ? `${base}-${prerelease}` : base;
  if (!semver.valid(version)) fail(`"${version}" is not a valid SemVer version.`);
  const parsed = semver.parse(version)!;
  return {
    semver: version,
    base: `${parsed.major}.${parsed.minor}.${parsed.patch}`,
    ...(parsed.prerelease.length > 0 ? { prerelease: parsed.prerelease.join('.') } : {}),
  };
}
