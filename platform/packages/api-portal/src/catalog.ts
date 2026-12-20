import { compareVersions, type ArtifactVersion, type PublishedContract } from '@api-first/core/sdk';

/**
 * The versions the portal shows and catalog.json, which lists them for the page: APIs, each with its
 * versions. The portal of an API lists its own; a corporate portal lists none and names, in
 * `portals`, the published portals whose catalog.json the page reads.
 *
 * catalog.json is the public format between the portal of an API and the corporate portals that
 * gather it: the page of a corporate portal reads it from the address of each portal, and the `url`
 * of each version relative to it.
 */

export interface CatalogVersion {
  /** What the selector and the links (`?version=`) show: "latest", "dev" or the version itself. */
  name: string;
  version: string;
  /** Contract of the version, relative to the site. */
  url: string;
}

export interface CatalogApi {
  name: string;
  title: string;
  /** Version shown when the link names none. */
  default: string | null;
  versions: CatalogVersion[];
}

export interface Catalog {
  title: string;
  tryItOut: boolean;
  apis: CatalogApi[];
  /**
   * Only in a corporate portal: the addresses of the published portals it gathers (absolute, or
   * relative to the page), ending in "/". The page reads the catalog.json of each one.
   */
  portals?: string[];
}

/** A version in the site, with the bundled contract (JSON text) it serves. */
export interface SiteVersion extends CatalogVersion {
  openapi: string;
}

/** Whether a SemVer version is a prerelease ("1.2.0-rc.1"; build metadata does not count). */
export function isPrerelease(version: string): boolean {
  return version.split('+')[0]!.includes('-');
}

/**
 * The versions of the site, in the order of the selector: `latest` (the highest final release),
 * `dev` (the contract of this run when it is not a release), then every published version from the
 * highest down. The contract of this run, when it is a release, is one of them (it replaces a tag of
 * the same version: it is the same release).
 */
export function siteVersions(api: string, releases: PublishedContract[], current: { version: ArtifactVersion; openapi: string }): SiteVersion[] {
  const published = new Map(releases.map((release) => [release.version, release.openapi]));
  if (!current.version.prerelease) published.set(current.version.semver, current.openapi);
  const ordered = [...published.keys()].sort(compareVersions).reverse();
  const entry = (name: string, version: string, openapi = published.get(version)!): SiteVersion => ({ name, version, url: `contracts/${api}/${name}/openapi.yaml`, openapi });

  const latest = ordered.find((version) => !isPrerelease(version));
  return [
    ...(latest ? [entry('latest', latest)] : []),
    ...(current.version.prerelease ? [entry('dev', current.version.semver, current.openapi)] : []),
    ...ordered.map((version) => entry(version, version)),
  ];
}

/** catalog.json of the portal of one API. */
export function catalogOf(api: string, title: string, tryItOut: boolean, versions: SiteVersion[]): Catalog {
  return {
    title,
    tryItOut,
    apis: [
      {
        name: api,
        title,
        default: versions[0]?.name ?? null,
        versions: versions.map(({ name, version, url }) => ({ name, version, url })),
      },
    ],
  };
}

/** catalog.json of a corporate portal: no APIs of its own, the portals whose APIs the page gathers. */
export function catalogOfPortals(title: string, tryItOut: boolean, portals: string[]): Catalog {
  return { title, tryItOut, apis: [], portals };
}
