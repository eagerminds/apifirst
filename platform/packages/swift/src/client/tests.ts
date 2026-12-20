import {
  compactJson,
  eventSample,
  isTriState,
  mapPath,
  objectSchema,
  payloadSchema,
  sampleObject,
  sampleOf,
  statusName,
  type ApiEvent,
  type ApiGroup,
  type ApiModel,
  type Content,
  type HeaderView,
  type ObjectSchema,
  type OperationView,
  type OutcomeView,
  type Parameter,
} from '@api-first/core/sdk';
import { GENERATED_NOTICE, bare, swiftIdentifier, swiftLiteral, swiftString, swiftTypeName } from '../common/swift.js';
import { eventMethod } from './events.js';
import { paramMember } from './operations.js';

/**
 * XCTest sources of the Swift client: model round trips, one test per operation against a fake
 * transport (method, URL, headers, credentials, body and result) and the events.
 */

const SUPPORT = (module: string) => `${GENERATED_NOTICE}

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Foundation
import XCTest
@testable import ${module}

/// Answers every request with a canned response and remembers what it received.
actor FakeTransport: HTTPTransport {
    private(set) var requests: [HTTPRequest] = []
    private var answer = HTTPResponse(status: 200)

    func respond(_ status: Int, contentType: String? = nil, body: String = "", headers: [(name: String, value: String)] = []) {
        var lines = headers
        if let contentType {
            lines.insert((name: "Content-Type", value: contentType), at: 0)
        }
        answer = HTTPResponse(status: status, headers: lines, body: Data(body.utf8))
    }

    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        requests.append(request)
        return answer
    }

    var last: HTTPRequest {
        requests[requests.count - 1]
    }
}

func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try ApiClient.makeDecoder().decode(type, from: Data(json.utf8))
}

/// Compares JSON documents by value: the order of the properties does not matter.
func assertJSONData(_ actual: Data?, _ expected: String, file: StaticString = #filePath, line: UInt = #line) throws {
    let value = try JSONDecoder().decode(JSONValue.self, from: actual ?? Data("null".utf8))
    XCTAssertEqual(value, try JSONDecoder().decode(JSONValue.self, from: Data(expected.utf8)), file: file, line: line)
}

/// Compares the JSON a value is written as with the expected document.
func assertJSON(_ value: some Encodable, _ expected: String, file: StaticString = #filePath, line: UInt = #line) throws {
    try assertJSONData(try ApiClient.makeEncoder().encode(value), expected, file: file, line: line)
}

/// Fields of an application/x-www-form-urlencoded body.
func formFields(_ body: Data?) -> [String: String] {
    var fields: [String: String] = [:]
    for pair in String(decoding: body ?? Data(), as: UTF8.self).split(separator: "&") {
        let parts = pair.split(separator: "=", maxSplits: 1).map { String($0).replacingOccurrences(of: "+", with: " ").removingPercentEncoding ?? String($0) }
        fields[parts[0]] = parts.count > 1 ? parts[1] : ""
    }
    return fields
}

/// Thrown by a test handler that must not be called.
struct UnexpectedCall: Error {}
`;

/** Swift literal of the sample instance of an object schema, through its initializer. */
function initLiteral(model: ApiModel, schema: ObjectSchema, sample: Record<string, unknown>): string {
  const args = schema.properties
    .filter((property) => property.name !== schema.discriminator?.propertyName && property.name in sample)
    .map((property) => {
      const value = sample[property.name];
      const literal = swiftLiteral(model, property.type, value);
      return `${bare(swiftIdentifier(property.name))}: ${isTriState(property) ? (value === null ? '.null' : `.value(${literal})`) : literal}`;
    });
  return `${swiftTypeName(schema.name)}(${args.join(', ')})`;
}

function sampleStrings(model: ApiModel, parameter: Parameter): string[] {
  const sample = sampleOf(model, parameter.type, 'full', parameter.name);
  return (Array.isArray(sample) ? sample : [sample]).map((value) => String(value));
}

function callArguments(model: ApiModel, view: OperationView, body?: string): string[] {
  const list = view.pathParams.map((parameter) => `${bare(swiftIdentifier(parameter.name))}: ${swiftLiteral(model, parameter.type, sampleOf(model, parameter.type, 'full', parameter.name))}`);
  if (view.body) {
    if (body !== undefined) list.push(`body: ${body}`);
    else if (view.body.kind === 'json') list.push(`body: ${swiftLiteral(model, view.body.type, sampleOf(model, view.body.type, 'full'))}`);
    else if (view.body.kind === 'form' || view.body.kind === 'multipart') {
      const form = objectSchema(model, view.body.type.type)!;
      list.push(`body: ${initLiteral(model, form, sampleObject(model, form.name, 'full'))}`);
    } else if (view.body.kind === 'text') list.push('body: "sample"');
    else list.push(`body: FileContent(data: Data("sample-content".utf8), contentType: ${swiftString(view.body.mediaType)})`);
  }
  if (view.paramsName) {
    const members = view.optionParams.map((parameter) => `${bare(paramMember(parameter))}: ${swiftLiteral(model, parameter.type, sampleOf(model, parameter.type, 'full', parameter.name))}`);
    list.push(`params: ${view.paramsName}(${members.join(', ')})`);
  }
  return list;
}

function respond(model: ApiModel, status: number, result: Content | undefined, headers: HeaderView[] = []): string {
  const lines = headers.flatMap((header) => {
    const value = sampleOf(model, header.type, 'full', header.name);
    return (Array.isArray(value) ? (header.name.toLowerCase() === 'set-cookie' ? value.map(String) : [value.map(String).join(', ')]) : [String(value)]).map((text) => `(name: ${swiftString(header.name)}, value: ${swiftString(text)})`);
  });
  const extra = lines.length > 0 ? `, headers: [${lines.join(', ')}]` : '';
  if (result?.kind === 'json') return `await transport.respond(${status}, contentType: ${swiftString(result.mediaType)}, body: ${swiftString(compactJson(sampleOf(model, result.type, 'full')))}${extra})`;
  if (result) return `await transport.respond(${status}, contentType: ${swiftString(result.mediaType)}, body: ${result.kind === 'text' ? '"sample"' : '"sample-content"'}${extra})`;
  return `await transport.respond(${status}${extra})`;
}

function resultAssertions(model: ApiModel, content: Content | undefined, value: string): string[] {
  if (!content) return [];
  if (content.kind === 'json') return [`try assertJSON(${value}, ${swiftString(compactJson(sampleOf(model, content.type, 'full')))})`];
  if (content.kind === 'binary') return [`XCTAssertEqual(String(decoding: ${value}.data, as: UTF8.self), "sample-content")`];
  return [`XCTAssertEqual(${value}, "sample")`];
}

function outcomeAssertions(model: ApiModel, view: OperationView, outcome: OutcomeView): string[] {
  const bindings = [...(outcome.result ? ['body'] : []), ...outcome.headers.map((header) => bare(swiftIdentifier(header.key)))];
  const pattern = bindings.length > 0 ? `.${statusName(outcome.status)}(${bindings.map((name) => `let ${name}`).join(', ')})` : `.${statusName(outcome.status)}`;
  const lines = [`guard case ${pattern} = result else {`, `    return XCTFail("expected the ${outcome.status} result of ${view.operation.id}, got \\(result)")`, '}'];
  lines.push(...resultAssertions(model, outcome.result, 'body'));
  for (const header of outcome.headers) {
    const value = sampleOf(model, header.type, 'full', header.name);
    lines.push(`XCTAssertEqual(${bare(swiftIdentifier(header.key))}, ${swiftLiteral(model, header.type, value)})`);
  }
  return lines;
}

function operationTests(model: ApiModel, group: ApiGroup, credential: (scheme: string) => string): string[] {
  const tests: string[] = [];
  for (const view of group.operations) {
    const { operation } = view;
    const name = `${operation.id.charAt(0).toUpperCase()}${operation.id.slice(1)}`;
    const path = `/base${mapPath(operation.path, (parameter) => encodeURIComponent(sampleStrings(model, view.pathParams.find((candidate) => candidate.name === parameter)!)[0] ?? ''))}`;
    const query = view.queryParams
      .flatMap((parameter) => {
        const values = sampleStrings(model, parameter);
        return parameter.explode ? values.map((value) => `${parameter.name}=${value}`) : [`${parameter.name}=${values.join(',')}`];
      })
      .join('&');
    const call = `try await api.${operation.id}(${callArguments(model, view).join(', ')})`;
    const returns = view.resultForm || view.result;
    const first = view.resultForm ? view.outcomes[0]! : undefined;
    const lines = [
      first ? respond(model, first.status, first.result, first.headers) : respond(model, view.successStatus, view.result),
      returns ? `let result = ${call}` : call,
      'let request = await transport.last',
      `XCTAssertEqual(request.method, ${swiftString(operation.method.toUpperCase())})`,
      `XCTAssertEqual(URLComponents(url: request.url, resolvingAgainstBaseURL: false)?.percentEncodedPath, ${swiftString(path)})`,
      `XCTAssertEqual(request.url.query?.removingPercentEncoding ?? "", ${swiftString(query)})`,
    ];
    for (const parameter of view.headerParams) lines.push(`XCTAssertEqual(request.headers[${swiftString(parameter.name)}], ${swiftString(sampleStrings(model, parameter).join(','))})`);
    for (const schemeName of Object.keys(operation.security[0] ?? {})) {
      const scheme = model.securitySchemes[schemeName];
      if (scheme?.type === 'http' && scheme.scheme === 'bearer') lines.push(`XCTAssertEqual(request.headers["Authorization"], ${swiftString(`Bearer ${credential(schemeName)}`)})`);
      else if (scheme?.type === 'apiKey' && scheme.in === 'header') lines.push(`XCTAssertEqual(request.headers[${swiftString(scheme.parameterName)}], ${swiftString(credential(schemeName))})`);
    }
    if (operation.security.length === 0) lines.push('XCTAssertNil(request.headers["Authorization"])');

    if (view.body?.kind === 'json') {
      lines.push(`XCTAssertEqual(request.headers["Content-Type"], ${swiftString(view.body.mediaType)})`, `try assertJSONData(request.body, ${swiftString(compactJson(sampleOf(model, view.body.type, 'full')))})`);
    } else if (view.body?.kind === 'form') {
      lines.push(`XCTAssertEqual(request.headers["Content-Type"], ${swiftString(view.body.mediaType)})`, 'let fields = formFields(request.body)');
      for (const property of objectSchema(model, view.body.type.type)!.properties) {
        const value = sampleOf(model, property.type, 'full', property.name);
        lines.push(`XCTAssertEqual(fields[${swiftString(property.name)}], ${swiftString(Array.isArray(value) ? String(value[value.length - 1]) : String(value))})`);
      }
    } else if (view.body?.kind === 'multipart') {
      lines.push('XCTAssertTrue(request.headers["Content-Type"]?.hasPrefix("multipart/form-data; boundary=") ?? false)', 'let multipart = String(decoding: request.body ?? Data(), as: UTF8.self)');
      for (const property of objectSchema(model, view.body.type.type)!.properties) {
        lines.push(`XCTAssertTrue(multipart.contains("name=\\"${property.name}\\""), "part ${property.name}")`);
        if (property.type.type.kind === 'binary') lines.push('XCTAssertTrue(multipart.contains("sample-content"))');
      }
    } else if (view.body) {
      lines.push(`XCTAssertEqual(request.headers["Content-Type"], ${swiftString(view.body.mediaType)})`);
    } else {
      lines.push('XCTAssertNil(request.body)');
    }

    if (first) lines.push(...outcomeAssertions(model, view, first));
    else lines.push(...resultAssertions(model, view.result, 'result'));
    tests.push([`    func test${name}() async throws {`, ...lines.map((line) => `        ${line}`), '    }'].join('\n'));

    if (view.resultForm) {
      for (const outcome of view.outcomes.slice(1)) {
        tests.push(
          [
            `    func test${name}Returns${outcome.status}() async throws {`,
            `        ${respond(model, outcome.status, outcome.result, outcome.headers)}`,
            `        let result = ${call}`,
            ...outcomeAssertions(model, view, outcome).map((line) => `        ${line}`),
            '    }',
          ].join('\n'),
        );
      }
    }

    const schema = view.body?.kind === 'json' ? objectSchema(model, view.body.type.type) : undefined;
    const triState = schema?.properties.find(isTriState);
    if (schema && triState && !schema.properties.some((property) => property.required)) {
      const type = swiftTypeName(schema.name);
      tests.push(
        [
          `    func test${name}SendsAnExplicitNullApartFromAnAbsentProperty() async throws {`,
          `        ${first ? respond(model, first.status, first.result, first.headers) : respond(model, view.successStatus, view.result)}`,
          `        _ = try await api.${operation.id}(${callArguments(model, view, `${type}(${bare(swiftIdentifier(triState.name))}: .null)`).join(', ')})`,
          `        try assertJSONData(await transport.last.body, ${swiftString(compactJson({ [triState.name]: null }))})`,
          `        _ = try await api.${operation.id}(${callArguments(model, view, `${type}()`).join(', ')})`,
          '        try assertJSONData(await transport.last.body, "{}")',
          '    }',
        ].join('\n'),
      );
    }
  }

  const failing = group.operations.find((view) => view.errors.some((response) => response.contents.some((content) => content.kind === 'json' && objectSchema(model, content.type.type))));
  if (failing) {
    const response = failing.errors.find((candidate) => candidate.contents.some((content) => content.kind === 'json' && objectSchema(model, content.type.type)))!;
    const content = response.contents.find((candidate) => candidate.kind === 'json')!;
    const status = /^\d+$/.test(response.status) ? Number(response.status) : 500;
    const sample = compactJson(sampleOf(model, content.type, 'full'));
    const type = swiftTypeName(objectSchema(model, content.type.type)!.name);
    tests.push(
      [
        '    func testErrorResponsesThrowAnApiErrorWithTheErrorModel() async throws {',
        `        await transport.respond(${status}, contentType: ${swiftString(content.mediaType)}, body: ${swiftString(sample)})`,
        '        do {',
        `            _ = try await api.${failing.operation.id}(${callArguments(model, failing).join(', ')})`,
        '            XCTFail("an error status must throw")',
        '        } catch let error as ApiError {',
        `            XCTAssertEqual(error.status, ${status})`,
        `            try assertJSON(try error.decodeBody(as: ${type}.self), ${swiftString(sample)})`,
        '        }',
        '    }',
      ].join('\n'),
    );
  }
  return tests;
}

function apiTests(model: ApiModel, group: ApiGroup, module: string): string {
  const credential = (scheme: string) => `test-${scheme}`;
  const schemes = Object.values(model.securitySchemes);
  return `${GENERATED_NOTICE}

import Foundation
import XCTest
@testable import ${module}

final class ${group.name}ApiTests: XCTestCase {
    private let transport = FakeTransport()

    private var api: ${group.name}Api {
        ${group.name}Api(client: ApiClient(baseURL: URL(string: "http://localhost/base/")!, credentials: Credentials(${schemes.map((scheme) => `${bare(swiftIdentifier(scheme.name))}: .value(${swiftString(credential(scheme.name))})`).join(', ')}), transport: transport))
    }

${operationTests(model, group, credential).join('\n\n')}
}
`;
}

function modelTests(model: ApiModel, module: string): string {
  const tests = Object.values(model.schemas)
    .filter((schema): schema is ObjectSchema => schema.kind === 'object' && !schema.properties.some((property) => property.type.type.kind === 'binary'))
    .map((schema) => {
      const samples = (['full', 'minimal', 'nulls'] as const).map((mode) => swiftString(compactJson(sampleObject(model, schema.name, mode))));
      return [`    func test${swiftTypeName(schema.name)}() throws {`, `        for json in [${samples.join(', ')}] {`, `            try assertJSON(try decode(${swiftTypeName(schema.name)}.self, json), json)`, '        }', '    }'].join('\n');
    });
  return `${GENERATED_NOTICE}

import Foundation
import XCTest
@testable import ${module}

/// Every model reads and writes the JSON the contract describes: optional properties are omitted
/// when absent, nullable ones keep an explicit null, and nothing else is added.
final class ModelJSONTests: XCTestCase {
${tests.join('\n\n')}
}
`;
}

function invalidJson(model: ApiModel, event: ApiEvent): string {
  const schema = objectSchema(model, event.payload.type.type);
  return schema && !schema.properties.some((property) => property.required) ? '[]' : '{}';
}

function eventTests(model: ApiModel, module: string): string {
  const events = model.events;
  const method = (event: ApiEvent) => eventMethod(event);
  const handler = (name: string, body: (event: ApiEvent) => string) =>
    [`private struct ${name}: EventHandler {`, ...(name === 'Recorder' ? ['    let received: Received', ''] : []), ...events.map((event) => `    func ${method(event)}(_ payload: ${swiftTypeName(payloadSchema(event))}) async throws {\n        ${body(event)}\n    }`), '}'].join('\n');
  const tests = events.map((event) => {
    const name = `${event.id.charAt(0).toUpperCase()}${event.id.slice(1)}`;
    const sample = swiftString(compactJson(eventSample(model, event)));
    return `    func testDispatches${name}() async throws {
        let received = Received()
        let known = try await EventDispatcher(handler: Recorder(received: received)).dispatch(event: ${swiftString(event.name)}, json: ${sample})
        XCTAssertTrue(known)
        let payloads = await received.payloads
        XCTAssertEqual(payloads.count, 1)
        try assertJSONData(payloads.first, ${sample})
    }

    func testRejectsAnInvalid${name}() async throws {
        let dispatcher = EventDispatcher(handler: Rejecting())
        do {
            try await dispatcher.dispatch(event: ${swiftString(event.name)}, json: ${swiftString(invalidJson(model, event))})
            XCTFail("the payload must be rejected")
        } catch let error as InvalidEventError {
            XCTAssertEqual(error.event, ${swiftString(event.name)})
            XCTAssertFalse(error.violations.isEmpty)
        }
        do {
            try await dispatcher.dispatch(event: ${swiftString(event.name)}, json: "{")
            XCTFail("text that is not JSON must be rejected")
        } catch is InvalidEventError {
        }
    }`;
  });
  const first = events[0]!;
  return `${GENERATED_NOTICE}

import Foundation
import XCTest
@testable import ${module}

/// Keeps what a handler receives, as JSON.
private actor Received {
    private(set) var payloads: [Data] = []

    func add(_ payload: some Encodable & Sendable) throws {
        payloads.append(try ApiClient.makeEncoder().encode(payload))
    }
}

${handler('Recorder', () => 'try await received.add(payload)')}

${handler('Rejecting', () => 'throw UnexpectedCall()')}

private struct Ignoring: EventHandler {}

/// Every event is dispatched with its example, and an invalid payload is rejected.
final class EventsTests: XCTestCase {
${tests.join('\n\n')}

    func testEventsWithoutAMethodAreValidatedAndIgnored() async throws {
        let dispatcher = EventDispatcher(handler: Ignoring())
        let known = try await dispatcher.dispatch(event: ${swiftString(first.name)}, json: ${swiftString(compactJson(eventSample(model, first)))})
        XCTAssertTrue(known)
        do {
            try await dispatcher.dispatch(event: ${swiftString(first.name)}, json: ${swiftString(invalidJson(model, first))})
            XCTFail("the payload must be rejected")
        } catch is InvalidEventError {
        }
    }

    func testUnknownEventsAreIgnoredOrRejected() async throws {
        let ignored = try await EventDispatcher(handler: Ignoring()).dispatch(event: "unknown.event", json: "not json")
        XCTAssertFalse(ignored)
        do {
            try await EventDispatcher(handler: Ignoring(), unknownEvents: .reject).dispatch(event: "unknown.event", json: "{}")
            XCTFail("the event must be rejected")
        } catch let error as UnknownEventError {
            XCTAssertEqual(error.event, "unknown.event")
        }
    }

    func testTheCatalogListsEveryEvent() {
        XCTAssertEqual(Events.allCases.map(\\.rawValue), [${events.map((event) => swiftString(event.name)).join(', ')}])
    }
}
`;
}

/** Writes the test sources of the library. */
export function testSources(model: ApiModel, groups: ApiGroup[], module: string): Array<{ path: string; content: string }> {
  const root = `Tests/${module}Tests`;
  const files = [
    { path: `${root}/Support.swift`, content: SUPPORT(module) },
    { path: `${root}/ModelJSONTests.swift`, content: modelTests(model, module) },
    ...groups.map((group) => ({ path: `${root}/${group.name}ApiTests.swift`, content: apiTests(model, group, module) })),
  ];
  if (model.events.length > 0) files.push({ path: `${root}/EventsTests.swift`, content: eventTests(model, module) });
  return files;
}
