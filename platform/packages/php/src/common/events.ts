import { compactJson, eventConstant, eventSample, objectSchema, payloadSchema, type ApiEvent, type ApiModel, type GenerateContext } from '@api-first/core/sdk';
import { readModel } from './models.js';
import { PhpFile, directoryOf, docblock, phpClass, phpString, type PhpNames } from './php.js';

/**
 * Events of the contract (webhooks) in the PHP libraries, in the namespace `<root>\Events`: the
 * catalog (Events), a handler whose methods do nothing by default, a dispatcher that validates what
 * it receives with the models (fromArray and validate) and, in server libraries, a publisher.
 */

function eventsNamespace(names: PhpNames): string {
  return `${names.root}\\Events`;
}

function payloadClass(event: ApiEvent): string {
  return phpClass(payloadSchema(event));
}

function source(names: PhpNames, name: string, build: (file: PhpFile) => string[]): { path: string; content: string } {
  const namespace = eventsNamespace(names);
  const file = new PhpFile(namespace, name, directoryOf(names, namespace));
  const body = build(file);
  return { path: file.path, content: file.render(body.join('\n')) };
}

function eventDoc(event: ApiEvent, extra: string[] = []): string[] {
  return docblock([event.summary, event.description, `Event "${event.name}".`, ...extra, event.deprecated ? '@deprecated' : undefined], '    ');
}

function catalog(model: ApiModel, names: PhpNames): { path: string; content: string } {
  return source(names, 'Events', (file) => [
    '/** Events of the API (the webhooks of the contract): their names, payloads and media types. */',
    'final class Events',
    '{',
    ...model.events.flatMap((event) => [...docblock([event.summary, event.deprecated ? '@deprecated' : undefined], '    '), `    public const ${eventConstant(event)} = ${phpString(event.name)};`, '']),
    '    /**',
    '     * Every event by name: its operationId, the class and schema of its payload and its media type.',
    '     *',
    '     * @var array<string, array{operationId: string, class: class-string, schema: string, contentType: string, deprecated: bool}>',
    '     */',
    '    public const CATALOG = [',
    ...model.events.map(
      (event) =>
        `        self::${eventConstant(event)} => ['operationId' => ${phpString(event.id)}, 'class' => ${file.use(`${names.model}\\${payloadClass(event)}`)}::class, 'schema' => ${phpString(payloadSchema(event))}, 'contentType' => ${phpString(event.payload.mediaType)}, 'deprecated' => ${event.deprecated}],`,
    ),
    '    ];',
    '',
    '    private function __construct()',
    '    {',
    '    }',
    '',
    '    /** True when this library knows the event. */',
    '    public static function has(string $event): bool',
    '    {',
    '        return isset(self::CATALOG[$event]);',
    '    }',
    '}',
  ]);
}

function handler(model: ApiModel, names: PhpNames): { path: string; content: string } {
  return source(names, 'EventHandler', (file) => [
    ...docblock([
      'What the application does with the events it receives: one method per event. Every method does nothing by default, so a new event never breaks a handler: extend this class and override the methods of the events the application handles.',
    ]),
    'abstract class EventHandler',
    '{',
    ...model.events.flatMap((event, index) => [...(index > 0 ? [''] : []), ...eventDoc(event), `    public function ${event.id}(${file.use(`${names.model}\\${payloadClass(event)}`)} $payload): void`, '    {', '    }']),
    '}',
  ]);
}

function dispatcher(model: ApiModel, names: PhpNames): { path: string; content: string } {
  return source(names, 'EventDispatcher', (file) => {
    const json = file.use(`${names.support}\\Json`);
    const read = file.use(`${names.support}\\Read`);
    const deserialization = file.use(`${names.support}\\DeserializationException`);
    const violation = file.use(`${names.support}\\Violation`);
    return [
      '/** Validates the events the application receives, whatever brought them, and calls their method of the handler. */',
      'final class EventDispatcher',
      '{',
      '    /** Unknown events (such as one added by a later version of the API) are ignored: dispatch returns false. */',
      "    public const IGNORE_UNKNOWN = 'ignore';",
      '',
      '    /** Unknown events throw UnknownEventException. */',
      "    public const REJECT_UNKNOWN = 'reject';",
      '',
      '    private EventHandler $handler;',
      '',
      '    private string $unknownEvents;',
      '',
      '    public function __construct(EventHandler $handler, string $unknownEvents = self::IGNORE_UNKNOWN)',
      '    {',
      '        if ($unknownEvents !== self::IGNORE_UNKNOWN && $unknownEvents !== self::REJECT_UNKNOWN) {',
      "            throw new \\InvalidArgumentException('unknownEvents must be EventDispatcher::IGNORE_UNKNOWN or EventDispatcher::REJECT_UNKNOWN.');",
      '        }',
      '        $this->handler = $handler;',
      '        $this->unknownEvents = $unknownEvents;',
      '    }',
      '',
      '    /**',
      '     * Dispatches an event whose payload is JSON text (the body of an HTTP request or of a queue message).',
      '     *',
      '     * @return bool true when the event is known, false when it is unknown and ignored',
      '     * @throws InvalidEventException when the payload breaks the contract',
      '     * @throws UnknownEventException for an unknown event, when unknown events are rejected',
      '     */',
      '    public function dispatch(string $event, string $json): bool',
      '    {',
      '        if (!$this->known($event)) {',
      '            return false;',
      '        }',
      '        try {',
      `            $payload = ${json}::decode($json);`,
      `        } catch (${deserialization} $exception) {`,
      '            throw new InvalidEventException($event, [$exception->getViolation()]);',
      '        }',
      '',
      '        return $this->dispatchDecoded($event, $payload);',
      '    }',
      '',
      '    /**',
      '     * Same as dispatch, with the payload already decoded as associative arrays (the detail of an EventBridge event, say).',
      '     *',
      '     * @param mixed $payload',
      '     */',
      '    public function dispatchDecoded(string $event, $payload): bool',
      '    {',
      '        if (!$this->known($event)) {',
      '            return false;',
      '        }',
      '        switch ($event) {',
      ...model.events.flatMap((event) => {
        const type = file.use(`${names.model}\\${payloadClass(event)}`);
        return [
          `            case Events::${eventConstant(event)}:`,
          `                $value = $this->read($event, $payload, static fn (array $data): ${type} => ${readModel(file, { model, names }, payloadSchema(event), 'fromArray', '$data')});`,
          `                \\assert($value instanceof ${type});`,
          `                $this->handler->${event.id}($value);`,
          '                break;',
        ];
      }),
      '        }',
      '',
      '        return true;',
      '    }',
      '',
      '    private function known(string $event): bool',
      '    {',
      '        if (Events::has($event)) {',
      '            return true;',
      '        }',
      '        if ($this->unknownEvents === self::REJECT_UNKNOWN) {',
      '            throw new UnknownEventException($event);',
      '        }',
      '',
      '        return false;',
      '    }',
      '',
      '    /**',
      '     * @param mixed $payload',
      '     * @param callable(array<string, mixed>): object $hydrate',
      '     */',
      '    private function read(string $event, $payload, callable $hydrate): object',
      '    {',
      '        try {',
      `            $value = $hydrate(${read}::object($payload, ''));`,
      `        } catch (${deserialization} $exception) {`,
      '            throw new InvalidEventException($event, [$exception->getViolation()]);',
      '        }',
      `        /** @var list<${violation}> $violations */`,
      '        $violations = $value->validate();',
      '        if ($violations !== []) {',
      '            throw new InvalidEventException($event, $violations);',
      '        }',
      '',
      '        return $value;',
      '    }',
      '}',
    ];
  });
}

function invalidEvent(names: PhpNames): { path: string; content: string } {
  return source(names, 'InvalidEventException', (file) => {
    const violation = file.use(`${names.support}\\Violation`);
    return [
      '/** Thrown when the payload of an event breaks the contract; it is neither handled nor published. */',
      'final class InvalidEventException extends \\InvalidArgumentException',
      '{',
      '    private string $event;',
      '',
      `    /** @var list<${violation}> */`,
      '    private array $violations;',
      '',
      '    /**',
      `     * @param list<${violation}> $violations`,
      '     */',
      '    public function __construct(string $event, array $violations)',
      '    {',
      '        $this->event = $event;',
      '        $this->violations = $violations;',
      "        parent::__construct('Invalid payload of event ' . $event . ': ' . implode('; ', array_map('strval', $violations)));",
      '    }',
      '',
      '    /** Name of the event, e.g. order.placed. */',
      '    public function getEvent(): string',
      '    {',
      '        return $this->event;',
      '    }',
      '',
      '    /**',
      `     * @return list<${violation}>`,
      '     */',
      '    public function getViolations(): array',
      '    {',
      '        return $this->violations;',
      '    }',
      '}',
    ];
  });
}

function unknownEvent(names: PhpNames): { path: string; content: string } {
  return source(names, 'UnknownEventException', () => [
    '/** Thrown by a dispatcher that rejects unknown events when it receives one this library does not know. */',
    'final class UnknownEventException extends \\RuntimeException',
    '{',
    '    private string $event;',
    '',
    '    public function __construct(string $event)',
    '    {',
    '        $this->event = $event;',
    "        parent::__construct('Unknown event ' . $event);",
    '    }',
    '',
    '    public function getEvent(): string',
    '    {',
    '        return $this->event;',
    '    }',
    '}',
  ]);
}

function message(names: PhpNames): { path: string; content: string } {
  return source(names, 'EventMessage', () => [
    '/** An event ready to be sent: its name, the media type and the JSON body of its payload. */',
    'final class EventMessage',
    '{',
    '    private string $name;',
    '',
    '    private string $contentType;',
    '',
    '    private string $body;',
    '',
    '    public function __construct(string $name, string $contentType, string $body)',
    '    {',
    '        $this->name = $name;',
    '        $this->contentType = $contentType;',
    '        $this->body = $body;',
    '    }',
    '',
    '    /** Name of the event, e.g. order.placed. */',
    '    public function getName(): string',
    '    {',
    '        return $this->name;',
    '    }',
    '',
    '    public function getContentType(): string',
    '    {',
    '        return $this->contentType;',
    '    }',
    '',
    '    /** JSON payload. */',
    '    public function getBody(): string',
    '    {',
    '        return $this->body;',
    '    }',
    '}',
  ]);
}

function transport(names: PhpNames): { path: string; content: string } {
  return source(names, 'EventTransport', () => [
    '/** Sends events through whatever the application chooses: EventBridge, SQS, HTTP to subscribers... */',
    'interface EventTransport',
    '{',
    '    public function send(EventMessage $message): void;',
    '}',
  ]);
}

function publisher(model: ApiModel, names: PhpNames): { path: string; content: string } {
  return source(names, 'EventPublisher', (file) => {
    const json = file.use(`${names.support}\\Json`);
    return [
      '/** Publishes the events of the API: validates each payload against the contract and hands it to the transport. */',
      'final class EventPublisher',
      '{',
      '    private EventTransport $transport;',
      '',
      '    public function __construct(EventTransport $transport)',
      '    {',
      '        $this->transport = $transport;',
      '    }',
      ...model.events.flatMap((event) => [
        '',
        ...eventDoc(event, ['@throws InvalidEventException when the payload breaks the contract (nothing is sent)']),
        `    public function ${event.id}(${file.use(`${names.model}\\${payloadClass(event)}`)} $payload): void`,
        '    {',
        '        $violations = $payload->validate();',
        '        if ($violations !== []) {',
        `            throw new InvalidEventException(Events::${eventConstant(event)}, $violations);`,
        '        }',
        `        $this->transport->send(new EventMessage(Events::${eventConstant(event)}, ${phpString(event.payload.mediaType)}, ${json}::encode($payload)));`,
        '    }',
      ]),
      '}',
    ];
  });
}

/** Writes the events namespace; nothing when the contract has no events. */
export function writeEvents(context: GenerateContext, names: PhpNames, server: boolean): void {
  const { model } = context;
  if (model.events.length === 0) return;
  const files = [catalog(model, names), handler(model, names), dispatcher(model, names), invalidEvent(names), unknownEvent(names)];
  if (server) files.push(message(names), transport(names), publisher(model, names));
  for (const { path, content } of files) context.write(path, content);
  for (const event of model.events) {
    context.symbol(`event:${event.name}`, `${event.id}(${payloadClass(event)}): void`);
    if (server) context.symbol(`publisher:${event.name}`, `${event.id}(${payloadClass(event)}): void`);
  }
}

/** A payload the dispatcher must reject: an object missing its required properties, or not an object. */
function invalidJson(model: ApiModel, event: ApiEvent): string {
  const schema = objectSchema(model, event.payload.type.type);
  return schema && !schema.properties.some((property) => property.required) ? '[1]' : '{}';
}

/** Tests of the events: each one dispatched (and published, in servers) with its example; invalid payloads rejected. */
export function writeEventTests(context: GenerateContext, names: PhpNames, testsNamespace: string, server: boolean): void {
  const { model } = context;
  if (model.events.length === 0) return;
  const file = new PhpFile(testsNamespace, 'EventsTest', 'tests');
  const ns = eventsNamespace(names);
  for (const name of ['EventDispatcher', 'EventHandler', 'Events', 'InvalidEventException', 'UnknownEventException', ...(server ? ['EventMessage', 'EventPublisher', 'EventTransport'] : [])]) file.use(`${ns}\\${name}`);
  const json = file.use(`${names.support}\\Json`);
  const methods: string[][] = [];

  /** An anonymous handler recording what it receives for one event. */
  const recorder = (event: ApiEvent, type: string, body: string) => [
    `        $handler = new class() extends EventHandler {`,
    '            /** @var list<object> */',
    '            public array $received = [];',
    '',
    `            public function ${event.id}(${type} $payload): void`,
    '            {',
    `                ${body}`,
    '            }',
    '        };',
  ];

  for (const event of model.events) {
    const type = file.use(`${names.model}\\${payloadClass(event)}`);
    const sample = phpString(compactJson(eventSample(model, event)));
    const method = phpClass(event.id);
    methods.push([
      `    public function testDispatches${method}(): void`,
      '    {',
      ...recorder(event, type, '$this->received[] = $payload;'),
      `        self::assertTrue((new EventDispatcher($handler))->dispatch(Events::${eventConstant(event)}, ${sample}));`,
      `        self::assertTrue((new EventDispatcher($handler))->dispatchDecoded(Events::${eventConstant(event)}, ${json}::decode(${sample})));`,
      '        self::assertCount(2, $handler->received);',
      `        JsonAssert::same(${sample}, ${json}::encode($handler->received[0]));`,
      '    }',
    ]);
    methods.push([
      `    public function testRejectsAnInvalid${method}(): void`,
      '    {',
      ...recorder(event, type, "throw new \\LogicException('an invalid payload must not reach the handler');"),
      '        $dispatcher = new EventDispatcher($handler);',
      '        try {',
      `            $dispatcher->dispatch(Events::${eventConstant(event)}, ${phpString(invalidJson(model, event))});`,
      "            self::fail('the payload must be rejected');",
      '        } catch (InvalidEventException $exception) {',
      `            self::assertSame(Events::${eventConstant(event)}, $exception->getEvent());`,
      '            self::assertNotEmpty($exception->getViolations());',
      '        }',
      '        $this->expectException(InvalidEventException::class);',
      `        $dispatcher->dispatch(Events::${eventConstant(event)}, '{');`,
      '    }',
    ]);
    if (server) {
      methods.push([
        `    public function testPublishes${method}(): void`,
        '    {',
        '        $transport = new RecordingTransport();',
        `        (new EventPublisher($transport))->${event.id}(${readModel(file, { model, names }, payloadSchema(event), 'fromJson', sample)});`,
        '        self::assertCount(1, $transport->sent);',
        `        self::assertSame(Events::${eventConstant(event)}, $transport->sent[0]->getName());`,
        `        self::assertSame(${phpString(event.payload.mediaType)}, $transport->sent[0]->getContentType());`,
        `        JsonAssert::same(${sample}, $transport->sent[0]->getBody());`,
        ...recorder(event, type, '$this->received[] = $payload;'),
        '        (new EventDispatcher($handler))->dispatch($transport->sent[0]->getName(), $transport->sent[0]->getBody());',
        '        self::assertCount(1, $handler->received);',
        '    }',
      ]);
      const schema = objectSchema(model, event.payload.type.type);
      if (schema?.properties.some((property) => property.required)) {
        methods.push([
          `    public function testDoesNotPublishAnInvalid${method}(): void`,
          '    {',
          '        $transport = new RecordingTransport();',
          '        try {',
          `            (new EventPublisher($transport))->${event.id}(new ${type}());`,
          "            self::fail('the payload must be rejected');",
          '        } catch (InvalidEventException $exception) {',
          '            self::assertSame([], $transport->sent);',
          '        }',
          '    }',
        ]);
      }
    }
  }
  const first = model.events[0]!;
  methods.push(
    [
      '    public function testEventsWithoutAMethodAreValidatedAndIgnored(): void',
      '    {',
      '        $dispatcher = new EventDispatcher(new class() extends EventHandler {',
      '        });',
      `        self::assertTrue($dispatcher->dispatch(Events::${eventConstant(first)}, ${phpString(compactJson(eventSample(model, first)))}));`,
      '        $this->expectException(InvalidEventException::class);',
      `        $dispatcher->dispatch(Events::${eventConstant(first)}, ${phpString(invalidJson(model, first))});`,
      '    }',
    ],
    [
      '    public function testUnknownEventsAreIgnoredOrRejected(): void',
      '    {',
      '        $handler = new class() extends EventHandler {',
      '        };',
      "        self::assertFalse((new EventDispatcher($handler))->dispatch('unknown.event', 'not json'));",
      '        try {',
      "            (new EventDispatcher($handler, EventDispatcher::REJECT_UNKNOWN))->dispatch('unknown.event', '{}');",
      "            self::fail('the event must be rejected');",
      '        } catch (UnknownEventException $exception) {',
      "            self::assertSame('unknown.event', $exception->getEvent());",
      '        }',
      '    }',
    ],
    [
      '    public function testTheCatalogListsEveryEvent(): void',
      '    {',
      `        self::assertSame(${phpString(JSON.stringify(model.events.map((event) => event.name)))}, ${json}::encode(array_keys(Events::CATALOG)));`,
      '    }',
    ],
  );

  const body = [
    '/** Every event is dispatched' + (server ? ' and published' : '') + ' with its example, and an invalid payload is rejected. */',
    `final class EventsTest extends ${file.use('PHPUnit\\Framework\\TestCase')}`,
    '{',
    methods.map((lines) => lines.join('\n')).join('\n\n'),
    '}',
  ];
  if (server) {
    body.push(
      '',
      '/** Keeps the events instead of sending them. */',
      'final class RecordingTransport implements EventTransport',
      '{',
      '    /** @var list<EventMessage> */',
      '    public array $sent = [];',
      '',
      '    public function send(EventMessage $message): void',
      '    {',
      '        $this->sent[] = $message;',
      '    }',
      '}',
    );
  }
  context.write(file.path, file.render(body.join('\n')));
}
