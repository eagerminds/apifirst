import { parse } from 'yaml';
import { artifactVersion } from './compat/versioning.js';
import type { Project, TargetConfig } from './config/project.js';
import { generateLibraries, publishedContract, type GeneratedLibrary } from './generate/generate.js';
import { buildModel } from './model/build.js';
import type { ApiModel } from './model/types.js';
import type { LoadedModules } from './modules/loader.js';
import type { ModulePack } from './modules/types.js';
import { fail } from './util/errors.js';
import { digestOf } from './util/stable.js';

/**
 * Helpers to test generator modules without touching the file system: a representative contract
 * and a function that runs one generator over it. Import from "@api-first/core/testing".
 */

/** A small but representative contract: pagination, PATCH, enums, a discriminated union, errors, events. */
export const SAMPLE_CONTRACT = `
openapi: 3.1.0
info:
  title: Library API
  version: 1.0.0
servers:
  - url: https://api.example.test/library
tags:
  - name: Books
    description: Books of the catalogue.
security:
  - bearerAuth: []
paths:
  /books:
    get:
      operationId: listBooks
      tags: [Books]
      summary: List books
      parameters:
        - name: status
          in: query
          schema:
            $ref: '#/components/schemas/BookStatus'
        - name: sort
          in: query
          schema:
            $ref: '#/components/schemas/SortOrder'
        - name: page
          in: query
          schema: { type: integer, minimum: 0, default: 0 }
        - name: size
          in: query
          schema: { type: integer, minimum: 1, maximum: 100, default: 20 }
      responses:
        '200':
          description: A page of books.
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/BookPage'
        '400': { $ref: '#/components/responses/Error' }
        '401': { $ref: '#/components/responses/Error' }
        '500': { $ref: '#/components/responses/Error' }
    post:
      operationId: createBook
      tags: [Books]
      summary: Add a book
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/BookCreate'
      responses:
        '201':
          description: The book.
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Book'
        '400': { $ref: '#/components/responses/Error' }
        '401': { $ref: '#/components/responses/Error' }
        '500': { $ref: '#/components/responses/Error' }
  /books/{bookId}:
    parameters:
      - name: bookId
        in: path
        required: true
        schema: { type: string, format: uuid }
    get:
      operationId: getBook
      tags: [Books]
      summary: Get a book
      responses:
        '200':
          description: The book.
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Book'
        '401': { $ref: '#/components/responses/Error' }
        '404': { $ref: '#/components/responses/Error' }
        '500': { $ref: '#/components/responses/Error' }
    patch:
      operationId: updateBook
      tags: [Books]
      summary: Update a book
      requestBody:
        required: true
        content:
          application/merge-patch+json:
            schema:
              $ref: '#/components/schemas/BookPatch'
      responses:
        '200':
          description: The book.
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Book'
        '400': { $ref: '#/components/responses/Error' }
        '401': { $ref: '#/components/responses/Error' }
        '404': { $ref: '#/components/responses/Error' }
        '500': { $ref: '#/components/responses/Error' }
webhooks:
  book.published:
    post:
      operationId: bookPublished
      summary: A book was published
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/Book'
      responses:
        '204':
          description: Received.
  book.withdrawn:
    post:
      operationId: bookWithdrawn
      summary: A book was withdrawn from the catalogue
      requestBody:
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/BookWithdrawal'
            example:
              bookId: 9b2f6a1e-4c3d-4e5f-8a7b-1c2d3e4f5a6b
              reason: Damaged copy
              withdrawnAt: '2026-03-01T09:00:00Z'
components:
  securitySchemes:
    bearerAuth: { type: http, scheme: bearer }
  responses:
    Error:
      description: Error.
      content:
        application/problem+json:
          schema:
            $ref: '#/components/schemas/Problem'
  schemas:
    Book:
      type: object
      description: A book.
      required: [id, title, status, availability, isbn]
      properties:
        id: { type: string, format: uuid }
        title: { type: string, maxLength: 200 }
        subtitle: { type: [string, 'null'], maxLength: 200 }
        isbn: { type: string, pattern: '^[0-9]{13}$', examples: ['9780306406157'] }
        pages: { type: integer, format: int32, minimum: 1 }
        status: { $ref: '#/components/schemas/BookStatus' }
        availability: { $ref: '#/components/schemas/Availability' }
        cover: { $ref: '#/components/schemas/Cover' }
    BookCreate:
      type: object
      description: Data to add a book.
      required: [title, isbn]
      properties:
        title: { type: string, maxLength: 200 }
        subtitle: { type: string, maxLength: 200 }
        isbn: { type: string, pattern: '^[0-9]{13}$', examples: ['9780306406157'] }
        pages: { type: integer, format: int32, minimum: 1 }
        cover: { $ref: '#/components/schemas/Cover' }
    BookPatch:
      type: object
      description: Partial update of a book.
      properties:
        title: { type: string, maxLength: 200 }
        subtitle: { type: [string, 'null'], maxLength: 200 }
    BookWithdrawal:
      type: object
      description: Payload of the book.withdrawn event.
      required: [bookId, withdrawnAt]
      properties:
        bookId: { type: string, format: uuid }
        reason: { type: string, maxLength: 200 }
        withdrawnAt: { type: string, format: date-time }
    BookPage:
      type: object
      description: A page of books.
      required: [items, page, size, totalItems]
      properties:
        items: { type: array, items: { $ref: '#/components/schemas/Book' } }
        page: { type: integer }
        size: { type: integer }
        totalItems: { type: integer, format: int64 }
    BookStatus:
      type: string
      description: Used in requests and responses.
      enum: [DRAFT, PUBLISHED]
    SortOrder:
      type: string
      description: Used in requests only.
      enum: [TITLE_ASC, TITLE_DESC]
    Availability:
      type: string
      description: Used in responses only.
      enum: [IN_STOCK, ON_LOAN]
    Cover:
      description: Cover of the book.
      oneOf:
        - $ref: '#/components/schemas/Hardcover'
        - $ref: '#/components/schemas/Paperback'
      discriminator:
        propertyName: kind
        mapping:
          HARD: '#/components/schemas/Hardcover'
          SOFT: '#/components/schemas/Paperback'
    Hardcover:
      type: object
      description: Hard cover.
      required: [kind, dustJacket]
      properties:
        kind: { type: string, enum: [HARD] }
        dustJacket: { type: boolean }
    Paperback:
      type: object
      description: Soft cover.
      required: [kind]
      properties:
        kind: { type: string, enum: [SOFT] }
        flaps: { type: boolean }
    Problem:
      type: object
      description: Error details.
      required: [title, status]
      properties:
        title: { type: string }
        status: { type: integer }
`;

/** Model of a single-file contract given as YAML text; fails when it uses unsupported constructs. */
export function modelFromYaml(contract: string): ApiModel {
  const { model, findings } = buildModel(parse(contract) as Record<string, unknown>);
  if (findings.length > 0) fail(`The test contract is not supported: ${findings.map((finding) => finding.message).join(' ')}`);
  return model;
}

export interface GenerateForTestInput {
  /** The module pack under test. */
  pack: ModulePack;
  /** Target configuration, as it would be written in apifirst.yaml (the id defaults to "library"). */
  target: Omit<TargetConfig, 'id'> & { id?: string };
  /** Contract as YAML text; defaults to SAMPLE_CONTRACT. */
  contract?: string;
  /** Version of the generated artifacts; defaults to 1.0.0. */
  version?: string;
  prerelease?: string;
  /** Version reported for the pack; defaults to 0.0.0-test. */
  packVersion?: string;
  /** project.license of the project; proprietary by default. */
  license?: string;
  /**
   * The published versions `context.releases()` gives, as their tags would (contracts as YAML
   * text, each with its `info.version`); none by default.
   */
  releases?: Array<{ version: string; contract: string }>;
}

/**
 * The bundled contract that `generateForTest` gives the generator in `context.contract.openapi`,
 * for the same contract and version: what a library that ships its contract must contain.
 */
export function publishedContractForTest(input: Pick<GenerateForTestInput, 'contract' | 'version' | 'prerelease'> = {}): string {
  return publishedContract(parse(input.contract ?? SAMPLE_CONTRACT) as Record<string, unknown>, artifactVersion(input.version ?? '1.0.0', input.prerelease));
}

/** Runs the generator of `target` in memory and returns the generated library. */
export async function generateForTest(input: GenerateForTestInput): Promise<GeneratedLibrary> {
  const contract = input.contract ?? SAMPLE_CONTRACT;
  const target: TargetConfig = { id: 'library', ...input.target };
  const packVersion = input.packVersion ?? '0.0.0-test';
  const modules: LoadedModules = {
    packs: { 'pack-under-test': packVersion },
    generators: new Map((input.pack.generators ?? []).map((generator) => [generator.id, { generator, module: 'pack-under-test', moduleVersion: packVersion }])),
    rules: input.pack.rules ?? [],
  };
  const project: Project = {
    dir: '/project',
    config: { apiVersion: 'apifirst/v1', project: { name: 'library-api', contract: 'openapi.yaml', license: input.license }, modules: [], targets: [target] },
    configFile: '/project/apifirst.yaml',
    contractFile: '/project/openapi.yaml',
    releaseDir: '/project/release',
    changesDir: '/project/changes',
    buildDir: '/project/build',
  };
  const [library] = await generateLibraries({
    project,
    model: modelFromYaml(contract),
    document: parse(contract) as Record<string, unknown>,
    contractDigest: digestOf(parse(contract)),
    modules,
    version: artifactVersion(input.version ?? '1.0.0', input.prerelease),
    releases: async () => ({
      releases: (input.releases ?? []).map((release) => ({ version: release.version, openapi: publishedContract(parse(release.contract) as Record<string, unknown>, artifactVersion(release.version)) })),
      warnings: [],
    }),
  });
  return library!;
}
