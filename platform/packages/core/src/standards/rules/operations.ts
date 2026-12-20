import { fail } from '../../util/errors.js';
import { resolvePointer } from '../../util/pointer.js';
import { isObject } from '../../util/stable.js';
import { errorResponses, isSecured, objectSchema, parametersIn, primaryContent, successResponses } from '../../model/helpers.js';
import type { Content } from '../../model/types.js';
import type { Rule } from '../rule.js';

export const operationSingleTag: Rule = {
  id: 'operation-single-tag',
  description: 'Each operation has exactly one tag, declared at the root with a description. Tags name the generated API classes.',
  severity: 'error',
  check({ model, report }) {
    for (const operation of model.operations) {
      if (operation.tags.length !== 1) {
        report(operation.pointer, `${operation.id} must have exactly one tag (it has ${operation.tags.length}).`);
        continue;
      }
      const tag = model.tags.find((candidate) => candidate.name === operation.tag);
      if (!tag) report(operation.pointer, `Tag "${operation.tag}" used by ${operation.id} is not declared in the root "tags".`);
      else if (!tag.description) report('/tags', `Tag "${operation.tag}" must have a description.`);
    }
  },
};

export const operationSummary: Rule = {
  id: 'operation-summary',
  description: 'Each operation has a summary.',
  severity: 'error',
  check({ model, report }) {
    for (const operation of model.operations) {
      if (!operation.summary) report(operation.pointer, `${operation.id} must have a summary.`);
    }
  },
};

export const operationSuccessResponse: Rule = {
  id: 'operation-success-response',
  description: 'Each operation declares at least one success response: 2xx, or 3xx for redirections and 304.',
  severity: 'error',
  check({ model, report }) {
    for (const operation of model.operations) {
      if (successResponses(operation).length === 0) report(operation.pointer, `${operation.id} must declare a success response (2xx or 3xx).`);
    }
  },
};

export const successResponsesSameSchema: Rule = {
  id: 'success-responses-same-schema',
  description: 'The success responses of an operation that have a body share one schema. Off unless a project enables it.',
  severity: 'off',
  check({ model, report }) {
    for (const operation of model.operations) {
      const bodies = new Set(successResponses(operation).map((response) => JSON.stringify(primaryContent(response.contents)?.type.type ?? null)).filter((body) => body !== 'null'));
      if (bodies.size > 1) report(operation.pointer, `The success responses of ${operation.id} must share one body schema.`);
    }
  },
};

const REDIRECTS = ['301', '302', '303', '307', '308'];

export const redirectLocation: Rule = {
  id: 'redirect-location',
  description: 'Redirections (301, 302, 303, 307 and 308) declare a required Location header: without it the client cannot follow them.',
  severity: 'error',
  check({ model, report }) {
    for (const operation of model.operations) {
      for (const response of operation.responses.filter((candidate) => REDIRECTS.includes(candidate.status))) {
        const location = response.headers.find((header) => header.name.toLowerCase() === 'location');
        if (!location?.required) report(operation.pointer, `Response ${response.status} of ${operation.id} must declare a required "Location" header.`);
      }
    }
  },
};

export const notModifiedConditional: Rule = {
  id: 'not-modified-conditional',
  description: 'An operation answering 304 accepts If-None-Match or If-Modified-Since, and its 2xx response declares ETag or Last-Modified.',
  severity: 'warning',
  check({ model, report }) {
    for (const operation of model.operations) {
      if (!operation.responses.some((response) => response.status === '304')) continue;
      const conditional = parametersIn(operation, 'header').some((parameter) => ['if-none-match', 'if-modified-since'].includes(parameter.name.toLowerCase()));
      if (!conditional) report(operation.pointer, `${operation.id} answers 304 but accepts neither an If-None-Match nor an If-Modified-Since header.`);
      const validator = operation.responses
        .filter((response) => /^2\d\d$/.test(response.status))
        .some((response) => response.headers.some((header) => ['etag', 'last-modified'].includes(header.name.toLowerCase())));
      if (!validator) report(operation.pointer, `${operation.id} answers 304 but no 2xx response declares an ETag or Last-Modified header.`);
    }
  },
};

export const operationErrorResponses: Rule = {
  id: 'operation-error-responses',
  description: 'Operations declare the error responses clients must handle: 400 with input, 401 when secured, 404 with path parameters, and 500 or default.',
  severity: 'error',
  check({ model, report }) {
    for (const operation of model.operations) {
      const declared = new Set(operation.responses.map((response) => response.status));
      const expected: string[] = [];
      if (operation.requestBody || parametersIn(operation, 'query').length > 0) expected.push('400');
      if (isSecured(operation)) expected.push('401');
      if (parametersIn(operation, 'path').length > 0) expected.push('404');
      for (const status of expected) {
        if (!declared.has(status)) report(operation.pointer, `${operation.id} must declare a ${status} response.`);
      }
      if (!declared.has('500') && !declared.has('default')) {
        report(operation.pointer, `${operation.id} must declare a 500 or default response.`);
      }
    }
  },
};

export const errorResponseProblemJson: Rule = {
  id: 'error-response-problem-json',
  description:
    'Error responses use application/problem+json (RFC 9457) and share one schema. Option "schema" names it; otherwise it is the one most error responses use.',
  severity: 'error',
  check({ model, options, report }) {
    const errors = model.operations.flatMap((operation) => errorResponses(operation).flatMap((response) => response.contents.map((content) => ({ operation, response, content }))));
    const schemaOf = (content: Content) => (content.mediaType === 'application/problem+json' && content.type.type.kind === 'ref' ? content.type.type.name : undefined);
    let shared = typeof options.schema === 'string' ? options.schema : undefined;
    if (shared === undefined) {
      const counts = new Map<string, number>();
      for (const { content } of errors) {
        const name = schemaOf(content);
        if (name !== undefined) counts.set(name, (counts.get(name) ?? 0) + 1);
      }
      // The most used schema; on a tie, the first in alphabetical order, so the result is stable.
      shared = [...counts.entries()].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0))[0]?.[0];
    }
    for (const { operation, response, content } of errors) {
      const name = schemaOf(content);
      if (content.mediaType !== 'application/problem+json') {
        report(operation.pointer, `Response ${response.status} of ${operation.id} must be application/problem+json, not ${content.mediaType}.`);
      } else if (name === undefined || name !== shared) {
        report(operation.pointer, `Response ${response.status} of ${operation.id} must use the problem schema the error responses share ("${shared ?? 'Problem'}")${name ? `, not "${name}"` : ''}.`);
      }
    }
  },
};

export const operationSecurity: Rule = {
  id: 'operation-security',
  description: 'Operations are secured with a declared scheme, or declared public with an empty security list (security: []).',
  severity: 'error',
  check({ document, model, report }) {
    for (const operation of model.operations) {
      const raw = resolvePointer(document, operation.pointer);
      // `security: []` on an operation is how OpenAPI declares it public, overriding the root list.
      const declaredPublic = isObject(raw) && Array.isArray(raw.security) && raw.security.length === 0;
      if (!isSecured(operation) && !declaredPublic) {
        report(operation.pointer, `${operation.id} has no security requirement; secure it, or declare it public with "security: []".`);
      }
      for (const requirement of operation.security) {
        for (const scheme of Object.keys(requirement)) {
          if (!model.securitySchemes[scheme]) report(operation.pointer, `${operation.id} uses the undeclared security scheme "${scheme}".`);
        }
      }
    }
  },
};

type PaginationStyle = 'offset' | 'cursor';
const PAGINATION_STYLES = ['offset', 'cursor', 'any'];

export const pagination: Rule = {
  id: 'pagination',
  description:
    'Operations returning a page (object with a required "items" array) are paginated. Option "style": offset (default: "page" and "size" parameters; page, size and totalItems in the page), cursor ("cursor" and "size" parameters; an optional nextCursor in the page) or any (each operation picks one). Options "cursorParameter" and "nextCursorProperty" rename the cursor fields.',
  severity: 'error',
  check({ model, options, report }) {
    const style = options.style ?? 'offset';
    if (typeof style !== 'string' || !PAGINATION_STYLES.includes(style)) fail(`Option "style" of rule "pagination" must be offset, cursor or any, not ${JSON.stringify(style)}.`);
    const cursor = typeof options.cursorParameter === 'string' ? options.cursorParameter : 'cursor';
    const nextCursor = typeof options.nextCursorProperty === 'string' ? options.nextCursorProperty : 'nextCursor';
    const shape: Record<PaginationStyle, string> = {
      offset: 'integer "page" and "size" query parameters, and required "page", "size" and "totalItems" in the page',
      cursor: `a string "${cursor}" and an integer "size" query parameter, and an optional string "${nextCursor}" in the page`,
    };
    // A page schema shared by several operations is reported once.
    const reported = new Set<string>();
    const reportPage = (pointer: string, message: string) => {
      if (reported.has(pointer + message)) return;
      reported.add(pointer + message);
      report(pointer, message);
    };

    for (const operation of model.operations) {
      const type = primaryContent(successResponses(operation)[0]?.contents ?? [])?.type.type;
      const page = type ? objectSchema(model, type) : undefined;
      const items = page?.properties.find((property) => property.name === 'items');
      if (!page || !items?.required || items.type.type.kind !== 'array') continue;
      const parameter = (name: string) => parametersIn(operation, 'query').find((candidate) => candidate.name === name);
      const property = (name: string) => page.properties.find((candidate) => candidate.name === name);

      // The style the operation uses: its parameters say it; without them, the page may.
      if (parameter(cursor) && parameter('page')) {
        report(operation.pointer, `${operation.id} accepts both "page" and "${cursor}"; a paginated operation uses one style.`);
        continue;
      }
      const used: { style: PaginationStyle; evidence: string } | undefined = parameter(cursor)
        ? { style: 'cursor', evidence: `it accepts "${cursor}"` }
        : parameter('page')
          ? { style: 'offset', evidence: 'it accepts "page"' }
          : property(nextCursor)
            ? { style: 'cursor', evidence: `its page has "${nextCursor}"` }
            : undefined;
      const expected = style === 'any' ? used?.style : (style as PaginationStyle);
      if (expected === undefined) {
        report(operation.pointer, `${operation.id} returns a page and must be paginated: by offset (${shape.offset}) or by cursor (${shape.cursor}).`);
        continue;
      }
      if (used && used.style !== expected) {
        report(
          operation.pointer,
          `${operation.id} uses ${used.style} pagination (${used.evidence}), but the project uses ${expected} pagination: ${shape[expected]}. To allow it, set option "style" of the rule to ${used.style} or any.`,
        );
        continue;
      }

      const size = parameter('size');
      if (size?.type.type.kind !== 'integer') report(operation.pointer, `${operation.id} returns a page and must accept an integer "size" query parameter.`);
      else if (size.type.constraints.maximum === undefined) report(operation.pointer, `The "size" parameter of ${operation.id} must declare a maximum.`);
      if (expected === 'offset') {
        if (parameter('page')?.type.type.kind !== 'integer') report(operation.pointer, `${operation.id} returns a page and must accept an integer "page" query parameter.`);
        for (const name of ['page', 'size', 'totalItems']) {
          const declared = property(name);
          if (!declared?.required || declared.type.type.kind !== 'integer') reportPage(page.pointer, `Page schema "${page.name}" must have a required integer "${name}" property.`);
        }
      } else {
        const given = parameter(cursor);
        if (given?.type.type.kind !== 'string') report(operation.pointer, `${operation.id} returns a page and must accept a string "${cursor}" query parameter.`);
        else if (given.required) report(operation.pointer, `The "${cursor}" parameter of ${operation.id} must be optional: the first page is requested without it.`);
        const next = property(nextCursor);
        if (next?.type.type.kind !== 'string') reportPage(page.pointer, `Page schema "${page.name}" must have a string "${nextCursor}" property.`);
        else if (next.required && !next.type.nullable) reportPage(page.pointer, `Property "${nextCursor}" of page schema "${page.name}" must be optional or nullable: the last page has none.`);
      }
    }
  },
};

export const patchMergePatch: Rule = {
  id: 'patch-merge-patch',
  description: 'PATCH uses application/merge-patch+json (RFC 7396) with a schema without required properties: absent keeps, null clears, a value replaces.',
  severity: 'error',
  check({ model, report }) {
    for (const operation of model.operations) {
      if (operation.method !== 'patch') continue;
      const contents = operation.requestBody?.contents ?? [];
      if (contents.length !== 1 || contents[0]!.mediaType !== 'application/merge-patch+json') {
        report(operation.pointer, `${operation.id} must accept exactly application/merge-patch+json.`);
        continue;
      }
      const schema = objectSchema(model, contents[0]!.type.type);
      if (!schema) {
        report(operation.pointer, `The body of ${operation.id} must be an object.`);
        continue;
      }
      const required = schema.properties.filter((property) => property.required && property.name !== schema.discriminator?.propertyName);
      if (required.length > 0) {
        report(schema.pointer, `Patch schema "${schema.name}" must not have required properties (${required.map((property) => property.name).join(', ')}).`);
      }
    }
  },
};
