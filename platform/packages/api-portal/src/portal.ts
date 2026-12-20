import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PlatformError } from '@api-first/core';
import { parse } from 'yaml';
import { catalogOfPortals, type Catalog } from './catalog.js';
import { apiPortal } from './generator.js';
import { portalFiles, type SwaggerUiSettings } from './project.js';

/**
 * The corporate portal: the same Swagger UI site as the portal of an API (generator api-portal),
 * with the APIs of several of those portals. It reads no contract and no repository: each contract
 * project generates and deploys the portal of its API, and the corporate portal only lists where
 * they are published. Its page reads the catalog.json of each one in the browser, so a new version
 * of an API shows up without building the corporate portal again.
 *
 * The result is the same Node.js frontend project, which CI/CD builds as a static site.
 */

export interface PortalConfig {
  title: string;
  /** "Try it out": the page calls the servers of the contracts (only https). */
  tryItOut?: boolean;
  /** Name of the npm project of the portal. */
  name?: string;
  /**
   * The published portals of the APIs, in the order of the selector: https addresses (http only on
   * this machine, to try it out) or paths relative to the page, when they are on the same site.
   */
  portals?: string[];
}

export interface PortalResult {
  catalog: Catalog;
  /** Files written, relative to the output directory. */
  files: string[];
  warnings: string[];
}

const CONFIG_FILE = 'portal.yaml';
const NAME = /^[a-z0-9][a-z0-9._-]*$/;
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

const fail = (message: string): never => {
  throw new PlatformError(message);
};

/** The settings of the profile of the generator api-portal: the same Swagger UI and Node.js as the portal of an API. */
const settings = (): SwaggerUiSettings => apiPortal.profiles.at(-1)!.settings;

/**
 * The address of a portal as the catalog keeps it, ending in "/" (the page reads its catalog.json
 * next to it), or why it is not one: an https URL (http only on this machine), or a path relative to
 * the page; with no query, fragment or credentials.
 */
export function portalAddress(value: unknown): { address: string } | { problem: string } {
  if (typeof value !== 'string' || value.trim() === '') return { problem: 'must be the address of a portal' };
  const address = value.trim();
  if (/[?#\\\s]/.test(address)) return { problem: 'must have no query, fragment, backslash or spaces' };
  if (address.startsWith('//')) return { problem: 'must say its protocol (https://…) or be a path relative to the page' };
  if (/^[a-z][a-z0-9+.-]*:/i.test(address)) {
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      return { problem: 'is not a valid URL' };
    }
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.includes(url.hostname))) return { problem: 'must be https (http only for localhost)' };
    if (url.username || url.password) return { problem: 'must have no credentials' };
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    return { address: url.href };
  }
  return { address: address.endsWith('/') ? address : `${address}/` };
}

/** Reads and checks portal.yaml. */
export function loadPortalConfig(file: string): PortalConfig {
  if (!existsSync(file)) fail(`No ${path.basename(file)} found (${file}).`);
  let config: unknown;
  try {
    config = parse(readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`Invalid YAML in ${file}: ${(error as Error).message.split('\n')[0]}`);
  }
  if (config === null || typeof config !== 'object' || Array.isArray(config)) fail(`${file} is invalid: expected an object with a title.`);
  const portal = config as Record<string, unknown>;
  const problems: string[] = [];
  const text = (value: unknown) => typeof value === 'string' && value.trim() !== '';
  for (const key of Object.keys(portal)) if (!['title', 'tryItOut', 'name', 'portals'].includes(key)) problems.push(`unknown property "${key}"`);
  if (!text(portal.title)) problems.push('title must be a non-empty string');
  if (portal.tryItOut !== undefined && typeof portal.tryItOut !== 'boolean') problems.push('tryItOut must be a boolean');
  if (portal.name !== undefined && (typeof portal.name !== 'string' || !NAME.test(portal.name))) problems.push(`name must be an npm package name (${NAME})`);
  if (portal.portals !== undefined && portal.portals !== null) {
    if (!Array.isArray(portal.portals)) problems.push('portals must be a list of the addresses of the published portals');
    else {
      const seen = new Set<string>();
      portal.portals = portal.portals.map((value: unknown, index: number) => {
        const result = portalAddress(value);
        if ('problem' in result) {
          problems.push(`portals[${index}] ${result.problem}`);
          return value;
        }
        if (seen.has(result.address)) problems.push(`portals[${index}]: ${result.address} is listed twice`);
        seen.add(result.address);
        return result.address;
      });
    }
  }
  if (problems.length > 0) fail(`${file} is invalid:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
  if (portal.portals === null) delete portal.portals;
  return portal as unknown as PortalConfig;
}

/**
 * Writes the project of the corporate portal in `out` (replaced if it is a portal written before). A
 * portal without portals is written all the same (its page says it has no APIs), with a warning.
 */
export function writePortal(config: PortalConfig, out: string, version = '0.0.0'): PortalResult {
  const portals = config.portals ?? [];
  const warnings = portals.length === 0 ? ['The portal lists no portal: add the addresses of the published portals of the APIs to portals in portal.yaml.'] : [];
  const catalog = catalogOfPortals(config.title, config.tryItOut === true, portals);
  const files = portalFiles(
    {
      name: config.name ?? 'api-portal',
      version,
      description: portals.length > 0 ? `${config.title}: Swagger UI with the APIs of ${portals.join(', ')}.` : `${config.title}: Swagger UI, with no API yet.`,
      settings: settings(),
      apifirst: { portals, generator: `@api-first/api-portal api-portal/${apiPortal.profiles.at(-1)!.id}` },
    },
    catalog,
    [],
  );
  files.push(['README.md', portalReadme(catalog)]);

  if (existsSync(out)) {
    const manifest = path.join(out, 'package.json');
    const previous = existsSync(manifest) ? (JSON.parse(readFileSync(manifest, 'utf8')) as { apifirst?: { portals?: unknown } }) : undefined;
    if (!Array.isArray(previous?.apifirst?.portals)) fail(`${out} exists and is not a portal written by api-portal: refusing to replace it.`);
    rmSync(out, { recursive: true, force: true });
  }
  for (const [file, content] of files) {
    const target = path.join(out, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return { catalog, files: files.map(([file]) => file).sort(), warnings };
}

function portalReadme(catalog: Catalog): string {
  const portals = catalog.portals ?? [];
  const list = portals.length > 0 ? `Swagger UI con las APIs de estos portales, que la página lee en el navegador:

${portals.map((address) => `- ${address}`).join('\n')}` : 'Swagger UI, todavía sin portales: la página dice que no tiene APIs.';
  return `# ${catalog.title}

Portal corporativo de APIs, escrito por \`api-portal\` (\`@api-first/api-portal\`). **No editar**: se
escribe de nuevo en cada construcción a partir de \`portal.yaml\`.

${list}

La página lee el \`catalog.json\` de cada portal al abrirse: una versión nueva de una API aparece sin
construir este portal de nuevo. Los portales de otro dominio tienen que permitirlo con CORS.

## Construir

\`\`\`bash
npm ci
npm run build   # dist/: el sitio estático
npm test        # construye el sitio y comprueba la página y sus recursos
\`\`\`

\`dist/\` es un sitio estático: se sirve con cualquier servidor de ficheros estáticos.
`;
}

const USAGE = `Usage: api-portal [--config portal.yaml] [--out build/portal] [--version <semver>]

Writes in --out the project of the corporate portal of portal.yaml: Swagger UI with the APIs of the
published portals it lists (the documentation portals of the APIs, generator api-portal of
apifirst), whose catalog.json the page reads in the browser. Build it with npm ci && npm run build.`;

/** The command api-portal. Exit codes like apifirst: 0 done, 2 usage or configuration error. */
export async function portalMain(args: string[], io: { out: (text: string) => void; err: (text: string) => void } = { out: (text) => console.log(text), err: (text) => console.error(text) }): Promise<number> {
  const options: Record<string, string> = {};
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '-h' || arg === '--help') {
      io.out(USAGE);
      return 0;
    }
    const match = /^--(config|out|version)(?:=(.*))?$/.exec(arg);
    const value = match?.[2] ?? args[index + 1];
    if (!match || value === undefined || value === '') {
      io.err(`${match ? `${arg} needs a value` : `Unknown argument ${arg}`}.\n\n${USAGE}`);
      return 2;
    }
    if (match[2] === undefined) index++;
    options[match[1]!] = value;
  }
  try {
    const out = path.resolve(options.out ?? 'build/portal');
    const result = writePortal(loadPortalConfig(path.resolve(options.config ?? CONFIG_FILE)), out, options.version);
    for (const warning of result.warnings) io.err(`warning: ${warning}`);
    const portals = result.catalog.portals ?? [];
    const summary = portals.length === 0 ? 'no portal' : `${portals.length} portal${portals.length === 1 ? '' : 's'} (${portals.join(', ')})`;
    io.out(`Portal "${result.catalog.title}" in ${path.relative(process.cwd(), out) || '.'}: ${summary}. Build it with npm ci && npm run build.`);
    return 0;
  } catch (error) {
    if (error instanceof PlatformError) {
      io.err(error.message);
      return 2;
    }
    throw error;
  }
}
