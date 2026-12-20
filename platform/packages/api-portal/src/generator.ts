import type { GenerateContext, Generator } from '@api-first/core/sdk';
import { catalogOf, siteVersions } from './catalog.js';
import { portalFiles, readme, type PortalLayout, type SwaggerUiSettings } from './project.js';

/** Node.js of the platform (its .tool-versions and images): the portal builds with the same major. */
const NODE_VERSION = '26.15.0';
const NODE_MAJOR = NODE_VERSION.split('.')[0]!;

interface SwaggerUiOptions {
  title?: string;
  tryItOut?: boolean;
}

function layoutOf(context: GenerateContext<SwaggerUiSettings>): PortalLayout {
  const options = context.target.options as SwaggerUiOptions;
  const artifact = context.target.artifact as { name?: string };
  return {
    name: artifact.name ?? `${context.project}-${context.target.id}`,
    api: context.project,
    title: options.title ?? context.model.info.title,
    tryItOut: options.tryItOut === true,
    node: context.target.language.version.split('.')[0]!,
  };
}

async function generate(context: GenerateContext<SwaggerUiSettings>): Promise<void> {
  const layout = layoutOf(context);
  const versions = siteVersions(layout.api, await context.releases(), { version: context.version, openapi: context.contract.openapi });
  const catalog = catalogOf(layout.api, layout.title, layout.tryItOut, versions);

  const files = portalFiles(
    {
      name: layout.name,
      version: context.version.semver,
      description: `Documentation portal of ${layout.title} (Swagger UI) with every published version of the contract ${context.project}.`,
      ...(context.license ? { license: context.license } : {}),
      settings: context.target.profile.settings,
      apifirst: {
        contract: context.project,
        contractVersion: context.contract.version,
        contractDigest: context.contract.digest,
        generator: `${context.generator.module}@${context.generator.moduleVersion} ${context.generator.id}/${context.target.profile.id}`,
      },
    },
    catalog,
    versions,
  );
  for (const [file, content] of files) context.write(file, content);
  context.write('README.md', readme(context, layout, versions, catalog));

  context.artifact({
    // A static site: CI/CD deploys it, nothing is published to a registry.
    ecosystem: 'static',
    coordinates: { name: layout.name },
    version: context.version.semver,
    toolchain: { node: layout.node },
  });
}

export const apiPortal: Generator<SwaggerUiSettings> = {
  id: 'api-portal',
  kind: 'docs',
  language: 'nodejs',
  languageVersion: NODE_MAJOR,
  description: 'Documentation portal of the API: Swagger UI with every published version of the contract (its git tags), latest and dev, as a Node.js frontend project that builds a static site. A corporate portal (the api-portal command) gathers the published portals of several APIs.',
  // Swagger UI documents the webhooks of the contract like its operations.
  features: ['events'],
  // The profile is the engine of the portal: Swagger UI 5.
  profiles: [
    {
      id: 'swagger-ui5',
      description: 'Swagger UI 5 (swagger-ui-dist), built with Node.js 26',
      language: '>=26 <27',
      settings: {
        node: NODE_VERSION,
        swaggerUi: '5.36.0',
        packages: {
          'node_modules/@scarf/scarf': {
            version: '1.4.0',
            resolved: 'https://registry.npmjs.org/@scarf/scarf/-/scarf-1.4.0.tgz',
            integrity: 'sha512-xxeapPiUXdZAE3che6f3xogoJPeZgig6omHEy1rIY5WVsB3H2BHNnZH+gHG6x91SCWyQCzWGsuL2Hh3ClO5/qQ==',
            hasInstallScript: true,
            license: 'Apache-2.0',
          },
          'node_modules/swagger-ui-dist': {
            version: '5.36.0',
            resolved: 'https://registry.npmjs.org/swagger-ui-dist/-/swagger-ui-dist-5.36.0.tgz',
            integrity: 'sha512-Lt6/Kb0gXmLdiabLhvso4VdJP9V7qJWB0zh0gzeXUV3+CMOTzMmvpJRSXN7EAjfwixwmoi9ezDbLHiexC7lA9A==',
            license: 'Apache-2.0',
            dependencies: { '@scarf/scarf': '=1.4.0' },
          },
        },
      },
    },
  ],
  artifactSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      name: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]*$', maxLength: 214 },
    },
  },
  optionsSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 200 },
      tryItOut: { type: 'boolean' },
    },
  },
  generate,
};
