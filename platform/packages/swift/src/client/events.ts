import { eventSchemas, payloadSchema, type ApiEvent, type ApiModel, type GenerateContext, type NamedSchema, type TypeUse } from '@api-first/core/sdk';
import { GENERATED_NOTICE, bare, docs, escape, swiftString, swiftTypeName } from '../common/swift.js';

/**
 * Events of the contract (webhooks) in the Swift client (Sources/<Module>/Events.swift): the
 * catalog (Events), a handler protocol whose methods do nothing by default, and a dispatcher that
 * validates the JSON it receives against the contract (EventValidator interprets the schemas, as
 * data) before decoding it into the model.
 */

const VALIDATOR = String.raw`/// One broken rule of the contract: where (property path, or "body") and what.
public struct Violation: Hashable, Sendable, CustomStringConvertible {
    public let field: String
    public let message: String

    public var description: String { "\(field) \(message)" }
}

/// Thrown when the payload of an event breaks the contract; it does not reach the handler.
public struct InvalidEventError: Error, Sendable, CustomStringConvertible {
    /// Name of the event, e.g. order.placed.
    public let event: String
    public let violations: [Violation]

    public var description: String { "Invalid payload of event \(event): \(violations.map(\.description).joined(separator: "; "))" }
}

/// Thrown by a dispatcher that rejects unknown events when it receives one this library does not know.
public struct UnknownEventError: Error, Sendable, CustomStringConvertible {
    public let event: String

    public var description: String { "Unknown event \(event)" }
}

/// Type of a value in the contract, with its constraints.
final class TypeSpec: Sendable {
    let kind: String
    let nullable: Bool
    let name: String?
    let items: TypeSpec?
    let values: TypeSpec?
    let format: String?
    let minLength: Int?
    let maxLength: Int?
    let pattern: String?
    let allowed: [String]?
    let minimum: Double?
    let exclusiveMinimum: Bool
    let maximum: Double?
    let exclusiveMaximum: Bool
    let multipleOf: Double?
    let minItems: Int?
    let maxItems: Int?
    let uniqueItems: Bool

    init(_ kind: String, nullable: Bool = false, name: String? = nil, items: TypeSpec? = nil, values: TypeSpec? = nil, format: String? = nil, minLength: Int? = nil, maxLength: Int? = nil, pattern: String? = nil, allowed: [String]? = nil, minimum: Double? = nil, exclusiveMinimum: Bool = false, maximum: Double? = nil, exclusiveMaximum: Bool = false, multipleOf: Double? = nil, minItems: Int? = nil, maxItems: Int? = nil, uniqueItems: Bool = false) {
        self.kind = kind
        self.nullable = nullable
        self.name = name
        self.items = items
        self.values = values
        self.format = format
        self.minLength = minLength
        self.maxLength = maxLength
        self.pattern = pattern
        self.allowed = allowed
        self.minimum = minimum
        self.exclusiveMinimum = exclusiveMinimum
        self.maximum = maximum
        self.exclusiveMaximum = exclusiveMaximum
        self.multipleOf = multipleOf
        self.minItems = minItems
        self.maxItems = maxItems
        self.uniqueItems = uniqueItems
    }
}

/// A property of an object schema.
struct PropertySpec: Sendable {
    let name: String
    let type: TypeSpec
    let required: Bool
}

/// A named schema of the contract: an object, an enumeration or a discriminated union.
enum SchemaSpec: Sendable {
    case object([PropertySpec])
    case enumeration([JSONValue])
    case union(property: String, mapping: [String: String])
}

/// Checks a JSON value against the schemas of the contract.
struct EventValidator: Sendable {
    let schemas: [String: SchemaSpec]

    /// Violations of a value against a named schema; empty when it is valid.
    func validate(_ schema: String, _ value: JSONValue) -> [Violation] {
        var errors: [Violation] = []
        checkNamed(schema, value, "", &errors)
        return errors
    }

    private func child(_ path: String, _ key: String) -> String {
        path.isEmpty ? key : "\(path).\(key)"
    }

    private func fail(_ errors: inout [Violation], _ path: String, _ message: String) {
        errors.append(Violation(field: path.isEmpty ? "body" : path, message: message))
    }

    private func check(_ spec: TypeSpec, _ value: JSONValue, _ path: String, _ errors: inout [Violation]) {
        if case .null = value {
            if !spec.nullable {
                fail(&errors, path, "must not be null")
            }
            return
        }
        switch spec.kind {
        case "string":
            guard case .string(let text) = value else {
                return fail(&errors, path, "must be a string")
            }
            checkString(spec, text, path, &errors)
        case "integer", "number":
            guard case .number(let number) = value else {
                return fail(&errors, path, "must be a number")
            }
            checkNumber(spec, number, path, &errors)
        case "boolean":
            guard case .bool = value else {
                return fail(&errors, path, "must be a boolean")
            }
        case "array":
            guard case .array(let items) = value else {
                return fail(&errors, path, "must be an array")
            }
            if let minItems = spec.minItems, items.count < minItems {
                fail(&errors, path, "must have at least \(minItems) item(s)")
            }
            if let maxItems = spec.maxItems, items.count > maxItems {
                fail(&errors, path, "must have at most \(maxItems) item(s)")
            }
            if spec.uniqueItems, Set(items).count != items.count {
                fail(&errors, path, "must not contain duplicate items")
            }
            for (index, item) in items.enumerated() {
                check(spec.items!, item, "\(path)[\(index)]", &errors)
            }
        case "map":
            guard case .object(let entries) = value else {
                return fail(&errors, path, "must be an object")
            }
            for key in entries.keys.sorted() {
                check(spec.values!, entries[key]!, child(path, key), &errors)
            }
        case "ref":
            checkNamed(spec.name!, value, path, &errors)
        default:
            return
        }
    }

    private func checkString(_ spec: TypeSpec, _ text: String, _ path: String, _ errors: inout [Violation]) {
        if let allowed = spec.allowed, !allowed.contains(text) {
            return fail(&errors, path, "must be \(allowed.joined(separator: " or "))")
        }
        let length = text.unicodeScalars.count
        if let minLength = spec.minLength, length < minLength {
            fail(&errors, path, "must have at least \(minLength) character(s)")
        }
        if let maxLength = spec.maxLength, length > maxLength {
            fail(&errors, path, "must have at most \(maxLength) character(s)")
        }
        if let pattern = spec.pattern, !matches(pattern, text) {
            fail(&errors, path, "does not match the expected format")
        }
        if let format = spec.format, !valid(format: format, text) {
            fail(&errors, path, "must be a valid \(format)")
        }
    }

    private func matches(_ pattern: String, _ text: String) -> Bool {
        guard let regex = try? NSRegularExpression(pattern: pattern) else {
            return false
        }
        return regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
    }

    private func valid(format: String, _ text: String) -> Bool {
        switch format {
        case "date":
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withFullDate]
            return matches("^\\d{4}-\\d{2}-\\d{2}$", text) && formatter.date(from: text) != nil
        case "date-time":
            return matches("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?(Z|[+-]\\d{2}:\\d{2})$", text) && DateTimeFormat.date(from: text) != nil
        case "uuid":
            return UUID(uuidString: text) != nil
        case "email":
            return matches("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$", text)
        default:
            return true
        }
    }

    private func checkNumber(_ spec: TypeSpec, _ number: Double, _ path: String, _ errors: inout [Violation]) {
        if spec.kind == "integer", number.rounded() != number {
            return fail(&errors, path, "must be an integer")
        }
        if let minimum = spec.minimum, spec.exclusiveMinimum ? number <= minimum : number < minimum {
            fail(&errors, path, "must be \(spec.exclusiveMinimum ? "greater than" : "at least") \(minimum)")
        }
        if let maximum = spec.maximum, spec.exclusiveMaximum ? number >= maximum : number > maximum {
            fail(&errors, path, "must be \(spec.exclusiveMaximum ? "less than" : "at most") \(maximum)")
        }
        if let multipleOf = spec.multipleOf, abs(number / multipleOf - (number / multipleOf).rounded()) > 1e-9 {
            fail(&errors, path, "must be a multiple of \(multipleOf)")
        }
    }

    private func checkNamed(_ name: String, _ value: JSONValue, _ path: String, _ errors: inout [Violation]) {
        guard let schema = schemas[name] else {
            return fail(&errors, path, "has no schema \(name)")
        }
        switch schema {
        case .enumeration(let values):
            if !values.contains(value) {
                fail(&errors, path, "is not one of the values of \(name)")
            }
        case .union(let property, let mapping):
            guard case .object(let object) = value else {
                return fail(&errors, path, "must be an object")
            }
            guard let tag = object[property] else {
                return fail(&errors, child(path, property), "is required")
            }
            guard case .string(let text) = tag, let variant = mapping[text] else {
                return fail(&errors, child(path, property), "must be one of \(mapping.keys.sorted().joined(separator: ", "))")
            }
            checkNamed(variant, value, path, &errors)
        case .object(let properties):
            guard case .object(let object) = value else {
                return fail(&errors, path, "must be an object")
            }
            for property in properties {
                if let item = object[property.name] {
                    check(property.type, item, child(path, property.name), &errors)
                } else if property.required {
                    fail(&errors, child(path, property.name), "is required")
                }
            }
        }
    }
}`;

function number(value: number): string {
  return Number.isInteger(value) ? `${value}` : String(value);
}

/** Swift expression building the TypeSpec of a type use. */
function specExpression(use: TypeUse): string {
  const { type, constraints } = use;
  const args: string[] = [];
  const kind = type.kind === 'binary' ? 'any' : type.kind;
  if (use.nullable) args.push('nullable: true');
  switch (type.kind) {
    case 'ref':
      args.push(`name: ${swiftString(type.name)}`);
      break;
    case 'array':
      args.push(`items: ${specExpression(type.items)}`);
      break;
    case 'map':
      args.push(`values: ${specExpression(type.values)}`);
      break;
    default:
      break;
  }
  if ((type.kind === 'string' || type.kind === 'integer' || type.kind === 'number') && type.format) {
    if (type.kind === 'string') args.push(`format: ${swiftString(type.format)}`);
  }
  if (type.kind === 'string') {
    if (constraints.minLength !== undefined) args.push(`minLength: ${constraints.minLength}`);
    if (constraints.maxLength !== undefined) args.push(`maxLength: ${constraints.maxLength}`);
    if (constraints.pattern !== undefined) args.push(`pattern: ${swiftString(constraints.pattern)}`);
  }
  if (type.kind === 'integer' || type.kind === 'number') {
    if (constraints.minimum !== undefined) args.push(`minimum: ${number(constraints.minimum)}`);
    if (constraints.exclusiveMinimum) args.push('exclusiveMinimum: true');
    if (constraints.maximum !== undefined) args.push(`maximum: ${number(constraints.maximum)}`);
    if (constraints.exclusiveMaximum) args.push('exclusiveMaximum: true');
    if (constraints.multipleOf !== undefined) args.push(`multipleOf: ${number(constraints.multipleOf)}`);
  }
  if (type.kind === 'array') {
    if (constraints.minItems !== undefined) args.push(`minItems: ${constraints.minItems}`);
    if (constraints.maxItems !== undefined) args.push(`maxItems: ${constraints.maxItems}`);
    if (constraints.uniqueItems) args.push('uniqueItems: true');
  }
  return `TypeSpec(${[swiftString(kind), ...args].join(', ')})`;
}

function schemaExpression(schema: NamedSchema): string {
  switch (schema.kind) {
    case 'object': {
      const properties = schema.properties.map((property) => {
        const spec = schema.discriminator?.propertyName === property.name ? `TypeSpec("string", allowed: [${swiftString(schema.discriminator.value)}])` : specExpression(property.type);
        return `            PropertySpec(name: ${swiftString(property.name)}, type: ${spec}, required: ${property.required}),`;
      });
      return properties.length === 0 ? '.object([])' : `.object([\n${properties.join('\n')}\n        ])`;
    }
    case 'enum':
      return `.enumeration([${schema.values.map((value) => (typeof value === 'number' ? `.number(${value})` : `.string(${swiftString(value)})`)).join(', ')}])`;
    case 'union':
      return `.union(property: ${swiftString(schema.discriminator.propertyName)}, mapping: [${Object.entries(schema.discriminator.mapping)
        .map(([value, variant]) => `${swiftString(value)}: ${swiftString(variant)}`)
        .join(', ')}])`;
  }
}

function payloadType(event: ApiEvent): string {
  return swiftTypeName(payloadSchema(event));
}

/** Case of an event in the Events enumeration and name of its handler method. */
export function eventMethod(event: ApiEvent): string {
  return escape(event.id);
}

function eventDocs(event: ApiEvent, indentation: string): string[] {
  return docs([event.summary, event.description, `Event "${event.name}".`], indentation);
}

/** Source of Events.swift. */
export function eventsSource(model: ApiModel): string {
  const reachable = eventSchemas(model);
  const schemas = Object.values(model.schemas).filter((schema) => reachable.has(schema.name));
  const events = model.events;
  const property = (name: string, value: (event: ApiEvent) => string, type: string) =>
    [`    public var ${name}: ${type} {`, '        switch self {', ...events.map((event) => `        case .${bare(eventMethod(event))}: return ${value(event)}`), '        }', '    }'].join('\n');
  return `${GENERATED_NOTICE}

import Foundation

/// Events of the API (the webhooks of the contract). The raw value is the name of the event on the wire.
public enum Events: String, CaseIterable, Sendable {
${events.flatMap((event) => [...docs([event.summary], '    '), ...(event.deprecated ? ['    @available(*, deprecated)'] : []), `    case ${eventMethod(event)} = ${swiftString(event.name)}`]).join('\n')}

${property('operationId', (event) => swiftString(event.id), 'String')}

    /// Name of the schema of the payload in the contract.
${property('schema', (event) => swiftString(payloadSchema(event)), 'String')}

${property('contentType', (event) => swiftString(event.payload.mediaType), 'String')}

${property('isDeprecated', (event) => String(event.deprecated), 'Bool')}
}

/// What the application does with the events it receives: one method per event. Every method has
/// a default implementation that does nothing, so a new event never breaks a handler: implement
/// the ones the application handles.
public protocol EventHandler: Sendable {
${events.flatMap((event) => [...eventDocs(event, '    '), `    func ${eventMethod(event)}(_ payload: ${payloadType(event)}) async throws`]).join('\n')}
}

extension EventHandler {
${events.flatMap((event, index) => [...(index > 0 ? [''] : []), ...(event.deprecated ? ['    @available(*, deprecated)'] : []), `    public func ${eventMethod(event)}(_ payload: ${payloadType(event)}) async throws {}`]).join('\n')}
}

/// Validates the events the application receives, whatever brought them (a queue, an event bus, an
/// HTTP request), and calls their method of the handler.
public struct EventDispatcher: Sendable {
    /// What to do with an event this library does not know, such as one added by a later version of the API.
    public enum UnknownEvents: Sendable {
        /// dispatch returns false.
        case ignore
        /// dispatch throws UnknownEventError.
        case reject
    }

    private let handler: any EventHandler
    private let unknownEvents: UnknownEvents

    public init(handler: any EventHandler, unknownEvents: UnknownEvents = .ignore) {
        self.handler = handler
        self.unknownEvents = unknownEvents
    }

    /// Validates the JSON payload of a received event against the contract and calls its method.
    ///
    /// - Returns: true when the event is known, false when it is unknown and ignored.
    /// - Throws: \`InvalidEventError\` when the payload breaks the contract, \`UnknownEventError\` for
    ///   an unknown event when unknown events are rejected, and whatever the handler throws.
    @discardableResult
    public func dispatch(event: String, payload: Data) async throws -> Bool {
        guard let known = Events(rawValue: event) else {
            if unknownEvents == .reject {
                throw UnknownEventError(event: event)
            }
            return false
        }
        let tree: JSONValue
        do {
            tree = try JSONDecoder().decode(JSONValue.self, from: payload)
        } catch {
            throw InvalidEventError(event: event, violations: [Violation(field: "body", message: "must be valid JSON")])
        }
        let violations = EventSchemas.validator.validate(known.schema, tree)
        if !violations.isEmpty {
            throw InvalidEventError(event: event, violations: violations)
        }
        switch known {
${events.map((event) => `        case .${bare(eventMethod(event))}:\n            try await handler.${eventMethod(event)}(read(${payloadType(event)}.self, known, payload))`).join('\n')}
        }
        return true
    }

    /// Same as dispatch, with the payload as JSON text.
    @discardableResult
    public func dispatch(event: String, json: String) async throws -> Bool {
        try await dispatch(event: event, payload: Data(json.utf8))
    }

    private func read<T: Decodable>(_ type: T.Type, _ event: Events, _ payload: Data) throws -> T {
        do {
            return try ApiClient.makeDecoder().decode(type, from: payload)
        } catch {
            throw InvalidEventError(event: event.rawValue, violations: [Violation(field: "body", message: String(describing: error))])
        }
    }
}

/// Schemas of the event payloads (and everything they reach), as data EventValidator interprets.
enum EventSchemas {
    static let validator = EventValidator(schemas: [
${schemas.map((schema) => `        ${swiftString(schema.name)}: ${schemaExpression(schema)},`).join('\n')}
    ])
}

${VALIDATOR}
`;
}

/** Declares the methods of the handler. */
export function declareEventSymbols(context: GenerateContext): void {
  for (const event of context.model.events) context.symbol(`event:${event.name}`, `${bare(eventMethod(event))}(_: ${payloadType(event)}) async throws`);
}
