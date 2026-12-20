#!/usr/bin/env node
/**
 * Creates a corporate API portal: a Node.js project whose portal.yaml lists the published
 * documentation portals of the APIs (generator api-portal of apifirst, one per contract project),
 * and from which the api-portal command (@api-first/api-portal) writes and builds a static site with
 * Swagger UI that gathers their APIs in the browser. It comes with no portal, and with no
 * deployment: the project chooses where the site goes. Optionally, a GitHub Actions pipeline that
 * tests and packages it with the reusable workflow project.yml of the corporate CI/CD
 * (eagerminds/ci-cd).
 *
 * Usage: npm create @api-first/api-portal <directory> -- [options]
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const archetypeDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const templateDir = path.join(archetypeDir, 'template');

/** The archetype is released with the platform, with the same version: new portals use that one. */
export const PLATFORM_VERSION = JSON.parse(readFileSync(path.join(archetypeDir, 'package.json'), 'utf8')).version;

/** Node.js LTS of the development and CI/CD image of new portals (the platform's .tool-versions). */
export const NODE_VERSION = '26.15.0';

/** The platform packages a portal uses: api-portal writes the site, with core (its peer dependency). */
const PACKAGES = ['@api-first/core', '@api-first/api-portal'];

const USAGE = `Usage: npm create @api-first/api-portal <directory> -- [options]

  --title <title>      Title of the portal (default: derived from the directory name)
  --platform <ref>     Version of the @api-first packages, or the path of a platform checkout (default: ${PLATFORM_VERSION})
  --ci <provider>      Pipeline: github (GitHub Actions with eagerminds/ci-cd) or none (default: github)`;

class UsageError extends Error {}

/** Pipelines new portals can start with: the files of each one in the template. */
const PIPELINES = {
  github: { files: ['.github'] },
  none: { files: [] },
};

/** The CI/CD section of the README of the portal, for each pipeline (documentation, in Spanish). */
const CI_SECTIONS = {
  github: `\`.github/workflows/portal.yml\` llama al workflow reutilizable \`project.yml\` de ci-cd
(\`eagerminds/ci-cd\`), en la imagen de Node.js del \`.tool-versions\`, con cada pull request y con cada push
a la rama principal:

- \`cicd test\` ejecuta \`npm test\`, que escribe el portal con los portales de \`portal.yaml\`, lo
  construye y lo comprueba;
- \`cicd package\` ejecuta \`npm run build\` y empaqueta \`build/portal/dist\` como sitio estático.

El portal no se publica como paquete y el workflow no lo despliega. Para desplegarlo, se añade al
workflow el destino de \`cicd deploy\` (entradas \`deploy\` y \`environment\` de \`project.yml\`) o un job
propio que suba \`build/portal/dist\` donde decida el proyecto. Detalles en la documentación de ci-cd
(\`docs/operaciones.md\`).`,
  none: `El portal no trae pipeline. En CI/CD basta con Node.js:

\`\`\`bash
npm ci
npm test         # escribe el portal, lo construye y lo comprueba
npm run build    # build/portal/dist: el sitio estático que se despliega
\`\`\``,
};

const NAME = /^[a-z0-9][a-z0-9._-]*$/;

const capitalize = (word) => word.charAt(0).toUpperCase() + word.slice(1);

function readOptions(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        title: { type: 'string' },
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
  if (!NAME.test(project)) throw new UsageError(`The directory name "${project}" is the name of the npm project: lower-case letters, digits, ".", "_" and "-", like "api-portal".`);
  if (values.title !== undefined && values.title.trim() === '') throw new UsageError('The title cannot be empty.');
  if (!PIPELINES[values.ci]) throw new UsageError(`Unknown --ci "${values.ci}": ${Object.keys(PIPELINES).join(', ')}.`);
  return {
    dir,
    project,
    title: values.title ?? project.split(/[-._]/).filter(Boolean).map((word) => (word === 'api' || word === 'apis' ? word.toUpperCase() : capitalize(word))).join(' '),
    platform: values.platform,
    ci: values.ci,
  };
}

/** Absolute path of the platform checkout `--platform` points to, if it is not a version. */
function platformCheckout(portal) {
  const checkout = path.resolve(portal.platform);
  return existsSync(path.join(checkout, 'packages')) ? checkout : undefined;
}

/** Dependency reference of a platform package: a version, or a link to a platform checkout. */
function platformReference(portal, packageName) {
  const checkout = platformCheckout(portal);
  if (!checkout) return portal.platform;
  return `file:${path.relative(portal.dir, path.join(checkout, 'packages', packageName)).split(path.sep).join('/')}`;
}

function packageJson(portal) {
  return {
    name: portal.project,
    version: '0.0.0',
    private: true,
    description: `${portal.title}: Swagger UI with the APIs of the published portals of portal.yaml.`,
    type: 'module',
    scripts: {
      portal: 'api-portal --config portal.yaml --out build/portal',
      build: 'npm run portal && npm ci --prefix build/portal && npm run build --prefix build/portal',
      test: 'npm run portal && npm ci --prefix build/portal && npm test --prefix build/portal',
      start: 'node scripts/serve.mjs',
    },
    devDependencies: Object.fromEntries(PACKAGES.map((name) => [name, platformReference(portal, name.split('/')[1])])),
  };
}

/**
 * Compose file that runs the portal in its Node.js image (Dockerfile), with the project mounted. A
 * platform checkout linked with `file:` is mounted too, project and checkout at their own paths, so
 * that the relative links of node_modules resolve.
 */
function composeYaml(portal) {
  const checkout = platformCheckout(portal);
  const workdir = checkout ? portal.dir : '/workspace';
  const quote = (value) => JSON.stringify(value);
  return [
    '# Development environment: Node.js in Docker (Dockerfile), nothing else is needed on the machine.',
    '#',
    '#   docker compose run --rm node npm install',
    '#   docker compose run --rm node npm test',
    '#   docker compose run --rm --service-ports node npm start    # http://localhost:8080',
    'services:',
    '  node:',
    '    build: .',
    `    working_dir: ${quote(workdir)}`,
    '    ports:',
    '      - "8080:8080"',
    '    volumes:',
    `      - ${quote(`.:${workdir}`)}`,
    ...(checkout ? ['      # platform checkout linked from package.json', `      - ${quote(`${checkout}:${checkout}`)}`] : []),
    '      - npm-cache:/root/.npm',
    'volumes:',
    '  npm-cache:',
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
  let portal;
  try {
    portal = readOptions(argv);
    if (portal.help) {
      io.out(USAGE);
      return 0;
    }
    if (existsSync(portal.dir) && readdirSync(portal.dir).length > 0) throw new UsageError(`${portal.dir} already exists and is not empty.`);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.err(`${error.message}\n\n${USAGE}`);
    return 2;
  }

  mkdirSync(portal.dir, { recursive: true });
  cpSync(templateDir, portal.dir, { recursive: true });
  // npm leaves .gitignore files out of published packages, so the template carries it without the dot.
  renameSync(path.join(portal.dir, 'gitignore'), path.join(portal.dir, '.gitignore'));
  // Only the chosen pipeline stays.
  for (const [provider, { files }] of Object.entries(PIPELINES)) if (provider !== portal.ci) for (const file of files) rmSync(path.join(portal.dir, file), { recursive: true });
  fill(portal.dir, {
    ...portal,
    titleYaml: JSON.stringify(portal.title),
    ciSection: CI_SECTIONS[portal.ci],
    ciTree: { github: '├── .github/                 pipeline de GitHub Actions (project.yml de eagerminds/ci-cd) y Dependabot\n', none: '' }[portal.ci],
    nodeVersion: NODE_VERSION,
  });
  writeFileSync(path.join(portal.dir, 'package.json'), `${JSON.stringify(packageJson(portal), null, 2)}\n`);
  writeFileSync(path.join(portal.dir, 'compose.yaml'), composeYaml(portal));

  const where = path.relative(process.cwd(), portal.dir) || '.';
  const node = 'docker compose run --rm node';
  io.out(`Created the API portal ${portal.project} (${portal.title}), with no portal yet: add the addresses of the published portals of the APIs to portals in portal.yaml.`);
  io.out(`\nNext steps (in the Node.js container of the portal; only Docker is needed):\n  cd ${where}\n  ${node} npm install\n  ${node} npm test\n  docker compose run --rm --service-ports node sh -c "npm run build && npm start"`);
  return 0;
}

// Run as a command (possibly through the symlink npm creates), not when imported by the tests.
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) process.exit(create(process.argv.slice(2)));
