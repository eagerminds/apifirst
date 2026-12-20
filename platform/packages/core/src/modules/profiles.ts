import { Ajv } from 'ajv';
import semver from 'semver';
import { fail } from '../util/errors.js';
import type { TargetConfig, Versioned } from '../config/project.js';
import type { LoadedModules } from './loader.js';
import type { Generator, Profile, ResolvedTarget } from './types.js';

function coerce(version: string, what: string): string {
  const coerced = semver.coerce(version);
  if (!coerced) fail(`${what} version "${version}" is not a version number.`);
  return coerced.version;
}

function describe(profile: Profile): string {
  const framework = profile.framework ? `, ${profile.framework.name} ${profile.framework.versions}` : '';
  return `${profile.id} (language ${profile.language}${framework})`;
}

/**
 * Language of a target: the one it gives or, when it leaves it out, the default of its generator.
 * Only generators whose output does not depend on a language version the project chooses have one.
 */
export function targetLanguage(generator: Generator, target: TargetConfig): Versioned {
  if (target.language) return target.language;
  if (generator.languageVersion) return { name: generator.language, version: generator.languageVersion };
  const versions = generator.profiles.map((profile) => profile.language).join(', ');
  fail(`Target "${target.id}": generator "${generator.id}" needs the language of the library: language: { name: ${generator.language}, version: "…" } (its profiles cover ${generator.language} ${versions}).`);
}

/** Picks the first profile of `generator` compatible with the language and framework of a target. */
export function selectProfile(generator: Generator, config: TargetConfig): Profile {
  const target = { ...config, language: targetLanguage(generator, config) };
  if (target.language.name !== generator.language) {
    fail(`Target "${target.id}": generator "${generator.id}" produces ${generator.language}, not ${target.language.name}.`);
  }
  const language = coerce(target.language.version, `Target "${target.id}": language`);
  const framework = target.framework ? coerce(target.framework.version, `Target "${target.id}": framework`) : undefined;

  const match = generator.profiles.find((profile) => {
    if (!semver.satisfies(language, profile.language)) return false;
    if (!profile.framework) return target.framework === undefined;
    return target.framework?.name === profile.framework.name && semver.satisfies(framework!, profile.framework.versions);
  });
  if (match) return match;

  const requested = `${target.language.name} ${target.language.version}${target.framework ? ` with ${target.framework.name} ${target.framework.version}` : ''}`;
  fail(
    `Target "${target.id}": generator "${generator.id}" has no profile for ${requested}.\n` +
      `Available profiles:\n${generator.profiles.map((profile) => `  - ${describe(profile)}`).join('\n')}`,
  );
}

const ajv = new Ajv({ allErrors: true, strict: false, useDefaults: true });

function validateBlock(schema: Record<string, unknown> | undefined, value: Record<string, unknown>, what: string): void {
  if (!schema) return;
  const validate = ajv.compile(schema);
  if (!validate(value)) {
    const details = (validate.errors ?? []).map((error) => `  - ${error.instancePath || '/'} ${error.message}`).join('\n');
    fail(`${what} is invalid:\n${details}`);
  }
}

/** Resolves a configured target against the enabled modules: generator, profile and validated settings. */
export function resolveTarget(target: TargetConfig, modules: LoadedModules): { resolved: ResolvedTarget; generator: Generator; module: string; moduleVersion: string } {
  const entry = modules.generators.get(target.generator);
  if (!entry) {
    const known = [...modules.generators.keys()].sort().join(', ') || '(none)';
    fail(`Target "${target.id}": unknown generator "${target.generator}". Generators provided by the enabled modules: ${known}.`);
  }
  const { generator } = entry;
  const profile = selectProfile(generator, target);
  const artifact = structuredClone(target.artifact ?? {});
  const options = structuredClone(target.options ?? {});
  validateBlock(generator.artifactSchema, artifact, `Target "${target.id}": artifact`);
  validateBlock(generator.optionsSchema, options, `Target "${target.id}": options`);

  return {
    generator,
    module: entry.module,
    moduleVersion: entry.moduleVersion,
    resolved: {
      id: target.id,
      language: targetLanguage(generator, target),
      ...(target.framework ? { framework: target.framework } : {}),
      profile,
      artifact,
      options,
    },
  };
}
