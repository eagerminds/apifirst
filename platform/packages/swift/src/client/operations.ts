import {
  objectSchema,
  statusName,
  type ApiGroup,
  type ApiModel,
  type Content,
  type GenerateContext,
  type HeaderView,
  type OperationView,
  type OutcomeView,
  type Parameter,
  type TypeUse,
} from '@api-first/core/sdk';
import { GENERATED_NOTICE, bare, docs, swiftBaseType, swiftIdentifier, swiftString, swiftType, swiftTypeName } from '../common/swift.js';

/**
 * Operations of the Swift client: one struct per tag (`<Tag>Api`) with one async method per
 * operation, `<OperationId>Params` for the query and header parameters and `<OperationId>Result`
 * for operations with several success responses or response headers.
 */

export function paramsName(view: OperationView): string | undefined {
  return view.paramsName;
}

export function resultName(view: OperationView): string {
  const id = view.operation.id;
  return `${id.charAt(0).toUpperCase()}${id.slice(1)}Result`;
}

/** Type of a request or response body. */
function contentType(content: Content): string {
  if (content.kind === 'binary') return 'FileContent';
  if (content.kind === 'text') return 'String';
  return swiftType(content.type);
}

/** Return type of an operation, or undefined when it returns nothing. */
export function returnType(view: OperationView): string | undefined {
  if (view.resultForm) return resultName(view);
  return view.result ? contentType(view.result) : undefined;
}

export interface Argument {
  label: string;
  type: string;
  /** Default value, for arguments that may be left out. */
  initial?: string;
}

export function methodArguments(view: OperationView): Argument[] {
  const args: Argument[] = view.pathParams.map((parameter) => ({ label: swiftIdentifier(parameter.name), type: swiftType(parameter.type) }));
  if (view.body) args.push(view.body.required ? { label: 'body', type: contentType(view.body) } : { label: 'body', type: `${contentType(view.body)}?`, initial: 'nil' });
  if (view.paramsName) args.push({ label: 'params', type: view.paramsName, ...(view.paramsRequired ? {} : { initial: `${view.paramsName}()` }) });
  return args;
}

/** Identifier of a member of a params struct. */
export function paramMember(parameter: Parameter): string {
  return swiftIdentifier(parameter.name);
}

function paramType(parameter: Parameter): string {
  return parameter.required ? swiftType(parameter.type) : `${swiftBaseType(parameter.type)}?`;
}

function paramsStruct(view: OperationView): string[] {
  const members = view.optionParams;
  return [
    `/// Query and header parameters of ${view.operation.id}.`,
    `public struct ${view.paramsName}: Sendable {`,
    ...members.flatMap((parameter) => [
      ...docs([parameter.description, `${parameter.in} parameter "${parameter.name}"`], '    '),
      ...(parameter.deprecated ? ['    @available(*, deprecated)'] : []),
      `    public var ${paramMember(parameter)}: ${paramType(parameter)}`,
    ]),
    '',
    `    public init(${members.map((parameter) => `${paramMember(parameter)}: ${paramType(parameter)}${parameter.required ? '' : ' = nil'}`).join(', ')}) {`,
    ...members.map((parameter) => `        self.${bare(paramMember(parameter))} = ${paramMember(parameter)}`),
    '    }',
    '}',
  ];
}

/** Swift type of a response header in a typed result. */
function headerType(header: HeaderView): string {
  return swiftBaseType(header.type);
}

/** Expression converting the text of a header to its type, or nil. */
function convert(use: TypeUse, text: string, model: ApiModel): string {
  const type = use.type;
  switch (type.kind) {
    case 'integer':
    case 'number':
      return `${swiftBaseType(use)}(${text})`;
    case 'boolean':
      return `(${text} == "true")`;
    case 'string':
      return type.format === 'date-time' ? `DateTimeFormat.date(from: ${text})` : text;
    case 'ref': {
      const schema = model.schemas[type.name];
      const name = swiftTypeName(type.name);
      return schema?.kind === 'enum' && schema.valueType === 'integer' ? `Int(${text}).flatMap { ${name}(rawValue: $0) }` : `${name}(rawValue: ${text})`;
    }
    default:
      return text;
  }
}

function headerRead(header: HeaderView, model: ApiModel): string {
  const type = header.type.type;
  let expression: string;
  if (type.kind === 'array') {
    const item = convert(type.items, '$0', model);
    expression = item === '$0' ? `client.list(response, ${swiftString(header.name)})` : `client.list(response, ${swiftString(header.name)})?.compactMap { ${item} }`;
  } else {
    const value = convert(header.type, '$0', model);
    expression = value === '$0' ? `response.value(of: ${swiftString(header.name)})` : `response.value(of: ${swiftString(header.name)}).flatMap { ${value} }`;
  }
  return header.required ? `try client.required(${expression}, header: ${swiftString(header.name)})` : expression;
}

function outcomeCase(outcome: OutcomeView): string {
  const values: string[] = [];
  if (outcome.result) values.push(`body: ${contentType(outcome.result)}`);
  for (const header of outcome.headers) values.push(`${swiftIdentifier(header.key)}: ${headerType(header)}${header.required ? '' : '?'}`);
  return `${statusName(outcome.status)}${values.length > 0 ? `(${values.join(', ')})` : ''}`;
}

function resultEnum(view: OperationView): string[] {
  return [
    `/// Success responses of ${view.operation.id}: the status, the body of that status and its headers.`,
    `public enum ${resultName(view)}: Hashable, Sendable {`,
    ...view.outcomes.flatMap((outcome) => [
      ...docs([`${outcome.status}${outcome.response.description ? `: ${outcome.response.description}` : ''}`, ...outcome.headers.map((header) => `\`${bare(swiftIdentifier(header.key))}\`: ${header.name} header${header.description ? `. ${header.description}` : ''}`)], '    '),
      `    case ${outcomeCase(outcome)}`,
    ]),
    '}',
  ];
}

/** Statements reading the body of a response of the given content. */
function readBody(content: Content): string {
  if (content.kind === 'binary') return 'client.file(response)';
  if (content.kind === 'text') return 'client.text(response)';
  return `try client.decode(${contentType(content)}.self, from: response)`;
}

/** Text of a form or multipart field value that is not a file. */
function fieldValues(use: TypeUse, expression: string, optional: boolean): string {
  const array = use.type.kind === 'array';
  const scalar = (value: string) => (['ref', 'string', 'integer', 'number', 'boolean'].includes(array && use.type.kind === 'array' ? use.type.items.type.kind : use.type.kind) ? `${value}.parameterText` : `String(decoding: try ApiClient.makeEncoder().encode(${value}), as: UTF8.self)`);
  if (array) return optional ? `(${expression} ?? []).map { ${scalar('$0')} }` : `${expression}.map { ${scalar('$0')} }`;
  return optional ? `${expression}.map { [${scalar('$0')}] } ?? []` : `[${scalar(expression)}]`;
}

function bodyStatements(view: OperationView, model: ApiModel): string[] {
  const body = view.body;
  if (!body) return [];
  const value = 'body';
  const lines: string[] = [];
  const media = swiftString(body.mediaType);
  if (body.kind === 'json') lines.push(`spec.body = .json(try ApiClient.makeEncoder().encode(${value}), contentType: ${media})`);
  else if (body.kind === 'text') lines.push(`spec.body = .raw(Data(${value}.utf8), contentType: ${media})`);
  else if (body.kind === 'binary') lines.push(`spec.body = .raw(${value}.data, contentType: ${value}.contentType ?? ${media})`);
  else {
    const form = objectSchema(model, body.type.type);
    const properties = form?.properties ?? [];
    const access = (name: string) => `${value}.${bare(swiftIdentifier(name))}`;
    if (body.kind === 'form') {
      const fields = properties.map((property) => {
        const triState = !property.required && property.type.nullable;
        const expression = triState ? `${access(property.name)}.optional` : access(property.name);
        return `(name: ${swiftString(property.name)}, values: ${fieldValues(property.type, expression, !property.required || property.type.nullable)})`;
      });
      lines.push(`spec.body = .form([${fields.join(', ')}], contentType: ${media})`);
    } else {
      lines.push('var parts: [MultipartPart] = []');
      for (const [index, property] of properties.entries()) {
        const triState = !property.required && property.type.nullable;
        const expression = triState ? `${access(property.name)}.optional` : access(property.name);
        const optional = !property.required || property.type.nullable;
        const isFile = property.type.type.kind === 'binary' || (property.type.type.kind === 'array' && property.type.type.items.type.kind === 'binary');
        if (isFile) {
          if (property.type.type.kind === 'array') lines.push(`for file in ${optional ? `${expression} ?? []` : expression} {`, `    parts.append(MultipartPart(name: ${swiftString(property.name)}, file: file))`, '}');
          else if (optional) lines.push(`if let file = ${expression} {`, `    parts.append(MultipartPart(name: ${swiftString(property.name)}, file: file))`, '}');
          else lines.push(`parts.append(MultipartPart(name: ${swiftString(property.name)}, file: ${expression}))`);
        } else {
          lines.push(`let field${index} = ${fieldValues(property.type, expression, optional)}`, `for text in field${index} {`, `    parts.append(MultipartPart(name: ${swiftString(property.name)}, text: text))`, '}');
        }
      }
      lines.push('spec.body = .multipart(parts)');
    }
  }
  return body.required ? lines : ['if let body {', ...lines.map((line) => `    ${line}`), '}'];
}

/** Values of a query or header parameter as texts. */
function parameterValues(parameter: Parameter, owner: string): string {
  const expression = `${owner}${owner ? '.' : ''}${bare(paramMember(parameter))}`;
  const optional = !parameter.required || parameter.type.nullable;
  const array = parameter.type.type.kind === 'array';
  if (array) return optional ? `${expression}?.map(\\.parameterText) ?? []` : `${expression}.map(\\.parameterText)`;
  return optional ? `${expression}.map { [$0.parameterText] } ?? []` : `[${expression}.parameterText]`;
}

function acceptHeader(view: OperationView): string {
  const results = view.resultForm ? view.outcomes.flatMap((outcome) => (outcome.result ? [outcome.result.mediaType] : [])) : view.result ? [view.result.mediaType] : [];
  const errors = view.errors.flatMap((response) => response.contents.filter((content) => content.kind === 'json').map((content) => content.mediaType));
  return [...new Set([...results, ...errors])].join(', ');
}

function operationMethod(view: OperationView, model: ApiModel): string[] {
  const { operation } = view;
  const args = methodArguments(view);
  const result = returnType(view);
  const successes = view.outcomes.map((outcome) => outcome.status);
  const security = `[${operation.security.map((requirement) => `[${Object.keys(requirement).map(swiftString).join(', ')}]`).join(', ')}]`;
  const lines = [`var spec = RequestSpec(method: ${swiftString(operation.method.toUpperCase())}, path: ${swiftString(operation.path)}, security: ${security}, successes: [${successes.join(', ')}])`];
  for (const parameter of view.pathParams) lines.push(`spec.pathParams[${swiftString(parameter.name)}] = ${swiftIdentifier(parameter.name)}.parameterText`);
  for (const parameter of view.queryParams) lines.push(`spec.query(${swiftString(parameter.name)}, ${parameterValues(parameter, 'params')}, explode: ${parameter.explode})`);
  view.headerParams.forEach((parameter, index) => {
    lines.push(`let header${index} = ${parameterValues(parameter, 'params')}`, `if !header${index}.isEmpty {`, `    spec.headers[${swiftString(parameter.name)}] = header${index}.joined(separator: ",")`, '}');
  });
  const accept = acceptHeader(view);
  if (accept) lines.push(`spec.accept = ${swiftString(accept)}`);
  lines.push(...bodyStatements(view, model));

  if (view.resultForm) {
    lines.push('let response = try await client.send(spec)', 'switch response.status {');
    for (const outcome of view.outcomes) {
      const values: string[] = [];
      if (outcome.result) values.push(`body: ${readBody(outcome.result)}`);
      for (const header of outcome.headers) values.push(`${bare(swiftIdentifier(header.key))}: ${headerRead(header, model)}`);
      lines.push(`case ${outcome.status}:`, `    return .${statusName(outcome.status)}${values.length > 0 ? `(${values.join(', ')})` : ''}`);
    }
    lines.push('default:', '    throw ApiError(status: response.status, response: response)', '}');
  } else if (view.result) {
    lines.push('let response = try await client.send(spec)', `return ${readBody(view.result)}`);
  } else {
    lines.push('_ = try await client.send(spec)');
  }

  return [
    ...docs([operation.summary, operation.description, '', `\`${operation.method.toUpperCase()} ${operation.path}\``, '', '- Throws: `ApiError` when the API answers with an error status.'].map((line) => (line === '' ? ' ' : line)), '    ').map((line) => line.replace(/\/\/\/ $/, '///')),
    ...(operation.deprecated ? ['    @available(*, deprecated)'] : []),
    `    public func ${operation.id}(${args.map((arg) => `${arg.label}: ${arg.type}${arg.initial ? ` = ${arg.initial}` : ''}`).join(', ')}) async throws${result ? ` -> ${result}` : ''} {`,
    ...lines.map((line) => `        ${line}`),
    '    }',
  ];
}

function apiStruct(group: ApiGroup, model: ApiModel): string[] {
  return [
    ...docs([group.description, `Client of the "${group.tag}" operations.`]),
    `public struct ${group.name}Api: Sendable {`,
    '    public let client: ApiClient',
    '',
    '    public init(client: ApiClient) {',
    '        self.client = client',
    '    }',
    ...group.operations.flatMap((view) => ['', ...operationMethod(view, model)]),
    '}',
  ];
}

/** Source of <Tag>Api.swift, with the params and result types of its operations. */
export function apiSource(group: ApiGroup, model: ApiModel): string {
  const blocks = [apiStruct(group, model).join('\n')];
  for (const view of group.operations) {
    if (view.paramsName) blocks.push(paramsStruct(view).join('\n'));
    if (view.resultForm) blocks.push(resultEnum(view).join('\n'));
  }
  return `${GENERATED_NOTICE}\n\n#if canImport(FoundationNetworking)\nimport FoundationNetworking\n#endif\nimport Foundation\n\n${blocks.join('\n\n')}\n`;
}

/** Declares the operations, their params and their typed results. */
export function declareApiSymbols(context: GenerateContext, groups: ApiGroup[]): void {
  for (const group of groups) {
    for (const view of group.operations) {
      const args = methodArguments(view).map((arg) => `${bare(arg.label)}: ${arg.type.replace(/\?$/, '')}`);
      const result = returnType(view);
      context.symbol(`api:${group.name}.${view.operation.id}`, `${view.operation.id}(${args.join(', ')}) async throws${result ? ` -> ${result.replace(/\?$/, '')}` : ''}`);
      for (const parameter of view.optionParams) context.symbol(`params:${view.paramsName}.${parameter.name}`, `${bare(paramMember(parameter))}: ${swiftBaseType(parameter.type)}`);
      if (view.resultForm) {
        for (const outcome of view.outcomes) {
          const required = outcome.headers.filter((header) => header.required).map((header) => `${bare(swiftIdentifier(header.key))}: ${headerType(header)}`);
          context.symbol(`result:${view.operation.id}.${outcome.status}`, [`${statusName(outcome.status)}${outcome.result ? ` ${contentType(outcome.result).replace(/\?$/, '')}` : ''}`, ...required].join('; '));
          for (const header of outcome.headers.filter((candidate) => !candidate.required)) {
            context.symbol(`result:${view.operation.id}.${outcome.status}.${header.key}`, `${bare(swiftIdentifier(header.key))}?: ${headerType(header)}`);
          }
        }
      }
    }
  }
}
