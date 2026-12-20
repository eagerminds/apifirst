import { homedir } from 'node:os';
import path from 'node:path';
import { mavenPath } from '../build/build.js';
import type { ArtifactEntry } from '../generate/output.js';

/**
 * Local repositories: where `apifirst install` leaves the libraries (with `cicd install`, as CI/CD
 * would package them) so that applications on this machine, and their IDE, use them before they are
 * published.
 *
 *   maven  the local Maven repository (~/.m2/repository), which Maven and the IDEs read first
 *   local  ~/.apifirst/repository/<ecosystem>: npm tarballs, a Composer "artifact" repository,
 *          extracted Swift packages and the packages of any other ecosystem
 */
export interface LocalRepositories {
  maven: string;
  local: string;
}

export function defaultRepositories(env: NodeJS.ProcessEnv = process.env): LocalRepositories {
  return {
    maven: path.resolve(env.APIFIRST_MAVEN_REPOSITORY ?? path.join(homedir(), '.m2', 'repository')),
    local: path.resolve(env.APIFIRST_LOCAL_REPOSITORY ?? path.join(homedir(), '.apifirst', 'repository')),
  };
}

export interface InstalledLibrary {
  target: string;
  ecosystem: string;
  version: string;
  /** Where it was installed. */
  location: string;
  /** How an application uses it, one line each. */
  usage: string[];
}

/**
 * Where an installed library is and how an application uses it. `files` are the installed files;
 * `display` turns a path of this machine into the one its user sees (apifirst may run in a container).
 */
export function installedLibrary(artifact: ArtifactEntry, files: string[], repositories: LocalRepositories, display: (file: string) => string = (file) => file): InstalledLibrary {
  const base = { target: artifact.target, ecosystem: artifact.ecosystem, version: artifact.version };
  const coordinates = Object.values(artifact.coordinates).join(':');
  const root = path.join(repositories.local, artifact.ecosystem);
  switch (artifact.ecosystem) {
    case 'maven':
      return {
        ...base,
        location: path.join(repositories.maven, mavenPath(artifact.coordinates, artifact.version)),
        usage: [`Maven/Gradle: ${coordinates}:${artifact.version} (no repository to add: it is in the local Maven repository)`],
      };
    case 'npm': {
      const tarball = files.find((file) => file.endsWith('.tgz')) ?? root;
      return { ...base, location: tarball, usage: [`npm install ${display(tarball)}`] };
    }
    case 'composer':
      return {
        ...base,
        location: root,
        usage: [`composer.json: "repositories": [{ "type": "artifact", "url": "${display(root)}" }]`, `composer require ${artifact.coordinates.name}:${artifact.version}`],
      };
    case 'swift': {
      // cicd install extracts the package in swift/<package name>/<version>/<package name>: SwiftPM
      // names a local package after the last component of its path.
      const first = files.find((file) => file.startsWith(`${root}${path.sep}`));
      const parts = first ? path.relative(root, first).split(path.sep) : [];
      const location = parts.length > 3 ? path.join(root, parts[0]!, parts[1]!, parts[2]!) : root;
      return { ...base, location, usage: [`Package.swift: .package(path: "${display(location)}")`] };
    }
    default: {
      // Where cicd install left its packages (e.g. python/ for the ecosystem pypi): their directory.
      const dirs = [...new Set(files.map((file) => path.dirname(file)))];
      const location = dirs.length === 1 ? dirs[0]! : root;
      return { ...base, location, usage: [`${files.map((file) => path.basename(file)).join(', ')} in ${display(location)}`] };
    }
  }
}
