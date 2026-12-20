#!/usr/bin/env node
/**
 * Creates the base of an apifirst contract project: configuration, a sample modular contract that
 * meets the corporate standards, the scripts to validate, analyze, generate, build, install locally
 * and release, the Node.js container (Dockerfile, compose.yaml) that runs them locally, and a GitHub
 * Actions pipeline that calls the reusable workflow projects.yml of the corporate CI/CD
 * (eagerminds/ci-cd): apifirst generates the libraries and the documentation portal, ci-cd tests,
 * packages and publishes each one in the image of its toolchain and deploys the portal.
 *
 * Usage: npm create @api-first/api <directory> -- [options]
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const archetypeDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const templateDir = path.join(archetypeDir, 'template');

/** The archetype is released with the platform, with the same version: new projects use that one. */
export const PLATFORM_VERSION = JSON.parse(readFileSync(path.join(archetypeDir, 'package.json'), 'utf8')).version;

/** Node.js LTS of the development and CI/CD image of new projects (the platform's .tool-versions). */
export const NODE_VERSION = '26.15.0';

const USAGE = `Usage: npm create @api-first/api <directory> -- [options]

  --name <name>            Logical name of the contract, in kebab-case (default: the directory name without "-contracts")
  --title <title>          Title of the API (default: derived from the name)
  --organization <name>    Organization that owns the coordinates of the libraries (default: eagerminds)
  --domain <domain>        Internet domain of the organization; reversed, the prefix of the Java coordinates (default: eagerminds.tech for eagerminds, <organization>.com otherwise)
  --targets <ids>          Comma-separated libraries to generate (default: all)
  --initial-version <v>    Version of the first release (default: 0.1.0)
  --license <spdx>         License of the generated libraries, as an SPDX expression (default: none, proprietary)
  --platform <ref>         Version of the @api-first packages, or the path of a platform checkout (default: ${PLATFORM_VERSION})
  --ci <provider>          Pipeline: github (GitHub Actions with eagerminds/ci-cd) or none (default: github)

Targets: java-server, java-client, php-server, php-client, hono-server, typescript-client, angular-client, react-client, javascript-client, swift-client, docs`;

class UsageError extends Error {}

/** Pipelines new projects can start with: the files of each one in the template. */
const PIPELINES = {
  github: { files: ['.github'] },
  none: { files: [] },
};

/** Libraries a project can start with: one per technology the platform generates. */
const TARGETS = {
  'java-server': (api) => ({
    module: '@api-first/java',
    description: 'Java 25 + Spring Boot 4.2',
    yaml: [
      'generator: java-spring-server',
      'language: { name: java, version: "25" }',
      'framework: { name: spring-boot, version: "4.2" }',
      'artifact:',
      `  groupId: ${api.javaPrefix}.${api.segment}`,
      `  artifactId: ${api.name}-server`,
      `  package: ${api.javaPrefix}.${api.segment}.server`,
    ],
  }),
  'java-client': (api) => ({
    module: '@api-first/java',
    description: 'Java 25',
    yaml: [
      'generator: java-client',
      'language: { name: java, version: "25" }',
      'artifact:',
      `  groupId: ${api.javaPrefix}.${api.segment}`,
      `  artifactId: ${api.name}-client`,
      `  package: ${api.javaPrefix}.${api.segment}.client`,
    ],
  }),
  'php-server': (api) => ({
    module: '@api-first/php',
    description: 'PHP 8.5, sin framework',
    yaml: ['generator: php-server', 'language: { name: php, version: "8.5" }', 'artifact:', `  name: ${api.organization}/${api.name}-server`, `  namespace: ${api.phpNamespace}\\Server`],
  }),
  'php-client': (api) => ({
    module: '@api-first/php',
    description: 'PHP 8.5',
    yaml: ['generator: php-client', 'language: { name: php, version: "8.5" }', 'artifact:', `  name: ${api.organization}/${api.name}-client`, `  namespace: ${api.phpNamespace}\\Client`],
  }),
  'hono-server': (api) => ({
    module: '@api-first/typescript',
    description: 'Hono 4 + TypeScript 7.0',
    yaml: [
      'generator: typescript-hono-server',
      'language: { name: typescript, version: "7.0" }',
      'framework: { name: hono, version: "4" }',
      'artifact:',
      `  name: "@${api.organization}/${api.name}-hono-server"`,
    ],
  }),
  'typescript-client': (api) => ({
    module: '@api-first/typescript',
    description: 'TypeScript 7.0 para backends (Node.js), sin framework',
    yaml: ['generator: typescript-client', 'language: { name: typescript, version: "7.0" }', 'artifact:', `  name: "@${api.organization}/${api.name}-client"`],
  }),
  'angular-client': (api) => ({
    module: '@api-first/typescript',
    description: 'Angular 22 + TypeScript 6.0',
    yaml: [
      'generator: typescript-angular-client',
      'language: { name: typescript, version: "6.0" }',
      'framework: { name: angular, version: "22" }',
      'artifact:',
      `  name: "@${api.organization}/${api.name}-angular"`,
    ],
  }),
  'react-client': (api) => ({
    module: '@api-first/typescript',
    description: 'React 19 + TypeScript 7.0',
    yaml: [
      'generator: typescript-react-client',
      'language: { name: typescript, version: "7.0" }',
      'framework: { name: react, version: "19" }',
      'artifact:',
      `  name: "@${api.organization}/${api.name}-react"`,
    ],
  }),
  'javascript-client': (api) => ({
    module: '@api-first/typescript',
    description: 'ECMAScript 2017: un fichero UMD sin bundler (páginas, Cordova, CommonJS, AMD)',
    yaml: ['generator: javascript-client', 'language: { name: javascript, version: "2017" }', 'artifact:', `  name: "@${api.organization}/${api.name}-js"`],
  }),
  'swift-client': (api) => ({
    module: '@api-first/swift',
    description: 'Swift 6.4 (iOS, macOS y Linux)',
    yaml: ['generator: swift-client', 'language: { name: swift, version: "6.4" }', 'artifact:', `  scope: ${api.organization}`, `  name: ${api.name}-client`],
  }),
  docs: (api) => ({
    module: '@api-first/api-portal',
    description: 'Portal de documentación: Swagger UI con todas las versiones publicadas del contrato (sitio estático)',
    yaml: ['generator: api-portal', 'artifact:', `  name: ${api.name}-docs`, 'options:', `  title: ${JSON.stringify(api.title)}`, '  tryItOut: true'],
  }),
};

const capitalize = (word) => word.charAt(0).toUpperCase() + word.slice(1);

/** The CI/CD section of the README of the project, for each pipeline (documentation, in Spanish). */
const CI_SECTIONS = {
  github: `\`.github/workflows/apifirst.yml\` es el pipeline de GitHub Actions del proyecto: llama al workflow
reutilizable \`projects.yml\` de ci-cd (\`eagerminds/ci-cd\`). apifirst valida, analiza y genera; ci-cd
prueba, empaqueta y publica cada librería con las herramientas de su ecosistema, en la imagen de su
toolchain (la elige por el \`.tool-versions\` que apifirst escribe en cada librería), y despliega el
portal de documentación:

- en cada pull request, \`npm run check\` (\`apifirst analyze\`) valida el contrato y analiza su
  compatibilidad; el informe se comenta en la pull request y ci-cd exige las aprobaciones que piden las
  declaraciones (\`build/apifirst/approval.json\`). Cada librería se genera y se prueba, y el portal se
  construye;
- desde la rama principal, además, se publican versiones de desarrollo (\`-SNAPSHOT\` en Maven, \`-dev\`
  en Composer, \`-dev.<ejecución>\` en npm y Swift) y se despliega el portal;
- desde una etiqueta \`v<versión>\`, se publica la release y el portal añade esa versión.

\`apifirst generate\` deja la lista de librerías en \`build/apifirst/projects.json\`, el manifiesto de
\`projects.yml\`.

Dónde se publica cada ecosistema lo deciden las variables \`CICD_PUBLISH_MAVEN\`, \`CICD_PUBLISH_NPM\`,
\`CICD_PUBLISH_COMPOSER\` y \`CICD_PUBLISH_SWIFT\` de la organización o del repositorio (por defecto,
Maven y npm van a GitHub Packages, y Composer y Swift no se publican). La variable \`APIFIRST_DEPLOY\`
dice dónde se despliega el portal, en el environment \`api-docs\`: por ejemplo \`docs: github-pages\` o
\`docs: s3 --bucket <bucket> --distribution-id <id>\` (sin ella, solo se construye). Secretos opcionales:
\`CICD_APPROVALS_TOKEN\` (para que un equipo apruebe a través de sus miembros) y \`NPM_TOKEN\` (npmjs). El
detalle está en la documentación de ci-cd (\`docs/configuracion.md\` y \`docs/operaciones.md\`).`,
  none: `El proyecto no trae pipeline. En CI/CD, apifirst valida, analiza y genera, y cada librería generada
(\`build/generated/<target>\`) es un proyecto Maven, npm, Composer o SwiftPM normal, con su
\`.tool-versions\`, que se prueba y se publica con las herramientas de su ecosistema, por ejemplo con el
workflow reutilizable \`projects.yml\` de ci-cd (\`eagerminds/ci-cd\`) o su action:

\`\`\`bash
docker compose run --rm -T node npm run check                          # validar y analizar
docker compose run --rm -T node npx apifirst generate --prerelease dev.<ejecución>
docker compose run --rm -T node npx apifirst bundle -o build/apifirst/openapi.yaml
\`\`\`

\`build/apifirst/approval.json\` dice qué aprobaciones necesitan los cambios, y
\`build/apifirst/projects.json\`, el directorio y la versión de cada librería. Detalles: \`docs/integracion-ci-cd.md\` de
apifirst.`,
};

/** The pattern of project.license in the apifirst.yaml schema. */
const SPDX_EXPRESSION = /^[A-Za-z0-9.+:()-]+( +(AND|OR|WITH) +[A-Za-z0-9.+:()-]+)*$/;

function readOptions(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        name: { type: 'string' },
        title: { type: 'string' },
        organization: { type: 'string', default: 'eagerminds' },
        domain: { type: 'string' },
        targets: { type: 'string', default: Object.keys(TARGETS).join(',') },
        'initial-version': { type: 'string', default: '0.1.0' },
        license: { type: 'string' },
        platform: { type: 'string', default: PLATFORM_VERSION },
        ci: { type: 'string', default: 'github' },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (error) {
    throw new UsageError(error.message);
  }
  const { values, positionals } = parsed;
  if (values.help) return { help: true };
  if (positionals.length !== 1) throw new UsageError('Expected exactly one directory.');

  const dir = path.resolve(positionals[0]);
  const project = path.basename(dir);
  const name = values.name ?? project.replace(/-contracts$/, '');
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name)) throw new UsageError(`The name "${name}" must be kebab-case, like "orders-api"; pass it with --name.`);
  if (!/^[a-z][a-z0-9]*$/.test(values.organization)) throw new UsageError(`The organization "${values.organization}" must be lower-case letters and digits.`);
  const domain = values.domain ?? (values.organization === 'eagerminds' ? 'eagerminds.tech' : `${values.organization}.com`);
  if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(domain)) throw new UsageError(`The domain "${domain}" must be lower-case labels of letters and digits, like "eagerminds.tech".`);
  if (!/^\d+\.\d+\.\d+$/.test(values['initial-version'])) throw new UsageError(`The initial version "${values['initial-version']}" must be MAJOR.MINOR.PATCH.`);
  if (values.license !== undefined && !SPDX_EXPRESSION.test(values.license)) throw new UsageError(`The license "${values.license}" must be an SPDX expression, like "Apache-2.0" or "MIT".`);
  if (!PIPELINES[values.ci]) throw new UsageError(`Unknown --ci "${values.ci}": ${Object.keys(PIPELINES).join(', ')}.`);

  const targets = values.targets.split(',').map((id) => id.trim()).filter(Boolean);
  const unknown = targets.filter((id) => !TARGETS[id]);
  if (unknown.length > 0) throw new UsageError(`Unknown target(s): ${unknown.join(', ')}. Available: ${Object.keys(TARGETS).join(', ')}.`);
  if (targets.length === 0) throw new UsageError('At least one target is required.');
  if (new Set(targets).size !== targets.length) throw new UsageError('A target is listed twice.');

  // "orders-api" -> words ["orders"]: the part of the name that identifies the API in coordinates.
  const words = name.replace(/-api$/, '').split('-');
  return {
    dir,
    project,
    name,
    title: values.title ?? name.split('-').map((word) => (word === 'api' ? 'API' : capitalize(word))).join(' '),
    organization: values.organization,
    javaPrefix: domain.split('.').reverse().join('.'),
    segment: words.join(''),
    phpNamespace: `${capitalize(values.organization)}\\${words.map(capitalize).join('')}`,
    initialVersion: values['initial-version'],
    license: values.license,
    platform: values.platform,
    ci: values.ci,
    targets,
  };
}

/** Absolute path of the platform checkout `--platform` points to, if it is not a version. */
function platformCheckout(api) {
  const checkout = path.resolve(api.platform);
  return existsSync(path.join(checkout, 'packages')) ? checkout : undefined;
}

/** Dependency reference of a platform package: a version, or a link to a platform checkout. */
function platformReference(api, packageName) {
  const checkout = platformCheckout(api);
  if (!checkout) return api.platform;
  return `file:${path.relative(api.dir, path.join(checkout, 'packages', packageName)).split(path.sep).join('/')}`;
}

/**
 * Compose file that runs the project in its Node.js image (Dockerfile). The project is mounted, so
 * commands work on the files of the machine. A platform checkout linked with `file:` is mounted too,
 * project and checkout at their own paths, so that the relative links of node_modules resolve.
 */
function composeYaml(api) {
  const checkout = platformCheckout(api);
  const workdir = checkout ? api.dir : '/workspace';
  const quote = (value) => JSON.stringify(value);
  return [
    '# Development environment: Node.js in Docker (Dockerfile), nothing else is needed on the machine.',
    '#',
    '#   docker compose run --rm node npm install',
    '#   docker compose run --rm node npm run validate',
    '#   docker compose run --rm node npm run install:local',
    '#',
    '# apifirst build and install run each library in the image of ci-cd of its toolchain, on the',
    '# Docker engine of the machine (its socket), and install them in the local repositories of the',
    '# machine (~/.m2 and ~/.apifirst), where applications and IDEs find them. The images are in GitHub',
    '# Packages: log in once, in the container (the docker-config volume keeps it):',
    '#',
    '#   docker compose run --rm node docker login ghcr.io -u <user of GitHub>',
    'services:',
    '  node:',
    '    build: .',
    `    working_dir: ${quote(workdir)}`,
    '    environment:',
    '      APIFIRST_HOST_HOME: ${HOME}',
    '    volumes:',
    `      - ${quote(`.:${workdir}`)}`,
    ...(checkout ? ['      # platform checkout linked from package.json', `      - ${quote(`${checkout}:${checkout}`)}`] : []),
    '      - npm-cache:/root/.npm',
    '      - docker-config:/root/.docker',
    '      - /var/run/docker.sock:/var/run/docker.sock',
    '      - ${HOME}/.m2:/root/.m2',
    '      - ${HOME}/.apifirst:/root/.apifirst',
    'volumes:',
    '  npm-cache:',
    '  docker-config:',
    '',
  ].join('\n');
}

function packageJson(api, modules) {
  const packages = ['@api-first/core', ...modules];
  return {
    name: api.project,
    version: '0.0.0',
    private: true,
    description: `Contract-first project of ${api.title}.`,
    type: 'module',
    scripts: {
      validate: 'apifirst validate',
      analyze: 'apifirst analyze',
      // The check of CI/CD: analyze validates the contract first.
      check: 'apifirst analyze',
      generate: 'apifirst generate',
      bundle: 'apifirst bundle',
      build: 'apifirst build',
      // Not "install": npm runs a script with that name in its own lifecycle.
      'install:local': 'apifirst install',
      describe: 'apifirst describe',
      release: 'apifirst release',
    },
    devDependencies: Object.fromEntries(packages.map((name) => [name, platformReference(api, name.split('/')[1])])),
  };
}

function apifirstYaml(api, targets, modules) {
  return [
    '# yaml-language-server: $schema=./node_modules/@api-first/core/schemas/apifirst.schema.json',
    '#',
    `# Declarative configuration of the "${api.name}" contract project.`,
    '# Every target is a library: generator, language and version, framework and version, and coordinates.',
    'apiVersion: apifirst/v1',
    '',
    'project:',
    `  name: ${api.name}`,
    '  contract: openapi/openapi.yaml',
    `  initialVersion: ${api.initialVersion}`,
    ...(api.license ? ['  # License of the generated libraries (SPDX); without it they are proprietary.', `  license: ${api.license}`] : []),
    '',
    '# Generation modules. Their versions are pinned in package.json and package-lock.json.',
    'modules:',
    ...modules.map((module) => `  - "${module}"`),
    '',
    'targets:',
    ...targets.flatMap(([id, target], index) => [...(index > 0 ? [''] : []), `  - id: ${id}`, ...target.yaml.map((line) => `    ${line}`)]),
    '',
  ].join('\n');
}

/** Replaces the {{placeholders}} of every template file under `dir`. */
function fill(dir, values) {
  for (const entry of readdirSync(dir)) {
    const file = path.join(dir, entry);
    if (statSync(file).isDirectory()) fill(file, values);
    else writeFileSync(file, readFileSync(file, 'utf8').replace(/\{\{(\w+)\}\}/g, (match, key) => values[key] ?? match));
  }
}

export function create(argv, io = { out: console.log, err: console.error }) {
  let api;
  try {
    api = readOptions(argv);
    if (api.help) {
      io.out(USAGE);
      return 0;
    }
    if (existsSync(api.dir) && readdirSync(api.dir).length > 0) throw new UsageError(`${api.dir} already exists and is not empty.`);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.err(`${error.message}\n\n${USAGE}`);
    return 2;
  }

  const targets = api.targets.map((id) => [id, TARGETS[id](api)]);
  const modules = [...new Set(targets.map(([, target]) => target.module))];

  mkdirSync(api.dir, { recursive: true });
  cpSync(templateDir, api.dir, { recursive: true });
  // npm leaves .gitignore files out of published packages, so the template carries it without the dot.
  renameSync(path.join(api.dir, 'gitignore'), path.join(api.dir, '.gitignore'));
  // Only the chosen pipeline stays.
  for (const [provider, { files }] of Object.entries(PIPELINES)) if (provider !== api.ci) for (const file of files) rmSync(path.join(api.dir, file), { recursive: true });
  fill(api.dir, {
    ...api,
    titleYaml: JSON.stringify(api.title),
    ciSection: CI_SECTIONS[api.ci],
    ciTree: { github: '├── .github/                 pipeline de GitHub Actions (projects.yml de eagerminds/ci-cd) y Dependabot\n', none: '' }[api.ci],
    nodeVersion: NODE_VERSION,
    major: api.initialVersion.split('.')[0],
    targetsTable: ['| Target | Tecnología |', '|---|---|', ...targets.map(([id, target]) => `| \`${id}\` | ${target.description} |`)].join('\n'),
  });
  writeFileSync(path.join(api.dir, 'package.json'), `${JSON.stringify(packageJson(api, modules), null, 2)}\n`);
  writeFileSync(path.join(api.dir, 'apifirst.yaml'), apifirstYaml(api, targets, modules));
  writeFileSync(path.join(api.dir, 'compose.yaml'), composeYaml(api));

  const where = path.relative(process.cwd(), api.dir) || '.';
  const node = 'docker compose run --rm node';
  io.out(`Created ${api.project} (${api.title}) with ${targets.length} target(s): ${api.targets.join(', ')}.`);
  io.out(`\nNext steps (in the Node.js container of the project; only Docker is needed):\n  cd ${where}\n  ${node} npm install\n  ${node} npm run validate\n  ${node} npm run generate`);
  return 0;
}

// Run as a command (possibly through the symlink npm creates), not when imported by the tests.
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) process.exit(create(process.argv.slice(2)));
