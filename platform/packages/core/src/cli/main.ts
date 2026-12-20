import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { analyzeProject, pendingDeclaration, type CompatibilityReport } from '../compat/analyze.js';
import { loadBaseline } from '../compat/baseline.js';
import { declarationTemplate, loadDeclarations } from '../compat/declarations.js';
import { cutRelease } from '../compat/release.js';
import { artifactVersion } from '../compat/versioning.js';
import { loadProject, type Project } from '../config/project.js';
import { loadContract } from '../contract/load.js';
import { buildLibraries, type LibraryBuild } from '../build/build.js';
import { cicdManifest } from '../cicd/cicd.js';
import { generateLibraries, publishedContract } from '../generate/generate.js';
import { defaultRepositories, installedLibrary } from '../install/install.js';
import { writeLibraries, type ArtifactsReport } from '../generate/output.js';
import { loadModules } from '../modules/loader.js';
import { resolveTarget } from '../modules/profiles.js';
import { validateContract, availableRules, type ValidationReport } from '../standards/validate.js';
import { PlatformError, fail } from '../util/errors.js';
import { platformVersion } from '../util/platform.js';
import { toJsonFile, toYamlFile } from '../util/stable.js';

/**
 * Exit codes (part of the stable interface):
 *   0  success
 *   1  the contract does not validate or the compatibility policy fails
 *   2  usage, configuration or environment error
 */
const USAGE = `apifirst ${'<command>'} [options]

Commands
  validate   Check the contract structure, the corporate standards and what each target needs.
  bundle     Write the modular contract as one self-contained document.
  analyze    Compare with the last release: changes, SemVer impact and approval policy.
  generate   Generate the configured libraries.
  build      Test and package the generated libraries with ci-cd, each in the runner image of its toolchain.
  install    Generate, test and install the libraries in the local repositories, to try them before publishing.
  release    Cut a release: stamp the version and refresh the baseline and changelog.
  describe   Show enabled modules, generators, profiles and resolved targets.

CI/CD (eagerminds/ci-cd) builds, tests and publishes the generated libraries with the tools of each
ecosystem (docs/integracion-ci-cd.md): apifirst validates, analyzes and generates. build and install
run the same ci-cd images locally (APIFIRST_CICD_VERSION chooses their version, by default 1).

Common options
  -p, --project <dir>     Contract project directory (default: current directory).
      --format <format>   Output on stdout: text (default) or json.
  -o, --output <path>     Report file (validate, analyze), bundle file or libraries directory.

validate
      --ignore-exceptions Report as if apifirst.yaml declared no exceptions to the standards.

bundle
      --prerelease <id>   Set info.version to the next version with this prerelease identifier
                          (e.g. dev.42), the version generate gives the libraries.
      --version <semver>  Set info.version to this version (with --prerelease, its base).

analyze
      --declare <file>    Write a change declaration skeleton for the undeclared changes.
                          Also writes approval.json: the approvals the changes need, for CI/CD
                          ({"required", "approvers", "reason"}).

generate                  Also writes build/apifirst/projects.json, the manifest of the libraries for
                          the reusable workflow projects.yml of ci-cd.
  -t, --target <id>       Generate only this target (repeatable).
      --kind <kind>       Generate only "server" or "client" libraries.
      --prerelease <id>   Prerelease identifier, e.g. dev.42 or rc.1 (default: release version).
      --version <semver>  Use this version instead of the computed next version.

build
  -t, --target <id>       Build only this library (repeatable).
      --kind <kind>       Build only "server" or "client" libraries.
      --jobs <n>          Libraries built at the same time (default: 1).

install
  -t, --target <id>       Install only this library (repeatable); also --kind and --jobs.
      --prerelease <id>   Prerelease identifier (default: dev.local, e.g. 2.1.0-SNAPSHOT for Maven,
                          2.1.0-dev for Composer, 2.1.0-dev.local for npm), so that a local
                          installation never takes the place of a published release.
      --version <semver>  Install this exact version instead.
      --maven-repository <dir>  Local Maven repository (default: ~/.m2/repository, or APIFIRST_MAVEN_REPOSITORY).
      --local-repository <dir>  Repository of the other ecosystems (default: ~/.apifirst/repository,
                                or APIFIRST_LOCAL_REPOSITORY).

  -h, --help              Show this help.
  -v                      Show the platform version.

Reports are written to <project>/build/apifirst/. Exit codes: 0 ok, 1 findings, 2 error.
`;

export interface Options {
  project: string;
  format: 'text' | 'json';
  output?: string;
  declare?: string;
  target: string[];
  kind?: 'server' | 'client';
  prerelease?: string;
  version?: string;
  ignoreExceptions?: boolean;
  jobs?: number;
  mavenRepository?: string;
  localRepository?: string;
}

export interface Io {
  out(text: string): void;
  err(text: string): void;
}

const reportDir = (project: Project) => path.join(project.buildDir, 'apifirst');

function writeFile(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

async function load(options: Options) {
  const project = loadProject(options.project);
  const modules = await loadModules(project.config.modules, project.dir);
  const contract = await loadContract(project.contractFile, project.dir);
  const baseline = loadBaseline(project.releaseDir);
  const validation = await validateContract(project, contract, modules, baseline?.info.version, { ignoreExceptions: options.ignoreExceptions === true });
  return { project, modules, contract, baseline, validation };
}

/** How the findings of a rule are solved, for the summary. */
function resolution(rule: ValidationReport['summary']['rules'][number]): string {
  if (rule.rule.startsWith('target/')) return `fix the contract: the ${rule.rule.slice('target/'.length)} library cannot be generated as it is`;
  if (rule.rule.startsWith('structure/') || rule.rule.startsWith('model/')) return 'fix the contract: needed to generate the libraries';
  if (rule.rule.startsWith('config/')) return 'fix apifirst.yaml';
  if (rule.admitsExceptions) return 'fix the contract, or declare an exception in apifirst.yaml (standards.exceptions)';
  return 'fix the contract (the rule admits no exceptions)';
}

function printValidation(report: ValidationReport, io: Io): void {
  for (const finding of report.findings) {
    io.out(`${finding.file}${finding.line ? `:${finding.line}` : ''}  ${finding.severity}  ${finding.rule}  ${finding.message}`);
  }
  if (report.exceptions.length > 0) {
    io.out(`Exceptions to the standards (${report.exceptions.length}):`);
    for (const exception of report.exceptions) {
      io.out(`  ${exception.file}${exception.line ? `:${exception.line}` : ''}  ${exception.target.kind} ${exception.target.name}: ${exception.rules.join(', ')}  (${exception.silenced.length} finding(s) silenced)`);
      io.out(`      ${exception.reason}`);
    }
  }
  if (report.summary.rules.length > 0) {
    io.out('Findings by rule:');
    const width = Math.max(...report.summary.rules.map((rule) => rule.rule.length));
    for (const rule of report.summary.rules) {
      const counts = [rule.errors > 0 ? `${rule.errors} error(s)` : '', rule.warnings > 0 ? `${rule.warnings} warning(s)` : ''].filter(Boolean).join(', ');
      io.out(`  ${rule.rule.padEnd(width)}  ${counts}: ${resolution(rule)}`);
    }
  }
  io.out(`${report.valid ? 'Contract is valid' : 'Contract is NOT valid'}: ${report.summary.errors} error(s), ${report.summary.warnings} warning(s).`);
}

function printAnalysis(report: CompatibilityReport, io: Io): void {
  if (!report.baseline) {
    io.out(`No release yet. First release will be ${report.version.next}.`);
    return;
  }
  io.out(`Compared with release ${report.baseline.version}: ${report.changes.length} change(s).`);
  for (const change of report.changes) {
    const targets = change.targets ? ` [${change.targets.join(', ')}]` : '';
    const declared = change.declaredBy.length > 0 ? ` (declared in ${change.declaredBy.join(', ')})` : '';
    io.out(`  ${change.level.padEnd(12)} ${change.id}${targets}${declared}`);
    io.out(`               ${change.message}`);
  }
  io.out(`Version: ${report.version.previous} -> ${report.version.next} (${report.version.bump})`);
  for (const warning of report.policy.warnings) io.out(`Warning: ${warning}`);
  for (const violation of report.policy.violations) {
    io.out(`Policy violation [${violation.code}]: ${violation.message}`);
    for (const id of violation.changes ?? []) io.out(`  - ${id}`);
  }
  if (report.policy.approval.required) {
    const approvers = [...report.policy.approval.tickets, ...report.policy.approval.approvedBy].join(', ') || 'none recorded';
    io.out(`Approval required for breaking changes (recorded: ${approvers}).`);
  }
  io.out(`Policy: ${report.policy.status.toUpperCase()}`);
}

function markdownSummary(report: CompatibilityReport): string {
  const lines = [`## API compatibility: ${report.project}`, ''];
  if (!report.baseline) return `${lines.join('\n')}No release yet. First release will be **${report.version.next}**.\n`;
  lines.push(
    `| | |`,
    `|---|---|`,
    `| Baseline | ${report.baseline.version} |`,
    `| Next version | **${report.version.next}** (${report.version.bump}) |`,
    `| Policy | **${report.policy.status}** |`,
    `| Approval required | ${report.policy.approval.required ? 'yes' : 'no'} |`,
    '',
  );
  if (report.changes.length > 0) {
    lines.push('| Level | Layer | Change |', '|---|---|---|');
    for (const change of report.changes) lines.push(`| ${change.level} | ${change.layer} | ${change.message.replace(/\|/g, '\\|')} |`);
    lines.push('');
  }
  for (const violation of report.policy.violations) lines.push(`- :x: **${violation.code}** — ${violation.message}`);
  return `${lines.join('\n')}\n`;
}

async function validate(options: Options, io: Io): Promise<number> {
  const { project, validation } = await load(options);
  writeFile(options.output ?? path.join(reportDir(project), 'validation-report.json'), toJsonFile(validation));
  if (options.format === 'json') io.out(JSON.stringify(validation, null, 2));
  else printValidation(validation, io);
  return validation.valid ? 0 : 1;
}

async function bundle(options: Options, io: Io): Promise<number> {
  const project = loadProject(options.project);
  const contract = await loadContract(project.contractFile, project.dir);
  const file = options.output ?? path.join(reportDir(project), 'openapi.json');
  let document = contract.bundle.document;
  let stamped = '';
  if (options.prerelease !== undefined || options.version !== undefined) {
    // The version of the libraries of this run: the contract that CI/CD publishes next to them.
    let next = options.version;
    if (next === undefined) {
      const loaded = await load(options);
      if (!loaded.validation.valid) {
        printValidation(loaded.validation, io);
        return 1;
      }
      next = (await analyzeProject(loaded.project, loaded.contract, loaded.modules, loaded.baseline, loadDeclarations(project.changesDir, project.dir))).report.version.next;
    }
    const version = artifactVersion(next, options.prerelease);
    document = JSON.parse(publishedContract(document, version)) as typeof document;
    stamped = `, version ${version.semver}`;
  }
  writeFile(file, /\.ya?ml$/i.test(file) ? toYamlFile(document) : toJsonFile(document));
  io.out(`Bundled ${contract.bundle.files.length} file(s) into ${file} (${contract.digest}${stamped}).`);
  return 0;
}

/**
 * The approvals the changes need, for the pull request check of CI/CD (cicd pr approvals
 * --require-file): each approver (a login, or org/team) must approve; with none, any approval.
 */
function approvalFile(report: CompatibilityReport): string {
  const { approval } = report.policy;
  const tickets = approval.tickets.length > 0 ? ` (tickets: ${approval.tickets.join(', ')})` : '';
  const reason = approval.required ? `${approval.reasons.length} change(s) of ${report.project} need an approval${tickets}.` : '';
  return toJsonFile({ required: approval.required, approvers: approval.approvedBy, reason });
}

async function analyze(options: Options, io: Io): Promise<number> {
  const { project, modules, contract, baseline, validation } = await load(options);
  if (!validation.valid) {
    printValidation(validation, io);
    return 1;
  }
  const { report } = await analyzeProject(project, contract, modules, baseline, loadDeclarations(project.changesDir, project.dir));
  writeFile(options.output ?? path.join(reportDir(project), 'compatibility-report.json'), toJsonFile(report));
  writeFile(path.join(reportDir(project), 'compatibility-report.md'), markdownSummary(report));
  writeFile(path.join(reportDir(project), 'approval.json'), approvalFile(report));

  if (options.declare) {
    const pending = pendingDeclaration(report);
    if (pending) {
      const file = path.resolve(project.dir, options.declare);
      writeFile(file, declarationTemplate(pending.ids, pending.impact, pending.needsApproval));
      io.err(`Wrote a change declaration skeleton to ${file}; complete it and run analyze again.`);
    } else {
      io.err('Nothing to declare: every detected change is classified and declared.');
    }
  }
  if (options.format === 'json') io.out(JSON.stringify(report, null, 2));
  else printAnalysis(report, io);
  return report.policy.status === 'pass' ? 0 : 1;
}

async function generate(options: Options, io: Io): Promise<number> {
  const { project, modules, contract, baseline, validation } = await load(options);
  if (!validation.valid) {
    printValidation(validation, io);
    return 1;
  }
  const { report } = await analyzeProject(project, contract, modules, baseline, loadDeclarations(project.changesDir, project.dir));
  const version = artifactVersion(options.version ?? report.version.next, options.prerelease);

  const libraries = await generateLibraries({
    project,
    model: contract.model,
    document: contract.bundle.document,
    contractDigest: contract.digest,
    modules,
    version,
    targets: options.target,
    ...(options.kind ? { kind: options.kind } : {}),
  });
  const outDir = options.output ? path.resolve(options.output) : path.join(project.buildDir, 'generated');
  const identity = { version: version.base, digest: contract.digest };
  const artifacts = writeLibraries(libraries, project, outDir, identity, version);

  // The bundled contract published with the libraries, the same the server libraries ship.
  writeFile(path.join(reportDir(project), 'openapi.json'), publishedContract(contract.bundle.document, version));
  writeFile(path.join(reportDir(project), 'artifacts.json'), toJsonFile(artifacts));
  writeFile(path.join(reportDir(project), 'projects.json'), toJsonFile(cicdManifest(project, artifacts)));

  if (options.format === 'json') io.out(JSON.stringify(artifacts, null, 2));
  else {
    for (const artifact of artifacts.artifacts) {
      io.out(`${artifact.target.padEnd(28)} ${artifact.ecosystem.padEnd(9)} ${Object.values(artifact.coordinates).join(':')}@${artifact.version}  ->  ${artifact.path}`);
    }
    io.out(`Generated ${artifacts.artifacts.length} librar${artifacts.artifacts.length === 1 ? 'y' : 'ies'} for ${project.config.project.name} ${version.semver}.`);
  }
  for (const library of libraries) for (const warning of library.warnings) io.err(`Warning [${library.target.id}]: ${warning}`);
  return 0;
}

function printBuild(result: LibraryBuild, io: Io): void {
  const status = result.status === 'passed' ? 'PASSED' : 'FAILED';
  io.out(`  ${status.padEnd(8)} ${result.target.padEnd(28)} ${result.seconds.toFixed(1).padStart(6)}s  ${result.detail ?? result.image}`);
}

async function build(options: Options, io: Io): Promise<number> {
  const project = loadProject(options.project);
  if (options.format === 'text') io.out(`Building with ci-cd in Docker, each library in the runner image of its toolchain (logs in ${path.relative(process.cwd(), path.join(reportDir(project), 'build')) || '.'}):`);
  const report = await buildLibraries(project, {
    targets: options.target,
    ...(options.kind ? { kind: options.kind } : {}),
    ...(options.jobs ? { jobs: options.jobs } : {}),
    ...(options.format === 'text' ? { onResult: (result: LibraryBuild) => printBuild(result, io) } : {}),
  });
  const failed = report.results.filter((result) => result.status === 'failed').length;
  if (options.format === 'json') io.out(JSON.stringify(report, null, 2));
  else io.out(`Built ${report.results.length - failed} of ${report.results.length} librar${report.results.length === 1 ? 'y' : 'ies'} (${report.project} ${report.version.semver})${failed > 0 ? `; ${failed} failed` : ''}.`);
  return failed > 0 ? 1 : 0;
}

/**
 * A path as the user of the machine sees it: apifirst may run in the container of the project, with
 * the home directories of the machine mounted in its own (compose.yaml passes APIFIRST_HOST_HOME).
 */
function hostPath(file: string): string {
  const home = homedir();
  const host = process.env.APIFIRST_HOST_HOME;
  if (!host || (file !== home && !file.startsWith(`${home}${path.sep}`))) return file;
  return path.posix.join(host, path.relative(home, file).split(path.sep).join('/'));
}

async function install(options: Options, io: Io): Promise<number> {
  const generated = await generate({ ...options, ...(options.prerelease || options.version ? {} : { prerelease: 'dev.local' }), format: 'text' }, io);
  if (generated !== 0) return generated;
  const project = loadProject(options.project);
  const defaults = defaultRepositories();
  const repositories = { maven: options.mavenRepository ? path.resolve(options.mavenRepository) : defaults.maven, local: options.localRepository ? path.resolve(options.localRepository) : defaults.local };
  io.out(`\nTesting and installing with ci-cd in Docker (logs in ${path.relative(process.cwd(), path.join(reportDir(project), 'build')) || '.'}):`);
  const report = await buildLibraries(project, {
    mode: 'install',
    installed: { repository: repositories.local, maven: repositories.maven },
    targets: options.target,
    ...(options.kind ? { kind: options.kind } : {}),
    ...(options.jobs ? { jobs: options.jobs } : {}),
    onResult: (result) => printBuild(result, io),
  });
  const failed = report.results.filter((result) => result.status === 'failed');
  const artifacts = JSON.parse(readFileSync(path.join(reportDir(project), 'artifacts.json'), 'utf8')) as ArtifactsReport;
  const installed = report.results
    .filter((result) => result.status === 'passed')
    .map((result) => installedLibrary(artifacts.artifacts.find((artifact) => artifact.target === result.target)!, result.packages, repositories, hostPath));
  io.out(`\nInstalled ${installed.length} librar${installed.length === 1 ? 'y' : 'ies'} (${report.project} ${report.version.semver}):`);
  for (const library of installed) {
    io.out(`  ${library.target} ${library.version}`);
    for (const line of library.usage) io.out(`      ${line}`);
  }
  if (failed.length > 0) {
    io.err(`${failed.length} librar${failed.length === 1 ? 'y' : 'ies'} failed and were not installed: ${failed.map((result) => result.target).join(', ')}.`);
    return 1;
  }
  return 0;
}

async function release(options: Options, io: Io): Promise<number> {
  const { project, modules, contract, baseline, validation } = await load(options);
  if (!validation.valid) {
    printValidation(validation, io);
    return 1;
  }
  const declarations = loadDeclarations(project.changesDir, project.dir);
  const { report, surfaces } = await analyzeProject(project, contract, modules, baseline, declarations);
  if (report.policy.status !== 'pass') {
    printAnalysis(report, io);
    return 1;
  }
  const result = await cutRelease(project, modules, report, surfaces, declarations);
  if (options.format === 'json') io.out(JSON.stringify(result, null, 2));
  else io.out(`Released ${project.config.project.name} ${result.version}${result.previous ? ` (previous: ${result.previous})` : ''}. Commit the changes under release/, CHANGELOG.md and the contract.`);
  return 0;
}

async function describe(options: Options, io: Io): Promise<number> {
  const project = loadProject(options.project);
  const modules = await loadModules(project.config.modules, project.dir);
  const description = {
    platform: platformVersion(),
    project: project.config.project.name,
    modules: modules.packs,
    generators: [...modules.generators.values()].map(({ generator, module }) => ({
      id: generator.id,
      module,
      kind: generator.kind,
      language: generator.language,
      description: generator.description,
      profiles: generator.profiles.map((profile) => ({
        id: profile.id,
        language: profile.language,
        ...(profile.framework ? { framework: profile.framework } : {}),
        description: profile.description,
      })),
    })),
    rules: availableRules(modules).map((rule) => ({ id: rule.id, severity: rule.severity, exceptions: rule.exceptions !== false, description: rule.description })),
    targets: project.config.targets.map((target) => {
      const { resolved, generator } = resolveTarget(target, modules);
      return { id: target.id, generator: generator.id, kind: generator.kind, language: resolved.language, ...(target.framework ? { framework: target.framework } : {}), profile: resolved.profile.id };
    }),
  };
  if (options.format === 'json') {
    io.out(JSON.stringify(description, null, 2));
    return 0;
  }
  io.out(`apifirst ${description.platform} — project ${description.project}`);
  io.out('Modules:');
  for (const [name, version] of Object.entries(description.modules)) io.out(`  ${name}@${version}`);
  io.out('Generators:');
  for (const generator of description.generators) {
    io.out(`  ${generator.id} (${generator.kind}, ${generator.language}) — ${generator.description}`);
    for (const profile of generator.profiles) {
      const framework = profile.framework ? `, ${profile.framework.name} ${profile.framework.versions}` : '';
      io.out(`    - ${profile.id}: ${generator.language} ${profile.language}${framework}`);
    }
  }
  io.out('Rules:');
  for (const rule of description.rules) io.out(`  ${rule.id} (${rule.severity}${rule.exceptions ? '' : ', no exceptions'}) — ${rule.description}`);
  io.out('Targets:');
  for (const target of description.targets) {
    const framework = target.framework ? ` + ${target.framework.name} ${target.framework.version}` : '';
    io.out(`  ${target.id}: ${target.generator} [${target.language.name} ${target.language.version}${framework}] -> profile ${target.profile}`);
  }
  return 0;
}

const COMMANDS: Record<string, (options: Options, io: Io) => Promise<number>> = { validate, bundle, analyze, generate, build, install, release, describe };

export async function main(argv: string[], io: Io = { out: (text) => console.log(text), err: (text) => console.error(text) }): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        project: { type: 'string', short: 'p', default: '.' },
        format: { type: 'string', default: 'text' },
        output: { type: 'string', short: 'o' },
        declare: { type: 'string' },
        target: { type: 'string', short: 't', multiple: true, default: [] },
        kind: { type: 'string' },
        prerelease: { type: 'string' },
        version: { type: 'string' },
        'ignore-exceptions': { type: 'boolean', default: false },
        jobs: { type: 'string' },
        'maven-repository': { type: 'string' },
        'local-repository': { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
        v: { type: 'boolean', short: 'v', default: false },
      },
    });
    if (values.v) {
      io.out(platformVersion());
      return 0;
    }
    const command = positionals[0];
    if (values.help || !command) {
      io.out(USAGE);
      return values.help ? 0 : 2;
    }
    const handler = COMMANDS[command];
    if (!handler || positionals.length > 1) fail(`Unknown command "${positionals.join(' ')}". Run "apifirst --help".`);
    if (values.format !== 'text' && values.format !== 'json') fail('--format must be "text" or "json".');
    if (values.kind !== undefined && values.kind !== 'server' && values.kind !== 'client') fail('--kind must be "server" or "client".');
    if (values.jobs !== undefined && !/^[1-9]\d*$/.test(values.jobs)) fail('--jobs must be a positive number.');

    const options: Options = {
      project: values.project,
      format: values.format,
      target: values.target,
      ...(values.output !== undefined ? { output: values.output } : {}),
      ...(values.declare !== undefined ? { declare: values.declare } : {}),
      ...(values.kind !== undefined ? { kind: values.kind } : {}),
      ...(values.prerelease !== undefined ? { prerelease: values.prerelease } : {}),
      ...(values.version !== undefined ? { version: values.version } : {}),
      ...(values['ignore-exceptions'] ? { ignoreExceptions: true } : {}),
      ...(values.jobs !== undefined ? { jobs: Number(values.jobs) } : {}),
      ...(values['maven-repository'] !== undefined ? { mavenRepository: values['maven-repository'] } : {}),
      ...(values['local-repository'] !== undefined ? { localRepository: values['local-repository'] } : {}),
    };
    return await handler(options, io);
  } catch (error) {
    if (error instanceof PlatformError || (error as { code?: string }).code?.startsWith('ERR_PARSE_ARGS')) {
      io.err(`apifirst: ${(error as Error).message}`);
      return 2;
    }
    io.err(`apifirst: unexpected error\n${(error as Error).stack ?? String(error)}`);
    return 2;
  }
}
