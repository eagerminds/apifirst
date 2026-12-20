import { camelCase, pascalCase, sampleOf, statusName, type ApiModel, type Content, type GenerateContext, type HeaderView, type OperationView, type TypeUse } from '@api-first/core/sdk';
import { PhpFile, capitalize, docblock, phpString, type PhpTypeInfo } from './php.js';

/**
 * Typed result of an operation with several success responses or response headers: one class per
 * operation, the same in servers and clients. A server implementation builds it with the factory of
 * the status (required headers are parameters, optional ones fluent setters); a client receives it.
 */
export function resultClassName(view: OperationView): string {
  return `${pascalCase(view.operation.id)}Response`;
}

/** Name of the PHP member for a header: its identifier, avoiding the class's own members. */
export function headerMember(header: HeaderView): string {
  const name = camelCase(header.key);
  return ['status', 'body', 'headers', 'header'].includes(name) ? `${name}Header` : name;
}

/** PHP type of a header value: numbers and booleans are converted, everything else is text. */
function scalarType(use: TypeUse): 'string' | 'int' | 'float' | 'bool' {
  const type = use.type.kind === 'array' ? use.type.items.type : use.type;
  return type.kind === 'integer' ? 'int' : type.kind === 'number' ? 'float' : type.kind === 'boolean' ? 'bool' : 'string';
}

function headerType(header: HeaderView): { native: string; doc: string } {
  const scalar = scalarType(header.type);
  return header.multiple ? { native: 'array', doc: `list<${scalar}>` } : { native: scalar, doc: scalar };
}

/** Expression converting the text of a header (`text`) to its PHP type. */
function parseText(scalar: string, text: string): string {
  if (scalar === 'int') return `(int) ${text}`;
  if (scalar === 'float') return `(float) ${text}`;
  if (scalar === 'bool') return `${text} === 'true'`;
  return text;
}

export function resultClass(view: OperationView, namespace: string, directory: string, bodyInfo: (file: PhpFile, content: Content) => PhpTypeInfo): { file: PhpFile; content: string } {
  const name = resultClassName(view);
  const file = new PhpFile(namespace, name, directory);
  const headers = new Map<string, HeaderView>();
  for (const outcome of view.outcomes) for (const header of outcome.headers) if (!headers.has(header.name.toLowerCase())) headers.set(header.name.toLowerCase(), header);
  const bodies = [...new Set(view.outcomes.flatMap((outcome) => (outcome.result ? [bodyInfo(file, outcome.result).doc] : [])))];

  const out: string[] = [
    ...docblock([
      `Success responses of ${view.operation.id}: the status, the body of that status and its headers.`,
      `A server implementation builds it with the factory of the status (${view.outcomes.map((outcome) => `${statusName(outcome.status)}(): ${outcome.status}`).join(', ')}).`,
    ]),
    `final class ${name}`,
    '{',
    '    private int $status;',
    '',
    `    /** @var ${bodies.length > 0 ? `${bodies.join('|')}|null` : 'null'} */`,
    '    private $body;',
    '',
    '    /** @var array<string, list<string>> */',
    '    private array $headers = [];',
    '',
    '    /**',
    '     * @param mixed $body',
    '     */',
    '    private function __construct(int $status, $body)',
    '    {',
    '        $this->status = $status;',
    '        $this->body = $body;',
    '    }',
  ];

  for (const outcome of view.outcomes) {
    const params: string[] = [];
    const docs: string[] = [];
    if (outcome.result) {
      const info = bodyInfo(file, outcome.result);
      params.push(`${info.native && info.native !== 'mixed' ? `${info.native} ` : ''}$body`);
      if (!info.native || info.native === 'array' || info.native === 'mixed') docs.push(`@param ${info.doc} $body`);
    }
    for (const header of outcome.headers.filter((candidate) => candidate.required)) {
      const type = headerType(header);
      params.push(`${type.native} $${headerMember(header)}`);
      if (header.multiple) docs.push(`@param ${type.doc} $${headerMember(header)}`);
    }
    const chain = outcome.headers.filter((header) => header.required).map((header) => `->header(${phpString(header.name)}, $${headerMember(header)})`);
    out.push(
      '',
      ...docblock([`${outcome.status}: ${outcome.response.description ?? statusName(outcome.status)}`, ...(docs.length > 0 ? ['', ...docs] : [])], '    '),
      `    public static function ${statusName(outcome.status)}(${params.join(', ')}): self`,
      '    {',
      `        return (new self(${outcome.status}, ${outcome.result ? '$body' : 'null'}))${chain.join('')};`,
      '    }',
    );
  }

  const optional = [...headers.values()].filter((header) => view.outcomes.some((outcome) => outcome.headers.some((candidate) => candidate.name.toLowerCase() === header.name.toLowerCase() && !candidate.required)));
  for (const header of optional) {
    const type = headerType(header);
    out.push(
      '',
      ...docblock([`Sets the optional ${header.name} header${header.description ? `: ${header.description}` : '.'}`, ...(header.multiple ? ['', `@param ${type.doc}|null $${headerMember(header)}`] : [])], '    '),
      `    public function ${headerMember(header)}(?${type.native} $${headerMember(header)}): self`,
      '    {',
      `        return $this->header(${phpString(header.name)}, $${headerMember(header)});`,
      '    }',
    );
  }

  out.push(
    '',
    '    /**',
    '     * Response received by a client: the status, its body already read and the headers as they arrived.',
    '     *',
    '     * @param mixed $body',
    '     * @param array<string, list<string>|string> $received',
    '     */',
    '    public static function fromHttp(int $status, $body, array $received): self',
    '    {',
    '        $response = new self($status, $body);',
    `        foreach ([${[...headers.values()].map((header) => phpString(header.name)).join(', ')}] as $declared) {`,
    '            foreach ($received as $name => $values) {',
    '                if (strcasecmp((string) $name, $declared) === 0 && $values !== [] && $values !== \'\') {',
    '                    $response->headers[$declared] = array_values(array_map(\'strval\', (array) $values));',
    '                }',
    '            }',
    '        }',
    '',
    '        return $response;',
    '    }',
    '',
    '    public function getStatus(): int',
    '    {',
    '        return $this->status;',
    '    }',
    '',
    `    /** @return ${bodies.length > 0 ? `${bodies.join('|')}|null` : 'null'} */`,
    '    public function getBody()',
    '    {',
    '        return $this->body;',
    '    }',
  );
  for (const header of headers.values()) {
    const type = headerType(header);
    const scalar = scalarType(header.type);
    const getter = header.multiple
      ? [`        return isset($this->headers[${phpString(header.name)}]) ? array_map(static fn (string $value) => ${parseText(scalar, '$value')}, $this->headers[${phpString(header.name)}]) : null;`]
      : [`        return isset($this->headers[${phpString(header.name)}][0]) ? ${parseText(scalar, `$this->headers[${phpString(header.name)}][0]`)} : null;`];
    out.push(
      '',
      ...docblock([`${header.name} header, or null when the response does not carry it.`, ...(header.multiple ? ['', `@return ${type.doc}|null`] : [])], '    '),
      `    public function get${capitalize(headerMember(header))}(): ?${type.native}`,
      '    {',
      ...getter,
      '    }',
    );
  }
  out.push(
    '',
    '    /**',
    '     * Headers to write, by HTTP name: one value per line.',
    '     *',
    '     * @return array<string, list<string>>',
    '     */',
    '    public function getHeaders(): array',
    '    {',
    '        return $this->headers;',
    '    }',
    '',
    '    /** Why this response breaks the contract (a required header left out), or null. The server library answers 500 then. */',
    '    public function contractBreach(): ?string',
    '    {',
  );
  for (const outcome of view.outcomes) {
    const required = outcome.headers.filter((header) => header.required);
    if (required.length === 0) continue;
    out.push(`        if ($this->status === ${outcome.status}) {`);
    for (const header of required) {
      out.push(`            if (!isset($this->headers[${phpString(header.name)}])) {`, `                return 'did not set the required header ${header.name} of status ${outcome.status}';`, '            }');
    }
    out.push('        }');
  }
  out.push(
    '',
    '        return null;',
    '    }',
    '',
    '    /**',
    '     * @param mixed $value',
    '     */',
    '    private function header(string $name, $value): self',
    '    {',
    '        unset($this->headers[$name]);',
    '        $values = array_values(array_filter(is_array($value) ? $value : [$value], static fn ($item) => $item !== null));',
    '        if ($values !== []) {',
    "            $this->headers[$name] = array_map(static fn ($item) => is_bool($item) ? ($item ? 'true' : 'false') : (string) $item, $values);",
    '        }',
    '',
    '        return $this;',
    '    }',
    '}',
  );
  return { file, content: file.render(out.join('\n')) };
}

/** Declares the result class: one symbol per factory (required headers included), one per optional header. */
export function declareResultSymbols(context: GenerateContext, view: OperationView, bodyType: (content: Content) => string): void {
  if (!view.resultForm) return;
  const name = resultClassName(view);
  for (const outcome of view.outcomes) {
    const params = [...(outcome.result ? [bodyType(outcome.result)] : []), ...outcome.headers.filter((header) => header.required).map((header) => headerType(header).doc)];
    context.symbol(`result:${view.operation.id}.${outcome.status}`, `${name}::${statusName(outcome.status)}(${params.join(', ')})`);
    for (const header of outcome.headers.filter((candidate) => !candidate.required)) {
      context.symbol(`result:${view.operation.id}.${outcome.status}.${header.key}`, `${name}::${headerMember(header)}(${headerType(header).doc})`);
    }
  }
}

/** Text of the sample value of a header, one entry per line. */
export function sampleOfHeader(model: ApiModel, header: HeaderView): string[] {
  const value = sampleOf(model, header.type, 'full', header.name);
  return Array.isArray(value) ? value.map(String) : [String(value)];
}

/** PHP literal of the sample value of a header, for generated tests. */
export function headerSampleLiteral(model: ApiModel, header: HeaderView): string {
  const scalar = scalarType(header.type);
  const literal = (text: string) => (scalar === 'int' || scalar === 'float' ? text : scalar === 'bool' ? text : phpString(text));
  const values = sampleOfHeader(model, header);
  return header.multiple ? `[${values.map(literal).join(', ')}]` : literal(values[0] ?? '');
}
