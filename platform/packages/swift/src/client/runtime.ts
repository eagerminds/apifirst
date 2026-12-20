import type { ApiModel, SecurityScheme } from '@api-first/core/sdk';
import { GENERATED_NOTICE, docs, swiftIdentifier, swiftString } from '../common/swift.js';

/**
 * Runtime of the Swift client (Sources/<Module>/Client.swift): HTTP transport, request building,
 * JSON coding and the value types the models use. Only Foundation; on Linux, FoundationNetworking.
 */
const RUNTIME = String.raw`#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Foundation

// MARK: - Values

/// Any JSON value: the type of free-form values in the contract.
public enum JSONValue: Codable, Hashable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else {
            self = .object(try container.decode([String: JSONValue].self))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null:
            try container.encodeNil()
        case .bool(let value):
            try container.encode(value)
        case .number(let value):
            // Whole numbers are written without a fraction, as they arrived.
            if value.rounded() == value, abs(value) < 9_007_199_254_740_992 {
                try container.encode(Int64(value))
            } else {
                try container.encode(value)
            }
        case .string(let value):
            try container.encode(value)
        case .array(let value):
            try container.encode(value)
        case .object(let value):
            try container.encode(value)
        }
    }
}

/// A property that may be absent, null or hold a value (optional and nullable in the contract).
/// An optional cannot tell "not sent" from "explicitly null"; this type can, as a PATCH needs.
public enum Nullable<Wrapped> {
    case absent
    case null
    case value(Wrapped)

    /// The value, or nil when the property is absent or null.
    public var optional: Wrapped? {
        if case .value(let wrapped) = self {
            return wrapped
        }
        return nil
    }
}

extension Nullable: Sendable where Wrapped: Sendable {}
extension Nullable: Equatable where Wrapped: Equatable {}
extension Nullable: Hashable where Wrapped: Hashable {}

extension KeyedDecodingContainer {
    func decodeNullable<T: Decodable>(_ type: T.Type, forKey key: Key) throws -> Nullable<T> {
        guard contains(key) else {
            return .absent
        }
        if try decodeNil(forKey: key) {
            return .null
        }
        return .value(try decode(type, forKey: key))
    }
}

extension KeyedEncodingContainer {
    mutating func encodeNullable<T: Encodable>(_ value: Nullable<T>, forKey key: Key) throws {
        switch value {
        case .absent:
            break
        case .null:
            try encodeNil(forKey: key)
        case .value(let wrapped):
            try encode(wrapped, forKey: key)
        }
    }
}

/// Binary content sent to or received from the API, with its file name and media type when known.
public struct FileContent: Codable, Hashable, Sendable {
    public var data: Data
    public var filename: String?
    public var contentType: String?

    public init(data: Data, filename: String? = nil, contentType: String? = nil) {
        self.data = data
        self.filename = filename
        self.contentType = contentType
    }
}

/// RFC 3339 instants (format: date-time), as the contract writes them.
public enum DateTimeFormat {
    /// Text of an instant in UTC, with milliseconds only when it has a fraction of a second.
    public static func string(from date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        let seconds = date.timeIntervalSince1970
        formatter.formatOptions = abs(seconds - seconds.rounded(.down)) >= 0.0005 ? [.withInternetDateTime, .withFractionalSeconds] : [.withInternetDateTime]
        return formatter.string(from: date)
    }

    /// The instant of an RFC 3339 text, with or without a fraction of a second; nil when it is not one.
    public static func date(from text: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: text) {
            return date
        }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: text)
    }
}

/// A value that travels as text in a path, query or header parameter.
public protocol ParameterValue: Sendable {
    var parameterText: String { get }
}

extension ParameterValue where Self: RawRepresentable, Self.RawValue: ParameterValue {
    public var parameterText: String { rawValue.parameterText }
}

extension String: ParameterValue {
    public var parameterText: String { self }
}

extension Int: ParameterValue {
    public var parameterText: String { String(self) }
}

extension Int32: ParameterValue {
    public var parameterText: String { String(self) }
}

extension Int64: ParameterValue {
    public var parameterText: String { String(self) }
}

extension Double: ParameterValue {
    public var parameterText: String { rounded() == self && abs(self) < 1e15 ? String(Int64(self)) : String(self) }
}

extension Float: ParameterValue {
    public var parameterText: String { Double(self).parameterText }
}

extension Bool: ParameterValue {
    public var parameterText: String { self ? "true" : "false" }
}

extension Date: ParameterValue {
    public var parameterText: String { DateTimeFormat.string(from: self) }
}

// MARK: - HTTP

/// A request ready to be sent.
public struct HTTPRequest: Sendable {
    public var method: String
    public var url: URL
    public var headers: [String: String]
    public var body: Data?

    public init(method: String, url: URL, headers: [String: String] = [:], body: Data? = nil) {
        self.method = method
        self.url = url
        self.headers = headers
        self.body = body
    }
}

/// A response: its status, its header lines (a name may repeat, as Set-Cookie does) and its body.
public struct HTTPResponse: Sendable {
    public var status: Int
    public var headers: [(name: String, value: String)]
    public var body: Data

    public init(status: Int, headers: [(name: String, value: String)] = [], body: Data = Data()) {
        self.status = status
        self.headers = headers
        self.body = body
    }

    /// Every value of a header, comparing names case-insensitively.
    public func values(of name: String) -> [String] {
        headers.filter { $0.name.caseInsensitiveCompare(name) == .orderedSame }.map(\.value)
    }

    /// The first value of a header.
    public func value(of name: String) -> String? {
        values(of: name).first
    }
}

/// Sends HTTP requests. URLSessionTransport is the default; tests and applications may bring their own.
public protocol HTTPTransport: Sendable {
    func send(_ request: HTTPRequest) async throws -> HTTPResponse
}

/// Transport over URLSession. It does not follow redirections: a 3xx the contract declares is a result.
public struct URLSessionTransport: HTTPTransport {
    private let session: URLSession

    public init(configuration: URLSessionConfiguration = .default) {
        session = URLSession(configuration: configuration, delegate: RedirectBlocker(), delegateQueue: nil)
    }

    public func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        var urlRequest = URLRequest(url: request.url)
        urlRequest.httpMethod = request.method
        for (name, value) in request.headers {
            urlRequest.setValue(value, forHTTPHeaderField: name)
        }
        urlRequest.httpBody = request.body
        return try await withCheckedThrowingContinuation { continuation in
            let task = session.dataTask(with: urlRequest) { data, response, error in
                if let error {
                    continuation.resume(throwing: error)
                    return
                }
                guard let http = response as? HTTPURLResponse else {
                    continuation.resume(throwing: URLError(.badServerResponse))
                    return
                }
                let headers = http.allHeaderFields.map { (name: String(describing: $0.key), value: String(describing: $0.value)) }
                continuation.resume(returning: HTTPResponse(status: http.statusCode, headers: headers, body: data ?? Data()))
            }
            task.resume()
        }
    }
}

private final class RedirectBlocker: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

/// Thrown when the API answers with a status the operation does not declare as a success.
public struct ApiError: Error, Sendable, CustomStringConvertible {
    public let status: Int
    public let response: HTTPResponse

    public init(status: Int, response: HTTPResponse) {
        self.status = status
        self.response = response
    }

    public var body: Data { response.body }

    /// Reads the body as the error model the contract declares for the status (Problem, say).
    public func decodeBody<T: Decodable>(as type: T.Type) throws -> T {
        try ApiClient.makeDecoder().decode(type, from: response.body)
    }

    public var description: String { "HTTP \(status)" }
}

// MARK: - Client

/// Entry point of the client: the base URL, credentials and transport shared by the API structs.
public struct ApiClient: Sendable {
    public let baseURL: URL
    public let credentials: Credentials
    /// Headers sent with every request.
    public let headers: [String: String]
    public let transport: any HTTPTransport

    public init(baseURL: URL, credentials: Credentials = Credentials(), headers: [String: String] = [:], transport: any HTTPTransport = URLSessionTransport()) {
        self.baseURL = baseURL
        self.credentials = credentials
        self.headers = headers
        self.transport = transport
    }

    /// A JSON encoder that writes the models as the contract describes them (RFC 3339 instants).
    public static func makeEncoder() -> JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(DateTimeFormat.string(from: date))
        }
        return encoder
    }

    /// A JSON decoder that reads the models as the contract describes them (RFC 3339 instants).
    public static func makeDecoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            let text = try container.decode(String.self)
            guard let date = DateTimeFormat.date(from: text) else {
                throw DecodingError.dataCorruptedError(in: container, debugDescription: "\(text) is not an RFC 3339 date-time")
            }
            return date
        }
        return decoder
    }

    /// Sends a request built by the API structs. A declared success status or any 2xx is returned;
    /// any other status throws ApiError.
    func send(_ spec: RequestSpec) async throws -> HTTPResponse {
        var headers = self.headers
        if let accept = spec.accept {
            headers["Accept"] = accept
        }
        for (name, value) in spec.headers {
            headers[name] = value
        }
        var query: [(String, String)] = []
        for parameter in spec.query where !parameter.values.isEmpty {
            if parameter.explode {
                query.append(contentsOf: parameter.values.map { (parameter.name, $0) })
            } else {
                query.append((parameter.name, parameter.values.joined(separator: ",")))
            }
        }
        try await authorize(spec.security, headers: &headers, query: &query)

        var body: Data?
        switch spec.body {
        case .none:
            break
        case .json(let data, let contentType), .raw(let data, let contentType):
            body = data
            headers["Content-Type"] = contentType
        case .form(let fields, let contentType):
            body = Data(fields.flatMap { field in field.values.map { "\(Self.formEncode(field.name))=\(Self.formEncode($0))" } }.joined(separator: "&").utf8)
            headers["Content-Type"] = contentType
        case .multipart(let parts):
            let boundary = "apifirst-\(UUID().uuidString)"
            body = Self.multipart(parts, boundary: boundary)
            headers["Content-Type"] = "multipart/form-data; boundary=\(boundary)"
        }

        var path = spec.path
        for (name, value) in spec.pathParams {
            path = path.replacingOccurrences(of: "{\(name)}", with: Self.componentEncode(value))
        }
        var text = baseURL.absoluteString
        while text.hasSuffix("/") {
            text.removeLast()
        }
        text += path
        if !query.isEmpty {
            text += "?" + query.map { "\(Self.componentEncode($0.0))=\(Self.componentEncode($0.1))" }.joined(separator: "&")
        }
        guard let url = URL(string: text) else {
            throw URLError(.badURL)
        }
        let response = try await transport.send(HTTPRequest(method: spec.method, url: url, headers: headers, body: body))
        if spec.successes.contains(response.status) || (200..<300).contains(response.status) {
            return response
        }
        throw ApiError(status: response.status, response: response)
    }

    /// Applies the first security alternative of the operation for which every credential is configured.
    private func authorize(_ security: [[String]], headers: inout [String: String], query: inout [(String, String)]) async throws {
        guard let alternative = security.first(where: { $0.allSatisfy { credentials.credential(for: $0) != nil } }) else {
            return
        }
        for scheme in alternative {
            let value = try await credentials.credential(for: scheme)!.provide()
            Credentials.apply(scheme: scheme, credential: value, headers: &headers, query: &query)
        }
    }

    func decode<T: Decodable>(_ type: T.Type, from response: HTTPResponse) throws -> T {
        try Self.makeDecoder().decode(type, from: response.body)
    }

    func file(_ response: HTTPResponse) -> FileContent {
        var filename: String?
        if let disposition = response.value(of: "Content-Disposition"), let range = disposition.range(of: "filename=") {
            filename = disposition[range.upperBound...].trimmingCharacters(in: CharacterSet(charactersIn: "\" ;"))
        }
        return FileContent(data: response.body, filename: filename, contentType: response.value(of: "Content-Type"))
    }

    func text(_ response: HTTPResponse) -> String {
        String(decoding: response.body, as: UTF8.self)
    }

    /// A header of a typed result that the contract declares as required.
    func required<T>(_ value: T?, header name: String) throws -> T {
        guard let value else {
            throw DecodingError.valueNotFound(T.self, DecodingError.Context(codingPath: [], debugDescription: "The response has no \(name) header."))
        }
        return value
    }

    /// The values of a header declared as a list: one line per value for Set-Cookie, comma-separated otherwise.
    func list(_ response: HTTPResponse, _ name: String) -> [String]? {
        let lines = response.values(of: name)
        if lines.isEmpty {
            return nil
        }
        if name.caseInsensitiveCompare("Set-Cookie") == .orderedSame {
            return lines
        }
        return lines.flatMap { $0.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) } }
    }

    private static let component = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")
    private static let formComponent = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789*-._ ")

    /// Percent-encoding of a path or query component, as encodeURIComponent does.
    static func componentEncode(_ text: String) -> String {
        text.addingPercentEncoding(withAllowedCharacters: component) ?? text
    }

    /// application/x-www-form-urlencoded encoding: spaces become +.
    static func formEncode(_ text: String) -> String {
        (text.addingPercentEncoding(withAllowedCharacters: formComponent) ?? text).replacingOccurrences(of: " ", with: "+")
    }

    static func multipart(_ parts: [MultipartPart], boundary: String) -> Data {
        var data = Data()
        for part in parts {
            data.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(part.name)\"".utf8))
            if let file = part.file {
                data.append(Data("; filename=\"\(file.filename ?? part.name)\"\r\nContent-Type: \(file.contentType ?? "application/octet-stream")\r\n\r\n".utf8))
                data.append(file.data)
            } else {
                data.append(Data("\r\n\r\n\(part.text ?? "")".utf8))
            }
            data.append(Data("\r\n".utf8))
        }
        data.append(Data("--\(boundary)--\r\n".utf8))
        return data
    }
}

/// One HTTP call, as the generated API structs describe it.
struct RequestSpec: Sendable {
    struct QueryParameter: Sendable {
        let name: String
        let values: [String]
        let explode: Bool
    }

    let method: String
    let path: String
    /// Security alternatives of the operation: each lists the schemes applied together.
    let security: [[String]]
    /// Success statuses the operation declares (a 304 or a redirection included).
    let successes: [Int]
    var pathParams: [String: String] = [:]
    var query: [QueryParameter] = []
    var headers: [String: String] = [:]
    var body: RequestBody?
    var accept: String?

    init(method: String, path: String, security: [[String]], successes: [Int]) {
        self.method = method
        self.path = path
        self.security = security
        self.successes = successes
    }

    mutating func query(_ name: String, _ values: [String], explode: Bool) {
        query.append(QueryParameter(name: name, values: values, explode: explode))
    }
}

enum RequestBody: Sendable {
    case json(Data, contentType: String)
    case form([(name: String, values: [String])], contentType: String)
    case multipart([MultipartPart])
    case raw(Data, contentType: String)
}

struct MultipartPart: Sendable {
    let name: String
    var text: String?
    var file: FileContent?
}
`;

function authorization(scheme: SecurityScheme): string {
  switch (scheme.type) {
    case 'http':
      if (scheme.scheme === 'basic') return 'headers["Authorization"] = "Basic \\(Data(credential.utf8).base64EncodedString())"';
      return `headers["Authorization"] = "${scheme.scheme.charAt(0).toUpperCase()}${scheme.scheme.slice(1)} \\(credential)"`;
    case 'apiKey':
      if (scheme.in === 'query') return `query.append((${swiftString(scheme.parameterName)}, credential))`;
      if (scheme.in === 'cookie') return `headers["Cookie"] = "${scheme.parameterName}=\\(credential)"`;
      return `headers[${swiftString(scheme.parameterName)}] = credential`;
    default:
      return 'headers["Authorization"] = "Bearer \\(credential)"';
  }
}

/** Credentials of the security schemes of the contract and how each one is applied. */
function credentialsSource(model: ApiModel): string {
  const schemes = Object.values(model.securitySchemes);
  const member = (scheme: SecurityScheme) => swiftIdentifier(scheme.name);
  return `/// A credential, or a function returning it (called on every request, so tokens can be refreshed).
public struct Credential: Sendable {
    let provide: @Sendable () async throws -> String

    public static func value(_ value: String) -> Credential {
        Credential(provide: { value })
    }

    public static func provider(_ provide: @escaping @Sendable () async throws -> String) -> Credential {
        Credential(provide: provide)
    }
}

/// Credentials by security scheme of the contract.
public struct Credentials: Sendable {
${schemes.flatMap((scheme) => [...docs([scheme.description ?? `Security scheme "${scheme.name}".`], '    '), `    public var ${member(scheme)}: Credential?`]).join('\n')}

    public init(${schemes.map((scheme) => `${member(scheme)}: Credential? = nil`).join(', ')}) {
${schemes.map((scheme) => `        self.${member(scheme).replace(/`/g, '')} = ${member(scheme)}`).join('\n')}
    }

    func credential(for scheme: String) -> Credential? {
        switch scheme {
${schemes.map((scheme) => `        case ${swiftString(scheme.name)}:\n            return ${member(scheme)}`).join('\n')}
        default:
            return nil
        }
    }

    static func apply(scheme: String, credential: String, headers: inout [String: String], query: inout [(String, String)]) {
        switch scheme {
${schemes.map((scheme) => `        case ${swiftString(scheme.name)}:\n            ${authorization(scheme)}`).join('\n')}
        default:
            break
        }
    }
}`;
}

/** Source of Client.swift. */
export function runtimeSource(model: ApiModel): string {
  return `${GENERATED_NOTICE}\n\n${RUNTIME}\n${credentialsSource(model)}\n`;
}
