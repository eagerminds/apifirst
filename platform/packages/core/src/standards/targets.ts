import type { Project } from '../config/project.js';
import type { LoadedContract } from '../contract/load.js';
import { generateLibraries } from '../generate/generate.js';
import type { Finding } from '../model/types.js';
import type { LoadedModules } from '../modules/loader.js';
import { resolveTarget } from '../modules/profiles.js';
import { PlatformError } from '../util/errors.js';

/**
 * What each target's generator needs from the contract, found by generating its library in memory:
 * a schema name a language reserves, a construct the generator cannot write. Reported by
 * `apifirst validate` as `target/<id>` errors, instead of being discovered by `apifirst generate`.
 * They are not exceptions to a standard: the library cannot be generated as the contract is.
 */
export async function checkTargets(project: Project, contract: LoadedContract, modules: LoadedModules): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const target of project.config.targets) {
    // A target the configuration cannot resolve (unknown generator, no profile) is a configuration
    // error, raised as such: it is not about the contract.
    resolveTarget(target, modules);
    try {
      await generateLibraries({
        project,
        model: contract.model,
        document: contract.bundle.document,
        contractDigest: contract.digest,
        modules,
        version: { semver: '0.0.0', base: '0.0.0' },
        targets: [target.id],
      });
    } catch (error) {
      if (!(error instanceof PlatformError)) throw error;
      const schema = error.schema !== undefined ? contract.model.schemas[error.schema] : undefined;
      findings.push({ rule: `target/${target.id}`, severity: 'error', pointer: schema?.pointer ?? '', message: error.message.replace(new RegExp(`^Target "${target.id}": `), '') });
    }
  }
  return findings;
}
