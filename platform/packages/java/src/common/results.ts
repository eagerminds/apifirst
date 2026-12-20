import { pascalCase, sampleOf, statusName, type ApiModel, type GenerateContext, type HeaderView, type OperationView, type TypeUse } from '@api-first/core/sdk';
import { JavaFile, capitalize, javaField, javaSignatureType, javaString, javaType, javadoc, type JavaTypeOptions } from './java.js';
import { contentType } from './operations.js';
import { simpleName } from './models.js';

/**
 * Typed result of an operation with several success responses or response headers: one class per
 * operation. Servers build it with the factory of the status (required headers are parameters,
 * optional ones fluent setters); clients receive it and read status, body and headers.
 */
export function resultClassName(view: OperationView): string {
  return `${pascalCase(view.operation.id)}Response`;
}

/** Name of the Java member for a header: its identifier, avoiding the class's own members. */
function headerMember(header: HeaderView): string {
  const name = javaField(header.key);
  return ['status', 'body', 'headers', 'header'].includes(name) ? `${name}Header` : name;
}

/** Expression converting the text of a header (`text`) to its Java type. */
function parseText(file: JavaFile, use: TypeUse, text: string): string {
  const type = use.type;
  switch (type.kind) {
    case 'string':
      switch (type.format) {
        case 'date':
          return `${file.use('java.time.LocalDate')}.parse(${text})`;
        case 'date-time':
          return `${file.use('java.time.OffsetDateTime')}.parse(${text})`;
        case 'uuid':
          return `${file.use('java.util.UUID')}.fromString(${text})`;
        case 'uri':
          return `${file.use('java.net.URI')}.create(${text})`;
        default:
          return text;
      }
    case 'integer':
      return type.format === 'int64' ? `Long.valueOf(${text})` : `Integer.valueOf(${text})`;
    case 'number':
      return type.format === 'float' ? `Float.valueOf(${text})` : type.format === 'double' ? `Double.valueOf(${text})` : `new ${file.use('java.math.BigDecimal')}(${text})`;
    case 'boolean':
      return `Boolean.valueOf(${text})`;
    default:
      return text;
  }
}

/** Java type of the body of each success response, or undefined when none has a body. */
function bodyTypes(file: JavaFile, view: OperationView, options: JavaTypeOptions): string[] {
  return [...new Set(view.outcomes.flatMap((outcome) => (outcome.result ? [contentType(file, outcome.result, options)] : [])))];
}

export function resultClass(view: OperationView, pkg: string, options: JavaTypeOptions): { file: JavaFile; content: string } {
  const name = resultClassName(view);
  const file = new JavaFile(pkg, name);
  const plain: JavaTypeOptions = { modelPackage: options.modelPackage, binaryType: options.binaryType };
  const list = file.use('java.util.List');
  const map = file.use('java.util.Map');
  const collections = file.use('java.util.Collections');
  const bodies = bodyTypes(file, view, plain);
  const bodyType = bodies.length === 1 ? bodies[0]! : 'Object';
  const headers = new Map<string, HeaderView>();
  for (const outcome of view.outcomes) for (const header of outcome.headers) if (!headers.has(header.name.toLowerCase())) headers.set(header.name.toLowerCase(), header);

  const out: string[] = [
    ...javadoc(
      `Success responses of ${view.operation.id}: the status, the body of that status and its headers.\n` +
        `A server implementation builds it with the factory of the status (${view.outcomes.map((outcome) => `${statusName(outcome.status)}(): ${outcome.status}`).join(', ')}).`,
    ),
    `public final class ${name} {`,
    '',
    '    private final int status;',
    '    private final Object body;',
    `    private final ${map}<String, ${list}<String>> headers = new ${file.use('java.util.LinkedHashMap')}<>();`,
    '',
    `    private ${name}(int status, Object body) {`,
    '        this.status = status;',
    '        this.body = body;',
    '    }',
  ];

  for (const outcome of view.outcomes) {
    const params = [
      ...(outcome.result ? [`${contentType(file, outcome.result, plain)} body`] : []),
      ...outcome.headers.filter((header) => header.required).map((header) => `${javaType(file, header.type, plain)} ${headerMember(header)}`),
    ];
    const chain = outcome.headers.filter((header) => header.required).map((header) => `.header(${javaString(header.name)}, ${headerMember(header)})`);
    out.push(
      '',
      ...javadoc(`${outcome.status}: ${outcome.response.description ?? statusName(outcome.status)}${outcome.headers.some((header) => header.required) ? `\nRequired headers: ${outcome.headers.filter((header) => header.required).map((header) => header.name).join(', ')}.` : ''}`, '    '),
      `    public static ${name} ${statusName(outcome.status)}(${params.join(', ')}) {`,
      `        return new ${name}(${outcome.status}, ${outcome.result ? 'body' : 'null'})${chain.join('')};`,
      '    }',
    );
  }

  const optional = [...headers.values()].filter((header) => view.outcomes.some((outcome) => outcome.headers.some((candidate) => candidate.name.toLowerCase() === header.name.toLowerCase() && !candidate.required)));
  for (const header of optional) {
    out.push(
      '',
      ...javadoc(`Sets the optional ${header.name} header${header.description ? `: ${header.description}` : '.'}`, '    '),
      `    public ${name} ${headerMember(header)}(${javaType(file, header.type, plain)} ${headerMember(header)}) {`,
      `        return header(${javaString(header.name)}, ${headerMember(header)});`,
      '    }',
    );
  }

  out.push(
    '',
    ...javadoc('Response received by a client: the status, its body already read and the headers as they arrived.', '    '),
    `    public static ${name} fromHttp(int status, Object body, ${map}<String, ${list}<String>> received) {`,
    `        ${name} response = new ${name}(status, body);`,
    `        for (${map}.Entry<String, ${list}<String>> header : received.entrySet()) {`,
    `            for (String declared : new String[] {${[...headers.values()].map((header) => javaString(header.name)).join(', ')}}) {`,
    '                if (declared.equalsIgnoreCase(header.getKey()) && header.getValue() != null && !header.getValue().isEmpty()) {',
    `                    response.headers.put(declared, ${collections}.unmodifiableList(new ${file.use('java.util.ArrayList')}<>(header.getValue())));`,
    '                }',
    '            }',
    '        }',
    '        return response;',
    '    }',
    '',
    '    public int getStatus() {',
    '        return status;',
    '    }',
    '',
    ...javadoc(bodies.length > 1 ? 'Body of the response; its type depends on the status.' : bodies.length === 1 ? 'Body of the response, or null for a status without body.' : 'Always null: no success response has a body.', '    '),
    ...(bodyType === 'Object' ? [] : ['    @SuppressWarnings("unchecked")']),
    `    public ${bodyType} getBody() {`,
    `        return ${bodyType === 'Object' ? '' : `(${bodyType}) `}body;`,
    '    }',
  );
  for (const header of headers.values()) {
    const type = javaType(file, header.type, plain);
    const getter = header.multiple
      ? [
          `        ${list}<String> values = headers.get(${javaString(header.name)});`,
          '        if (values == null) {',
          '            return null;',
          '        }',
          `        ${type} items = new ${file.use('java.util.ArrayList')}<>();`,
          '        for (String value : values) {',
          `            items.add(${parseText(file, header.type.type.kind === 'array' ? header.type.type.items : header.type, 'value')});`,
          '        }',
          '        return items;',
        ]
      : [`        String value = first(${javaString(header.name)});`, `        return value == null ? null : ${parseText(file, header.type, 'value')};`];
    out.push('', ...javadoc(`${header.name} header, or null when the response does not carry it.`, '    '), `    public ${type} get${capitalize(headerMember(header))}() {`, ...getter, '    }');
  }
  out.push(
    '',
    ...javadoc('Headers to write, by HTTP name: one value per line.', '    '),
    `    public ${map}<String, ${list}<String>> getHeaders() {`,
    `        return ${collections}.unmodifiableMap(headers);`,
    '    }',
    '',
    ...javadoc('Why this response breaks the contract (a required header left out), or null. The server library answers 500 then.', '    '),
    '    public String contractBreach() {',
    '        switch (status) {',
  );
  for (const outcome of view.outcomes) {
    const required = outcome.headers.filter((header) => header.required);
    if (required.length === 0) continue;
    out.push(`            case ${outcome.status}:`);
    for (const header of required) {
      out.push(`                if (!headers.containsKey(${javaString(header.name)})) {`, `                    return "did not set the required header ${header.name} of status ${outcome.status}";`, '                }');
    }
    out.push('                return null;');
  }
  out.push(
    '            default:',
    '                return null;',
    '        }',
    '    }',
    '',
    `    private ${name} header(String name, Object value) {`,
    '        headers.remove(name);',
    `        if (value instanceof ${file.use('java.util.Collection')}) {`,
    `            ${list}<String> values = new ${file.use('java.util.ArrayList')}<>();`,
    `            for (Object item : (${file.use('java.util.Collection')}<?>) value) {`,
    '                values.add(text(item));',
    '            }',
    '            if (!values.isEmpty()) {',
    `                headers.put(name, ${collections}.unmodifiableList(values));`,
    '            }',
    '        } else if (value != null) {',
    `            headers.put(name, ${collections}.singletonList(text(value)));`,
    '        }',
    '        return this;',
    '    }',
    '',
    '    private String first(String name) {',
    `        ${list}<String> values = headers.get(name);`,
    '        return values == null || values.isEmpty() ? null : values.get(0);',
    '    }',
    '',
    '    private static String text(Object value) {',
    `        if (value instanceof ${file.use('java.time.OffsetDateTime')}) {`,
    `            return ${file.use('java.time.format.DateTimeFormatter')}.ISO_OFFSET_DATE_TIME.format((${file.use('java.time.OffsetDateTime')}) value);`,
    '        }',
    '        return String.valueOf(value);',
    '    }',
    '',
    '    @Override',
    '    public String toString() {',
    `        return "${name}{status=" + status + ", headers=" + headers + "}";`,
    '    }',
    '}',
  );
  return { file, content: file.render(out.join('\n')) };
}

/** Declares the result class: one symbol per factory (required headers included), one per optional header. */
export function declareResultSymbols(context: GenerateContext, view: OperationView, binaryType: string): void {
  if (!view.resultForm) return;
  const binary = simpleName(binaryType);
  const name = resultClassName(view);
  for (const outcome of view.outcomes) {
    const params = [
      ...(outcome.result ? [outcome.result.kind === 'binary' ? binary : outcome.result.kind === 'text' ? 'String' : javaSignatureType(outcome.result.type, binary)] : []),
      ...outcome.headers.filter((header) => header.required).map((header) => javaSignatureType(header.type, binary)),
    ];
    context.symbol(`result:${view.operation.id}.${outcome.status}`, `${name}.${statusName(outcome.status)}(${params.join(', ')})`);
    for (const header of outcome.headers.filter((candidate) => !candidate.required)) {
      context.symbol(`result:${view.operation.id}.${outcome.status}.${header.key}`, `${name}.${headerMember(header)}(${javaSignatureType(header.type, binary)})`);
    }
  }
}

/** Java expression for the sample value of a header, for generated tests. */
export function headerSampleExpression(file: JavaFile, model: ApiModel, header: HeaderView, valueOf: (use: TypeUse, text: string) => string): string {
  const sample = sampleOfHeader(model, header);
  if (header.type.type.kind === 'array') {
    const items = header.type.type.items;
    return `${file.use('java.util.Arrays')}.asList(${sample.map((value) => valueOf(items, value)).join(', ')})`;
  }
  return valueOf(header.type, sample[0] ?? '');
}

/** Text of the sample value of a header, one entry per line. */
export function sampleOfHeader(model: ApiModel, header: HeaderView): string[] {
  const value = sampleOf(model, header.type, 'full', header.name);
  return Array.isArray(value) ? value.map(String) : [String(value)];
}
