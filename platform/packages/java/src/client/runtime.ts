import { camelCase, type ApiModel, type SecurityScheme } from '@api-first/core/sdk';
import { GENERATED_NOTICE, javaString } from '../common/java.js';

/**
 * Hand-written runtime of the generated client, emitted verbatim into each library so it has no
 * dependency on a shared runtime artifact. Everything here compiles with Java 8.
 */

const file = (pkg: string, name: string, body: string) => ({
  path: `src/main/java/${pkg.replace(/\./g, '/')}/${name}.java`,
  content: `${GENERATED_NOTICE}\npackage ${pkg};\n\n${body.trim()}\n`,
});

function authorization(scheme: SecurityScheme): string[] {
  switch (scheme.type) {
    case 'http':
      if (scheme.scheme === 'basic') {
        return ['headers.put("Authorization", "Basic " + java.util.Base64.getEncoder().encodeToString(credential.getBytes(StandardCharsets.UTF_8)));'];
      }
      return [`headers.put("Authorization", ${javaString(`${scheme.scheme.charAt(0).toUpperCase()}${scheme.scheme.slice(1)} `)} + credential);`];
    case 'apiKey':
      if (scheme.in === 'query') return [`query.add(new String[] {${javaString(scheme.parameterName)}, credential});`];
      if (scheme.in === 'cookie') return [`headers.put("Cookie", ${javaString(`${scheme.parameterName}=`)} + credential);`];
      return [`headers.put(${javaString(scheme.parameterName)}, credential);`];
    default:
      return ['headers.put("Authorization", "Bearer " + credential);'];
  }
}

function credentialDoc(scheme: SecurityScheme): string {
  switch (scheme.type) {
    case 'http':
      return scheme.scheme === 'basic' ? 'Supplies "user:password" for HTTP Basic authentication' : `Supplies the token sent as "Authorization: ${scheme.scheme}"`;
    case 'apiKey':
      return `Supplies the API key sent in the ${scheme.in} parameter "${scheme.parameterName}"`;
    default:
      return 'Supplies the access token sent as a bearer token';
  }
}

export function runtimeFiles(pkg: string, model: ApiModel, userAgent: string, transport: 'jdk' | 'apache'): Array<{ path: string; content: string }> {
  const schemes = Object.values(model.securitySchemes);
  const builderMethods = schemes
    .map(
      (scheme) => `
        /** ${credentialDoc(scheme)} (security scheme "${scheme.name}"). */
        public Builder ${camelCase(scheme.name)}(Supplier<String> credential) {
            credentials.put(${javaString(scheme.name)}, credential);
            return this;
        }`,
    )
    .join('\n');
  const authorizeCases = schemes
    .map((scheme) => `            case ${javaString(scheme.name)}:\n${authorization(scheme).map((line) => `                ${line}`).join('\n')}\n                break;`)
    .join('\n');

  return [
    file(
      pkg,
      'ApiException',
      `
import java.util.Collections;
import java.util.List;
import java.util.Map;

/** Thrown when the server answers with a status other than 2xx. */
public class ApiException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    private final int status;
    private final transient Map<String, List<String>> headers;
    private final String body;
    private final transient Object error;

    public ApiException(int status, Map<String, List<String>> headers, String body, Object error) {
        super("HTTP " + status + (body == null || body.isEmpty() ? "" : ": " + (body.length() > 500 ? body.substring(0, 500) + "..." : body)));
        this.status = status;
        this.headers = headers == null ? Collections.<String, List<String>>emptyMap() : headers;
        this.body = body;
        this.error = error;
    }

    public int getStatus() {
        return status;
    }

    public Map<String, List<String>> getHeaders() {
        return headers;
    }

    /** Raw response body. */
    public String getBody() {
        return body;
    }

    /** Error model declared by the contract for this status, when the body could be read as such. */
    public Object getError() {
        return error;
    }

    /** The error model if it is of the given type, otherwise null. */
    public <T> T getError(Class<T> type) {
        return type.isInstance(error) ? type.cast(error) : null;
    }
}`,
    ),
    file(
      pkg,
      'FileContent',
      `
import java.util.Arrays;
import java.util.Objects;

/** Binary content sent to or received from the API, with its optional file name and media type. */
public final class FileContent {

    private final String filename;
    private final String contentType;
    private final byte[] content;

    public FileContent(String filename, String contentType, byte[] content) {
        this.filename = filename;
        this.contentType = contentType;
        this.content = Objects.requireNonNull(content, "content");
    }

    public String getFilename() {
        return filename;
    }

    public String getContentType() {
        return contentType;
    }

    public byte[] getContent() {
        return content;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof FileContent)) {
            return false;
        }
        FileContent that = (FileContent) other;
        return Objects.equals(filename, that.filename) && Objects.equals(contentType, that.contentType) && Arrays.equals(content, that.content);
    }

    @Override
    public int hashCode() {
        return 31 * Objects.hash(filename, contentType) + Arrays.hashCode(content);
    }

    @Override
    public String toString() {
        return "FileContent{filename=" + filename + ", contentType=" + contentType + ", size=" + content.length + "}";
    }
}`,
    ),
    file(
      pkg,
      'Transport',
      `
import java.io.IOException;
import java.net.URI;
import java.util.List;
import java.util.Map;

/** HTTP exchange used by {@link ApiClient}. Provide your own to plug another HTTP stack or to test. */
public interface Transport {

    Response send(String method, URI uri, Map<String, String> headers, byte[] body) throws IOException;

    /** Raw HTTP response. */
    final class Response {

        private final int status;
        private final Map<String, List<String>> headers;
        private final byte[] body;

        public Response(int status, Map<String, List<String>> headers, byte[] body) {
            this.status = status;
            this.headers = headers;
            this.body = body == null ? new byte[0] : body;
        }

        public int getStatus() {
            return status;
        }

        public Map<String, List<String>> getHeaders() {
            return headers;
        }

        public byte[] getBody() {
            return body;
        }

        /** First value of a header, ignoring case; null when absent. */
        public String header(String name) {
            for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
                if (entry.getKey() != null && entry.getKey().equalsIgnoreCase(name) && !entry.getValue().isEmpty()) {
                    return entry.getValue().get(0);
                }
            }
            return null;
        }
    }
}`,
    ),
    file(pkg, 'DefaultTransport', transport === 'jdk' ? JDK_TRANSPORT : APACHE_TRANSPORT),
    file(pkg, 'ApiRequest', API_REQUEST),
    file(
      pkg,
      'ApiClient',
      `
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.function.Supplier;

/**
 * Entry point of the client: holds the base URL, credentials and HTTP transport shared by the API classes.
 * Instances are immutable and thread-safe.
 */
public final class ApiClient {

    private final String baseUrl;
    private final Transport transport;
    private final Map<String, String> defaultHeaders;
    private final Map<String, Supplier<String>> credentials;
    private final ObjectMapper mapper;

    private ApiClient(Builder builder) {
        this.baseUrl = Objects.requireNonNull(builder.baseUrl, "baseUrl").replaceAll("/+$", "");
        this.transport = builder.transport != null ? builder.transport : new DefaultTransport(builder.connectTimeout, builder.readTimeout);
        this.defaultHeaders = new LinkedHashMap<>(builder.defaultHeaders);
        this.credentials = new LinkedHashMap<>(builder.credentials);
        this.mapper = defaultObjectMapper();
    }

    public static Builder builder() {
        return new Builder();
    }

    /** A new JSON mapper configured as the client uses it: ISO dates and tolerant to unknown properties. */
    public static ObjectMapper defaultObjectMapper() {
        return new ObjectMapper()
                .registerModule(new JavaTimeModule())
                .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)
                .disable(DeserializationFeature.ADJUST_DATES_TO_CONTEXT_TIME_ZONE)
                // Tolerant reader: properties added by newer versions of the API are ignored.
                .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);
    }

    /** JSON mapper configured as the client uses it; handy to read or write the models elsewhere. */
    public ObjectMapper getObjectMapper() {
        return mapper;
    }

    /** Calls an operation that returns JSON. */
    public <T> T execute(ApiRequest request, TypeReference<T> type) {
        Transport.Response response = send(request);
        try {
            return mapper.readValue(response.getBody(), type);
        } catch (IOException e) {
            throw new UncheckedIOException("Cannot read the response of " + request.describe(), e);
        }
    }

    /** Calls an operation that returns no content. */
    public void execute(ApiRequest request) {
        send(request);
    }

    /** Calls an operation that returns text. */
    public String executeText(ApiRequest request) {
        return new String(send(request).getBody(), StandardCharsets.UTF_8);
    }

    /** Calls an operation that returns binary content. */
    public FileContent download(ApiRequest request) {
        Transport.Response response = send(request);
        return new FileContent(filenameOf(response.header("Content-Disposition")), response.header("Content-Type"), response.getBody());
    }

    /** Builds the typed result of an operation from the status, the body read and the headers. */
    public interface ResultFactory<T> {
        T create(int status, Object body, Map<String, List<String>> headers);
    }

    /**
     * Calls an operation with a typed result: every declared success response (redirections and 304
     * included, which are never followed) becomes a result with its status, body and headers.
     */
    public <T> T executeForResult(ApiRequest request, ResultFactory<T> factory) {
        Transport.Response response = send(request);
        Object bodyType = request.outcomes.get(response.getStatus());
        Object body = null;
        try {
            if (bodyType instanceof TypeReference) {
                body = response.getBody().length == 0 ? null : mapper.readValue(response.getBody(), (TypeReference<?>) bodyType);
            } else if (bodyType == String.class) {
                body = new String(response.getBody(), StandardCharsets.UTF_8);
            } else if (bodyType == FileContent.class) {
                body = new FileContent(filenameOf(response.header("Content-Disposition")), response.header("Content-Type"), response.getBody());
            }
        } catch (IOException e) {
            throw new UncheckedIOException("Cannot read the response of " + request.describe(), e);
        }
        return factory.create(response.getStatus(), body, response.getHeaders());
    }

    private Transport.Response send(ApiRequest request) {
        Map<String, String> headers = new LinkedHashMap<>(defaultHeaders);
        headers.putAll(request.headers);
        List<String[]> query = new ArrayList<>(request.query);

        // The first security alternative of the operation with all its credentials configured is used.
        for (List<String> alternative : request.security) {
            if (credentials.keySet().containsAll(alternative)) {
                for (String scheme : alternative) {
                    authorize(scheme, credentials.get(scheme).get(), headers, query);
                }
                break;
            }
        }

        byte[] body = null;
        try {
            if (request.form) {
                headers.put("Content-Type", request.contentType);
                body = urlEncoded(request.fields);
            } else if (!request.parts.isEmpty()) {
                String boundary = "apifirst-" + UUID.randomUUID();
                headers.put("Content-Type", "multipart/form-data; boundary=" + boundary);
                body = multipart(boundary, request.parts);
            } else if (request.body instanceof byte[]) {
                headers.put("Content-Type", request.contentType);
                body = (byte[]) request.body;
            } else if (request.body != null) {
                headers.put("Content-Type", request.contentType);
                body = mapper.writeValueAsBytes(request.body);
            }
            Transport.Response response = transport.send(request.method, URI.create(baseUrl + request.path() + queryString(query)), headers, body);
            if ((response.getStatus() >= 200 && response.getStatus() < 300) || request.outcomes.containsKey(response.getStatus())) {
                return response;
            }
            throw failure(request, response);
        } catch (IOException e) {
            throw new UncheckedIOException("Cannot call " + request.describe(), e);
        }
    }

    private ApiException failure(ApiRequest request, Transport.Response response) {
        String text = new String(response.getBody(), StandardCharsets.UTF_8);
        Class<?> type = request.errors.get(String.valueOf(response.getStatus()));
        if (type == null) {
            type = request.errors.get("default");
        }
        Object error = null;
        String contentType = response.header("Content-Type");
        if (type != null && !text.isEmpty() && contentType != null && contentType.toLowerCase(java.util.Locale.ROOT).contains("json")) {
            try {
                error = mapper.readValue(text, type);
            } catch (IOException e) {
                error = null; // the body does not follow the contract; the raw text is still available
            }
        }
        return new ApiException(response.getStatus(), response.getHeaders(), text, error);
    }

    private static void authorize(String scheme, String credential, Map<String, String> headers, List<String[]> query) {
        switch (scheme) {
${authorizeCases}
            default:
                break;
        }
    }

    private static String queryString(List<String[]> query) {
        StringBuilder text = new StringBuilder();
        for (String[] pair : query) {
            text.append(text.length() == 0 ? '?' : '&').append(ApiRequest.encode(pair[0])).append('=').append(ApiRequest.encode(pair[1]));
        }
        return text.toString();
    }

    private static byte[] urlEncoded(List<String[]> fields) {
        StringBuilder text = new StringBuilder();
        for (String[] field : fields) {
            text.append(text.length() == 0 ? "" : "&").append(ApiRequest.encode(field[0])).append('=').append(ApiRequest.encode(field[1]));
        }
        return text.toString().getBytes(StandardCharsets.UTF_8);
    }

    private static byte[] multipart(String boundary, List<ApiRequest.Part> parts) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (ApiRequest.Part part : parts) {
            StringBuilder head = new StringBuilder("--").append(boundary).append("\\r\\n");
            head.append("Content-Disposition: form-data; name=\\"").append(part.name).append('"');
            if (part.filename != null) {
                head.append("; filename=\\"").append(part.filename.replace("\\"", "%22")).append('"');
            }
            head.append("\\r\\nContent-Type: ").append(part.contentType).append("\\r\\n\\r\\n");
            out.write(head.toString().getBytes(StandardCharsets.UTF_8));
            out.write(part.content);
            out.write("\\r\\n".getBytes(StandardCharsets.UTF_8));
        }
        out.write(("--" + boundary + "--\\r\\n").getBytes(StandardCharsets.UTF_8));
        return out.toByteArray();
    }

    private static String filenameOf(String contentDisposition) {
        if (contentDisposition == null) {
            return null;
        }
        for (String part : contentDisposition.split(";")) {
            String trimmed = part.trim();
            if (trimmed.toLowerCase(java.util.Locale.ROOT).startsWith("filename=")) {
                return trimmed.substring("filename=".length()).replace("\\"", "");
            }
        }
        return null;
    }

    /** Builds an {@link ApiClient}. */
    public static final class Builder {

        private String baseUrl;
        private Duration connectTimeout = Duration.ofSeconds(10);
        private Duration readTimeout = Duration.ofSeconds(30);
        private Transport transport;
        private final Map<String, String> defaultHeaders = new LinkedHashMap<>();
        private final Map<String, Supplier<String>> credentials = new LinkedHashMap<>();

        private Builder() {
            defaultHeaders.put("User-Agent", ${javaString(userAgent)});
        }

        /** Base URL of the API, e.g. https://api.example.com/orders/v1. */
        public Builder baseUrl(String baseUrl) {
            this.baseUrl = baseUrl;
            return this;
        }

        public Builder connectTimeout(Duration connectTimeout) {
            this.connectTimeout = connectTimeout;
            return this;
        }

        public Builder readTimeout(Duration readTimeout) {
            this.readTimeout = readTimeout;
            return this;
        }

        /** Header sent with every request. */
        public Builder defaultHeader(String name, String value) {
            defaultHeaders.put(name, value);
            return this;
        }

        /** Replaces the built-in HTTP transport; timeouts then are the responsibility of the transport. */
        public Builder transport(Transport transport) {
            this.transport = transport;
            return this;
        }
${builderMethods}

        public ApiClient build() {
            return new ApiClient(this);
        }
    }
}`,
    ),
  ];
}

const JDK_TRANSPORT = `
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Map;

/** Transport based on java.net.http.HttpClient (Java 11+): no HTTP dependency is needed. */
final class DefaultTransport implements Transport {

    private final HttpClient client;
    private final Duration readTimeout;

    DefaultTransport(Duration connectTimeout, Duration readTimeout) {
        this.client = HttpClient.newBuilder().connectTimeout(connectTimeout).build();
        this.readTimeout = readTimeout;
    }

    @Override
    public Response send(String method, URI uri, Map<String, String> headers, byte[] body) throws IOException {
        HttpRequest.Builder request = HttpRequest.newBuilder(uri)
                .timeout(readTimeout)
                .method(method, body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofByteArray(body));
        for (Map.Entry<String, String> header : headers.entrySet()) {
            request.header(header.getKey(), header.getValue());
        }
        try {
            HttpResponse<byte[]> response = client.send(request.build(), HttpResponse.BodyHandlers.ofByteArray());
            return new Response(response.statusCode(), response.headers().map(), response.body());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("Interrupted while calling " + uri, e);
        }
    }
}`;

const APACHE_TRANSPORT = `
import java.io.IOException;
import java.net.URI;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.apache.hc.client5.http.classic.methods.HttpUriRequestBase;
import org.apache.hc.client5.http.config.ConnectionConfig;
import org.apache.hc.client5.http.config.RequestConfig;
import org.apache.hc.client5.http.impl.classic.CloseableHttpClient;
import org.apache.hc.client5.http.impl.classic.HttpClients;
import org.apache.hc.client5.http.impl.io.PoolingHttpClientConnectionManagerBuilder;
import org.apache.hc.core5.http.Header;
import org.apache.hc.core5.http.HttpEntity;
import org.apache.hc.core5.http.io.entity.ByteArrayEntity;
import org.apache.hc.core5.http.io.entity.EntityUtils;
import org.apache.hc.core5.util.Timeout;

/**
 * Transport based on Apache HttpClient 5. Used on Java 8 to 10, where java.net.http does not exist
 * and HttpURLConnection cannot send PATCH requests.
 */
final class DefaultTransport implements Transport {

    private final CloseableHttpClient client;

    DefaultTransport(Duration connectTimeout, Duration readTimeout) {
        ConnectionConfig connection = ConnectionConfig.custom().setConnectTimeout(Timeout.ofMilliseconds(connectTimeout.toMillis())).build();
        RequestConfig request = RequestConfig.custom().setResponseTimeout(Timeout.ofMilliseconds(readTimeout.toMillis())).build();
        this.client = HttpClients.custom()
                .setConnectionManager(PoolingHttpClientConnectionManagerBuilder.create().setDefaultConnectionConfig(connection).build())
                .setDefaultRequestConfig(request)
                .disableRedirectHandling()
                .build();
    }

    @Override
    public Response send(String method, URI uri, Map<String, String> headers, byte[] body) throws IOException {
        HttpUriRequestBase request = new HttpUriRequestBase(method, uri);
        for (Map.Entry<String, String> header : headers.entrySet()) {
            request.setHeader(header.getKey(), header.getValue());
        }
        if (body != null) {
            request.setEntity(new ByteArrayEntity(body, null));
        }
        return client.execute(request, response -> {
            Map<String, List<String>> responseHeaders = new LinkedHashMap<>();
            for (Header header : response.getHeaders()) {
                responseHeaders.computeIfAbsent(header.getName(), name -> new ArrayList<>()).add(header.getValue());
            }
            HttpEntity entity = response.getEntity();
            return new Response(response.getCode(), responseHeaders, entity == null ? new byte[0] : EntityUtils.toByteArray(entity));
        });
    }
}`;

const API_REQUEST = `
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Description of one call, built by the generated API classes and executed by {@link ApiClient}. */
public final class ApiRequest {

    final String method;
    final Map<String, String> headers = new LinkedHashMap<>();
    final List<String[]> query = new ArrayList<>();
    final List<List<String>> security = new ArrayList<>();
    final Map<String, Class<?>> errors = new LinkedHashMap<>();
    final List<Part> parts = new ArrayList<>();
    final List<String[]> fields = new ArrayList<>();
    final Map<Integer, Object> outcomes = new LinkedHashMap<>();
    boolean form;
    Object body;
    String contentType;

    private final String template;
    private final Map<String, String> pathParameters = new LinkedHashMap<>();

    public ApiRequest(String method, String path) {
        this.method = method;
        this.template = path;
    }

    public ApiRequest pathParameter(String name, Object value) {
        pathParameters.put(name, format(value));
        return this;
    }

    /** Adds a query parameter; null is skipped and collections are sent repeated (explode) or comma separated. */
    public ApiRequest queryParameter(String name, Object value, boolean explode) {
        if (value instanceof Collection) {
            List<String> values = new ArrayList<>();
            for (Object item : (Collection<?>) value) {
                values.add(format(item));
            }
            if (explode) {
                for (String item : values) {
                    query.add(new String[] {name, item});
                }
            } else if (!values.isEmpty()) {
                query.add(new String[] {name, String.join(",", values)});
            }
        } else if (value != null) {
            query.add(new String[] {name, format(value)});
        }
        return this;
    }

    /** Adds a header; null is skipped and collections are sent comma separated. */
    public ApiRequest header(String name, Object value) {
        if (value instanceof Collection) {
            List<String> values = new ArrayList<>();
            for (Object item : (Collection<?>) value) {
                values.add(format(item));
            }
            headers.put(name, String.join(",", values));
        } else if (value != null) {
            headers.put(name, format(value));
        }
        return this;
    }

    /** Declares one security alternative of the operation: the schemes that must be applied together. */
    public ApiRequest security(String... schemes) {
        security.add(Arrays.asList(schemes));
        return this;
    }

    /** Declares the model of the error body for a status ("404", "default"...). */
    public ApiRequest error(String status, Class<?> type) {
        errors.put(status, type);
        return this;
    }

    public ApiRequest jsonBody(Object value, String contentType) {
        this.body = value;
        this.contentType = contentType;
        return this;
    }

    public ApiRequest textBody(String value, String contentType) {
        this.body = value == null ? null : value.getBytes(StandardCharsets.UTF_8);
        this.contentType = contentType;
        return this;
    }

    public ApiRequest binaryBody(FileContent value, String contentType) {
        this.body = value == null ? null : value.getContent();
        this.contentType = value != null && value.getContentType() != null ? value.getContentType() : contentType;
        return this;
    }

    /**
     * Declares a success response of an operation with a typed result. bodyType is a TypeReference
     * for JSON, String.class for text, FileContent.class for a file, or null without body.
     */
    public ApiRequest outcome(int status, Object bodyType) {
        outcomes.put(status, bodyType);
        return this;
    }

    /** Sends the body as application/x-www-form-urlencoded fields, added with field(). */
    public ApiRequest formBody(String contentType) {
        this.form = true;
        this.contentType = contentType;
        return this;
    }

    /** Adds a field to a form body; null is skipped and collections repeat the field per item. */
    public ApiRequest field(String name, Object value) {
        if (value instanceof Collection) {
            for (Object item : (Collection<?>) value) {
                field(name, item);
            }
        } else if (value != null) {
            fields.add(new String[] {name, format(value)});
        }
        return this;
    }

    /** Adds a text part to a multipart body; null is skipped. */
    public ApiRequest part(String name, Object value) {
        if (value instanceof Collection) {
            for (Object item : (Collection<?>) value) {
                part(name, item);
            }
        } else if (value instanceof FileContent) {
            FileContent file = (FileContent) value;
            parts.add(new Part(name, file.getFilename() == null ? name : file.getFilename(), file.getContentType() == null ? "application/octet-stream" : file.getContentType(), file.getContent()));
        } else if (value != null) {
            parts.add(new Part(name, null, "text/plain; charset=UTF-8", format(value).getBytes(StandardCharsets.UTF_8)));
        }
        return this;
    }

    String path() {
        String path = template;
        for (Map.Entry<String, String> parameter : pathParameters.entrySet()) {
            path = path.replace("{" + parameter.getKey() + "}", encode(parameter.getValue()));
        }
        return path;
    }

    String describe() {
        return method + " " + template;
    }

    /** Text form of a parameter value: enums use their wire value and instants RFC 3339. */
    static String format(Object value) {
        if (value instanceof OffsetDateTime) {
            return DateTimeFormatter.ISO_OFFSET_DATE_TIME.format((OffsetDateTime) value);
        }
        return String.valueOf(value);
    }

    /** Percent-encodes everything except RFC 3986 unreserved characters. */
    static String encode(String value) {
        StringBuilder encoded = new StringBuilder();
        for (byte raw : value.getBytes(StandardCharsets.UTF_8)) {
            int character = raw & 0xff;
            boolean unreserved = (character >= 'a' && character <= 'z') || (character >= 'A' && character <= 'Z') || (character >= '0' && character <= '9')
                    || character == '-' || character == '.' || character == '_' || character == '~';
            if (unreserved) {
                encoded.append((char) character);
            } else {
                encoded.append('%').append(Character.toUpperCase(Character.forDigit(character >> 4, 16))).append(Character.toUpperCase(Character.forDigit(character & 0xf, 16)));
            }
        }
        return encoded.toString();
    }

    static final class Part {

        final String name;
        final String filename;
        final String contentType;
        final byte[] content;

        Part(String name, String filename, String contentType, byte[] content) {
            this.name = name;
            this.filename = filename;
            this.contentType = contentType;
            this.content = content;
        }
    }
}`;
