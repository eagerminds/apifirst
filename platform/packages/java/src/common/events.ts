import {
  compactJson,
  eventConstant,
  eventSample,
  eventSchemas,
  objectSchema,
  payloadSchema,
  type ApiEvent,
  type ApiModel,
  type GenerateContext,
  type NamedSchema,
  type TypeUse,
} from '@api-first/core/sdk';
import { JavaFile, javaClass, javaString, javadoc, sameJsonAssertion } from './java.js';

/**
 * Events of the contract (webhooks) in the Java libraries, in the package `<base>.events`: the
 * catalog (Events), a handler interface whose methods do nothing by default, a dispatcher that
 * validates what it receives and, in server libraries, a publisher. Payloads are validated as JSON
 * against the contract with a small runtime (EventValidator) that interprets the schemas as data,
 * so it works the same with and without Bean Validation and with Jackson 2 or 3.
 */
export interface EventLayout {
  /** Package of the events, e.g. tech.eagerminds.orders.client.events. */
  pkg: string;
  /** Package of the models. */
  model: string;
  /** Qualified name of the Jackson ObjectMapper the library works with (Jackson 2 or 3). */
  mapper: string;
  /** Expression creating a mapper configured like the library's, for a convenience constructor of the dispatcher. */
  defaultMapper?: { use: string; expression: string };
  server: boolean;
}

const file = (pkg: string, name: string, body: string) => {
  const java = new JavaFile(pkg, name);
  return { path: java.path, content: java.render(body.trim()) };
};

// ---------------------------------------------------------------- runtime (same for every contract)

const VIOLATION = `
import java.util.Objects;

/** One broken rule of the contract: where (property path, or "body") and what. */
public final class Violation {

    private final String field;
    private final String message;

    public Violation(String field, String message) {
        this.field = Objects.requireNonNull(field, "field");
        this.message = Objects.requireNonNull(message, "message");
    }

    public String getField() {
        return field;
    }

    public String getMessage() {
        return message;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof Violation)) {
            return false;
        }
        Violation that = (Violation) other;
        return field.equals(that.field) && message.equals(that.message);
    }

    @Override
    public int hashCode() {
        return Objects.hash(field, message);
    }

    @Override
    public String toString() {
        return field + " " + message;
    }
}`;

const INVALID_EVENT = `
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.stream.Collectors;

/** Thrown when the payload of an event breaks the contract; it is neither handled nor published. */
public class InvalidEventException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    private final String event;
    private final List<Violation> violations;

    public InvalidEventException(String event, List<Violation> violations) {
        super("Invalid payload of event " + event + ": " + violations.stream().map(Violation::toString).collect(Collectors.joining("; ")));
        this.event = event;
        this.violations = Collections.unmodifiableList(new ArrayList<>(violations));
    }

    /** Name of the event, e.g. order.placed. */
    public String getEvent() {
        return event;
    }

    public List<Violation> getViolations() {
        return violations;
    }
}`;

const UNKNOWN_EVENT = `
/** Thrown by a dispatcher that rejects unknown events when it receives one this library does not know. */
public class UnknownEventException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    private final String event;

    public UnknownEventException(String event) {
        super("Unknown event " + event);
        this.event = event;
    }

    public String getEvent() {
        return event;
    }
}`;

const VALIDATOR = String.raw`
import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Checks a value read from JSON (maps, lists, strings, numbers, booleans and null) against the
 * schemas of the contract, which EventSchemas describes as data. It is the same for every contract.
 */
public final class EventValidator {

    private static final Map<String, Pattern> FORMATS = new LinkedHashMap<>();

    static {
        FORMATS.put("date", Pattern.compile("^\\d{4}-\\d{2}-\\d{2}$"));
        FORMATS.put("date-time", Pattern.compile("^\\d{4}-\\d{2}-\\d{2}[Tt]\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?([Zz]|[+-]\\d{2}:\\d{2})$"));
        FORMATS.put("uuid", Pattern.compile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"));
        FORMATS.put("email", Pattern.compile("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$"));
    }

    private final Map<String, Schema> schemas;

    public EventValidator(Map<String, Schema> schemas) {
        this.schemas = Collections.unmodifiableMap(new LinkedHashMap<>(schemas));
    }

    /** Violations of a value against a named schema of the contract; empty when it is valid. */
    public List<Violation> validate(String schema, Object value) {
        List<Violation> errors = new ArrayList<>();
        checkNamed(schema, value, "", errors);
        return errors;
    }

    private static String child(String path, Object key) {
        if (key instanceof Integer) {
            return path + "[" + key + "]";
        }
        return path.isEmpty() ? String.valueOf(key) : path + "." + key;
    }

    private static void fail(List<Violation> errors, String path, String message) {
        errors.add(new Violation(path.isEmpty() ? "body" : path, message));
    }

    private static BigDecimal decimal(Object value) {
        if (!(value instanceof Number)) {
            return null;
        }
        try {
            return new BigDecimal(value.toString());
        } catch (NumberFormatException notFinite) {
            return null;
        }
    }

    private void check(Spec spec, Object value, String path, List<Violation> errors) {
        if (value == null) {
            if (!spec.nullable) {
                fail(errors, path, "must not be null");
            }
            return;
        }
        switch (spec.kind) {
            case "string":
                checkString(spec, value, path, errors);
                return;
            case "integer":
            case "number":
                checkNumber(spec, value, path, errors);
                return;
            case "boolean":
                if (!(value instanceof Boolean)) {
                    fail(errors, path, "must be a boolean");
                }
                return;
            case "array":
                checkArray(spec, value, path, errors);
                return;
            case "map":
                if (!(value instanceof Map)) {
                    fail(errors, path, "must be an object");
                    return;
                }
                for (Map.Entry<?, ?> entry : ((Map<?, ?>) value).entrySet()) {
                    check(spec.values, entry.getValue(), child(path, String.valueOf(entry.getKey())), errors);
                }
                return;
            case "ref":
                checkNamed(spec.name, value, path, errors);
                return;
            default:
                return;
        }
    }

    private static void checkString(Spec spec, Object value, String path, List<Violation> errors) {
        if (!(value instanceof String)) {
            fail(errors, path, "must be a string");
            return;
        }
        String text = (String) value;
        if (spec.allowed != null && !spec.allowed.contains(text)) {
            fail(errors, path, "must be " + String.join(" or ", spec.allowed));
            return;
        }
        int length = text.codePointCount(0, text.length());
        if (spec.minLength != null && length < spec.minLength) {
            fail(errors, path, "must have at least " + spec.minLength + " character(s)");
        }
        if (spec.maxLength != null && length > spec.maxLength) {
            fail(errors, path, "must have at most " + spec.maxLength + " character(s)");
        }
        if (spec.pattern != null && !spec.pattern.matcher(text).find()) {
            fail(errors, path, "does not match the expected format");
        }
        Pattern format = spec.format == null ? null : FORMATS.get(spec.format);
        if (format != null && (!format.matcher(text).matches() || !parses(spec.format, text))) {
            fail(errors, path, "must be a valid " + spec.format);
        }
    }

    private static boolean parses(String format, String text) {
        try {
            if ("date".equals(format)) {
                LocalDate.parse(text);
            } else if ("date-time".equals(format)) {
                OffsetDateTime.parse(text.toUpperCase(Locale.ROOT));
            }
            return true;
        } catch (RuntimeException invalid) {
            return false;
        }
    }

    private static void checkNumber(Spec spec, Object value, String path, List<Violation> errors) {
        BigDecimal number = decimal(value);
        if (number == null) {
            fail(errors, path, "must be a number");
            return;
        }
        if ("integer".equals(spec.kind) && number.stripTrailingZeros().scale() > 0) {
            fail(errors, path, "must be an integer");
            return;
        }
        if (spec.minimum != null) {
            int comparison = number.compareTo(spec.minimum);
            if (spec.exclusiveMinimum ? comparison <= 0 : comparison < 0) {
                fail(errors, path, "must be " + (spec.exclusiveMinimum ? "greater than " : "at least ") + spec.minimum.toPlainString());
            }
        }
        if (spec.maximum != null) {
            int comparison = number.compareTo(spec.maximum);
            if (spec.exclusiveMaximum ? comparison >= 0 : comparison > 0) {
                fail(errors, path, "must be " + (spec.exclusiveMaximum ? "less than " : "at most ") + spec.maximum.toPlainString());
            }
        }
        if (spec.multipleOf != null && number.remainder(spec.multipleOf).compareTo(BigDecimal.ZERO) != 0) {
            fail(errors, path, "must be a multiple of " + spec.multipleOf.toPlainString());
        }
    }

    private void checkArray(Spec spec, Object value, String path, List<Violation> errors) {
        if (!(value instanceof List)) {
            fail(errors, path, "must be an array");
            return;
        }
        List<?> items = (List<?>) value;
        if (spec.minItems != null && items.size() < spec.minItems) {
            fail(errors, path, "must have at least " + spec.minItems + " item(s)");
        }
        if (spec.maxItems != null && items.size() > spec.maxItems) {
            fail(errors, path, "must have at most " + spec.maxItems + " item(s)");
        }
        if (spec.uniqueItems && new HashSet<>(items).size() != items.size()) {
            fail(errors, path, "must not contain duplicate items");
        }
        for (int index = 0; index < items.size(); index++) {
            check(spec.items, items.get(index), child(path, index), errors);
        }
    }

    private void checkNamed(String name, Object value, String path, List<Violation> errors) {
        Schema schema = schemas.get(name);
        if (schema == null) {
            throw new IllegalArgumentException("Unknown schema " + name);
        }
        if ("enum".equals(schema.kind)) {
            Object comparable = value instanceof Number ? decimal(value) : value;
            for (Object allowed : schema.values) {
                Object candidate = allowed instanceof Number ? decimal(allowed) : allowed;
                if (candidate != null && comparable != null && (candidate instanceof BigDecimal && comparable instanceof BigDecimal ? ((BigDecimal) candidate).compareTo((BigDecimal) comparable) == 0 : candidate.equals(comparable))) {
                    return;
                }
            }
            fail(errors, path, "must be one of " + schema.values);
            return;
        }
        if (!(value instanceof Map)) {
            fail(errors, path, "must be an object");
            return;
        }
        Map<?, ?> object = (Map<?, ?>) value;
        if ("union".equals(schema.kind)) {
            Object tag = object.get(schema.property);
            if (tag == null) {
                fail(errors, child(path, schema.property), "is required");
                return;
            }
            String variant = tag instanceof String ? schema.mapping.get(tag) : null;
            if (variant == null) {
                fail(errors, child(path, schema.property), "must be one of " + String.join(", ", schema.mapping.keySet()));
                return;
            }
            checkNamed(variant, value, path, errors);
            return;
        }
        for (Property property : schema.properties) {
            if (!object.containsKey(property.name)) {
                if (property.required) {
                    fail(errors, child(path, property.name), "is required");
                }
            } else {
                check(property.spec, object.get(property.name), child(path, property.name), errors);
            }
        }
    }

    /** Type of a value in the contract, with its constraints. */
    public static final class Spec {

        final String kind;
        String name;
        Spec items;
        Spec values;
        boolean nullable;
        String format;
        Integer minLength;
        Integer maxLength;
        Pattern pattern;
        List<String> allowed;
        BigDecimal minimum;
        boolean exclusiveMinimum;
        BigDecimal maximum;
        boolean exclusiveMaximum;
        BigDecimal multipleOf;
        Integer minItems;
        Integer maxItems;
        boolean uniqueItems;

        private Spec(String kind) {
            this.kind = kind;
        }

        public static Spec string() {
            return new Spec("string");
        }

        public static Spec integer() {
            return new Spec("integer");
        }

        public static Spec number() {
            return new Spec("number");
        }

        public static Spec bool() {
            return new Spec("boolean");
        }

        public static Spec any() {
            return new Spec("any");
        }

        public static Spec array(Spec items) {
            Spec spec = new Spec("array");
            spec.items = items;
            return spec;
        }

        public static Spec map(Spec values) {
            Spec spec = new Spec("map");
            spec.values = values;
            return spec;
        }

        public static Spec ref(String name) {
            Spec spec = new Spec("ref");
            spec.name = name;
            return spec;
        }

        public Spec nullable() {
            nullable = true;
            return this;
        }

        public Spec format(String value) {
            format = value;
            return this;
        }

        public Spec minLength(int value) {
            minLength = value;
            return this;
        }

        public Spec maxLength(int value) {
            maxLength = value;
            return this;
        }

        public Spec pattern(String regex) {
            pattern = Pattern.compile(regex);
            return this;
        }

        /** The only values allowed, e.g. the discriminator value of a union variant. */
        public Spec allowed(String... values) {
            allowed = Arrays.asList(values);
            return this;
        }

        public Spec minimum(String value, boolean exclusive) {
            minimum = new BigDecimal(value);
            exclusiveMinimum = exclusive;
            return this;
        }

        public Spec maximum(String value, boolean exclusive) {
            maximum = new BigDecimal(value);
            exclusiveMaximum = exclusive;
            return this;
        }

        public Spec multipleOf(String value) {
            multipleOf = new BigDecimal(value);
            return this;
        }

        public Spec minItems(int value) {
            minItems = value;
            return this;
        }

        public Spec maxItems(int value) {
            maxItems = value;
            return this;
        }

        public Spec uniqueItems() {
            uniqueItems = true;
            return this;
        }
    }

    /** A property of an object schema. */
    public static final class Property {

        final String name;
        final Spec spec;
        final boolean required;

        private Property(String name, Spec spec, boolean required) {
            this.name = name;
            this.spec = spec;
            this.required = required;
        }

        public static Property of(String name, Spec spec, boolean required) {
            return new Property(name, spec, required);
        }
    }

    /** A named schema of the contract: an object, an enumeration or a discriminated union. */
    public static final class Schema {

        final String kind;
        List<Property> properties = Collections.emptyList();
        List<Object> values = Collections.emptyList();
        String property;
        Map<String, String> mapping = Collections.emptyMap();

        private Schema(String kind) {
            this.kind = kind;
        }

        public static Schema object(Property... properties) {
            Schema schema = new Schema("object");
            schema.properties = Arrays.asList(properties);
            return schema;
        }

        public static Schema enumeration(Object... values) {
            Schema schema = new Schema("enum");
            schema.values = Arrays.asList(values);
            return schema;
        }

        /** A union discriminated by property; mapping lists discriminator values and variant schemas in pairs. */
        public static Schema union(String property, String... mapping) {
            Schema schema = new Schema("union");
            schema.property = property;
            Map<String, String> variants = new LinkedHashMap<>();
            for (int index = 0; index + 1 < mapping.length; index += 2) {
                variants.put(mapping[index], mapping[index + 1]);
            }
            schema.mapping = variants;
            return schema;
        }
    }
}`;

// ---------------------------------------------------------------- contract-specific sources

function decimal(value: number): string {
  return javaString(String(value));
}

/** Java expression building the Spec of a type use. */
function specExpression(use: TypeUse, spec: string): string {
  const { type, constraints } = use;
  let expression: string;
  switch (type.kind) {
    case 'ref':
      expression = `${spec}.ref(${javaString(type.name)})`;
      break;
    case 'string':
      expression = `${spec}.string()`;
      if (type.format) expression += `.format(${javaString(type.format)})`;
      if (constraints.minLength !== undefined) expression += `.minLength(${constraints.minLength})`;
      if (constraints.maxLength !== undefined) expression += `.maxLength(${constraints.maxLength})`;
      if (constraints.pattern !== undefined) expression += `.pattern(${javaString(constraints.pattern)})`;
      break;
    case 'integer':
    case 'number':
      expression = `${spec}.${type.kind}()`;
      if (constraints.minimum !== undefined) expression += `.minimum(${decimal(constraints.minimum)}, ${constraints.exclusiveMinimum === true})`;
      if (constraints.maximum !== undefined) expression += `.maximum(${decimal(constraints.maximum)}, ${constraints.exclusiveMaximum === true})`;
      if (constraints.multipleOf !== undefined) expression += `.multipleOf(${decimal(constraints.multipleOf)})`;
      break;
    case 'boolean':
      expression = `${spec}.bool()`;
      break;
    case 'array':
      expression = `${spec}.array(${specExpression(type.items, spec)})`;
      if (constraints.minItems !== undefined) expression += `.minItems(${constraints.minItems})`;
      if (constraints.maxItems !== undefined) expression += `.maxItems(${constraints.maxItems})`;
      if (constraints.uniqueItems) expression += '.uniqueItems()';
      break;
    case 'map':
      expression = `${spec}.map(${specExpression(type.values, spec)})`;
      break;
    default:
      expression = `${spec}.any()`;
  }
  return use.nullable ? `${expression}.nullable()` : expression;
}

function schemaExpression(schema: NamedSchema, names: { spec: string; schema: string; property: string }): string {
  switch (schema.kind) {
    case 'object': {
      const properties = schema.properties.map((property) => {
        const spec =
          schema.discriminator?.propertyName === property.name ? `${names.spec}.string().allowed(${javaString(schema.discriminator.value)})` : specExpression(property.type, names.spec);
        return `                ${names.property}.of(${javaString(property.name)}, ${spec}, ${property.required})`;
      });
      return properties.length === 0 ? `${names.schema}.object()` : `${names.schema}.object(\n${properties.join(',\n')})`;
    }
    case 'enum':
      return `${names.schema}.enumeration(${schema.values.map((value) => (typeof value === 'number' ? `${value}L` : javaString(value))).join(', ')})`;
    case 'union':
      return `${names.schema}.union(${[schema.discriminator.propertyName, ...Object.entries(schema.discriminator.mapping).flat()].map(javaString).join(', ')})`;
  }
}

function schemasClass(model: ApiModel, layout: EventLayout): { path: string; content: string } {
  const java = new JavaFile(layout.pkg, 'EventSchemas');
  const names = {
    spec: java.use(`${layout.pkg}.EventValidator.Spec`),
    schema: java.use(`${layout.pkg}.EventValidator.Schema`),
    property: java.use(`${layout.pkg}.EventValidator.Property`),
  };
  const map = java.use('java.util.Map');
  const reachable = eventSchemas(model);
  const schemas = Object.values(model.schemas).filter((schema) => reachable.has(schema.name));
  // One method per schema keeps every method far from the size limit of the JVM.
  const methods = schemas.flatMap((schema, index) => ['', `    private static ${names.schema} schema${index}() {`, `        return ${schemaExpression(schema, names)};`, '    }']);
  const body = `/** Schemas of the event payloads (and everything they reach), as data EventValidator interprets. */
final class EventSchemas {

    static final EventValidator VALIDATOR = new EventValidator(schemas());

    private EventSchemas() {
    }

    private static ${map}<String, ${names.schema}> schemas() {
        ${map}<String, ${names.schema}> schemas = new ${java.use('java.util.LinkedHashMap')}<>();
${schemas.map((schema, index) => `        schemas.put(${javaString(schema.name)}, schema${index}());`).join('\n')}
        return schemas;
    }
${methods.join('\n')}
}`;
  return { path: java.path, content: java.render(body) };
}

function payloadClass(event: ApiEvent): string {
  return javaClass(payloadSchema(event));
}

function eventsEnum(model: ApiModel, layout: EventLayout): { path: string; content: string } {
  const java = new JavaFile(layout.pkg, 'Events');
  const constants = model.events.map((event, index) => {
    const type = java.use(`${layout.model}.${payloadClass(event)}`);
    const docs = javadoc([event.summary, event.description].filter(Boolean).join('\n') || `Event ${event.name}.`, '    ');
    return [
      ...docs,
      ...(event.deprecated ? ['    @Deprecated'] : []),
      `    ${eventConstant(event)}(${javaString(event.name)}, ${javaString(event.id)}, ${type}.class, ${javaString(payloadSchema(event))}, ${javaString(event.payload.mediaType)}, ${event.deprecated})${index === model.events.length - 1 ? ';' : ','}`,
    ].join('\n');
  });
  const body = `/** Events of the API (the webhooks of the contract): their names, payloads and media types. */
public enum Events {

${constants.join('\n\n')}

    private final String eventName;
    private final String operationId;
    private final Class<?> payloadType;
    private final String schema;
    private final String contentType;
    private final boolean deprecatedEvent;

    Events(String eventName, String operationId, Class<?> payloadType, String schema, String contentType, boolean deprecatedEvent) {
        this.eventName = eventName;
        this.operationId = operationId;
        this.payloadType = payloadType;
        this.schema = schema;
        this.contentType = contentType;
        this.deprecatedEvent = deprecatedEvent;
    }

    /** Name of the event on the wire, e.g. order.placed. */
    public String getName() {
        return eventName;
    }

    public String getOperationId() {
        return operationId;
    }

    /** Model class of the payload. */
    public Class<?> getPayloadType() {
        return payloadType;
    }

    /** Name of the schema of the payload in the contract. */
    public String getSchema() {
        return schema;
    }

    public String getContentType() {
        return contentType;
    }

    public boolean isDeprecated() {
        return deprecatedEvent;
    }

    /** The event called name, or null when this library does not know it. */
    public static Events fromName(String name) {
        for (Events event : values()) {
            if (event.eventName.equals(name)) {
                return event;
            }
        }
        return null;
    }
}`;
  return { path: java.path, content: java.render(body) };
}

function handlerInterface(model: ApiModel, layout: EventLayout): { path: string; content: string } {
  const java = new JavaFile(layout.pkg, 'EventHandler');
  const methods = model.events.map((event) =>
    [
      ...javadoc([event.summary, event.description, `Event "${event.name}".`].filter(Boolean).join('\n'), '    '),
      ...(event.deprecated ? ['    @Deprecated'] : []),
      `    default void ${event.id}(${java.use(`${layout.model}.${payloadClass(event)}`)} payload) {`,
      '    }',
    ].join('\n'),
  );
  const body = `/**
 * What the application does with the events it receives: one method per event. Every method does
 * nothing by default, so a new event never breaks an implementation: override the ones the
 * application handles.
 */
public interface EventHandler {

${methods.join('\n\n')}
}`;
  return { path: java.path, content: java.render(body) };
}

function dispatcherClass(model: ApiModel, layout: EventLayout): { path: string; content: string } {
  const java = new JavaFile(layout.pkg, 'EventDispatcher');
  const mapper = java.use(layout.mapper);
  const list = java.use('java.util.List');
  const collections = java.use('java.util.Collections');
  const cases = model.events.flatMap((event) => [
    `            case ${eventConstant(event)}:`,
    `                handler.${event.id}(read(known, tree, ${java.use(`${layout.model}.${payloadClass(event)}`)}.class));`,
    '                break;',
  ]);
  const convenience = layout.defaultMapper
    ? `
    /** A dispatcher that ignores unknown events and reads JSON as the client does. */
    public EventDispatcher(EventHandler handler) {
        this(handler, ${java.use(layout.defaultMapper.use)}.${layout.defaultMapper.expression}, UnknownEvents.IGNORE);
    }
`
    : '';
  const body = `/**
 * Validates the events the application receives, whatever brought them (a queue, an event bus, an
 * HTTP request), and calls their method of the handler.
 */
public final class EventDispatcher {

    /** What to do with an event this library does not know, such as one added by a later version of the API. */
    public enum UnknownEvents {
        /** dispatch returns false. */
        IGNORE,
        /** dispatch throws UnknownEventException. */
        REJECT
    }

    private final EventHandler handler;
    private final ${mapper} mapper;
    private final UnknownEvents unknownEvents;
${convenience}
    /** A dispatcher that ignores unknown events; mapper reads the payloads into the models. */
    public EventDispatcher(EventHandler handler, ${mapper} mapper) {
        this(handler, mapper, UnknownEvents.IGNORE);
    }

    public EventDispatcher(EventHandler handler, ${mapper} mapper, UnknownEvents unknownEvents) {
        this.handler = ${java.use('java.util.Objects')}.requireNonNull(handler, "handler");
        this.mapper = Objects.requireNonNull(mapper, "mapper");
        this.unknownEvents = Objects.requireNonNull(unknownEvents, "unknownEvents");
    }

    /**
     * Validates the JSON payload of a received event against the contract and calls its method.
     *
     * @return true when the event is known, false when it is unknown and ignored
     * @throws InvalidEventException when the payload breaks the contract
     * @throws UnknownEventException for an unknown event, when unknown events are rejected
     */
    public boolean dispatch(String event, String json) {
        Events known = Events.fromName(event);
        if (known == null) {
            if (unknownEvents == UnknownEvents.REJECT) {
                throw new UnknownEventException(event);
            }
            return false;
        }
        Object tree;
        try {
            tree = mapper.readValue(json, Object.class);
        } catch (Exception notJson) {
            throw new InvalidEventException(event, ${collections}.singletonList(new Violation("body", "must be valid JSON")));
        }
        ${list}<Violation> violations = EventSchemas.VALIDATOR.validate(known.getSchema(), tree);
        if (!violations.isEmpty()) {
            throw new InvalidEventException(event, violations);
        }
        switch (known) {
${cases.join('\n')}
            default:
                break;
        }
        return true;
    }

    private <T> T read(Events event, Object tree, Class<T> type) {
        try {
            return mapper.convertValue(tree, type);
        } catch (RuntimeException unreadable) {
            throw new InvalidEventException(event.getName(), Collections.singletonList(new Violation("body", String.valueOf(unreadable.getMessage()))));
        }
    }
}`;
  return { path: java.path, content: java.render(body) };
}

const EVENT_MESSAGE = `
import java.util.Objects;

/** An event ready to be sent: its name, the media type and the JSON body of its payload. */
public final class EventMessage {

    private final String name;
    private final String contentType;
    private final String body;

    public EventMessage(String name, String contentType, String body) {
        this.name = Objects.requireNonNull(name, "name");
        this.contentType = Objects.requireNonNull(contentType, "contentType");
        this.body = Objects.requireNonNull(body, "body");
    }

    /** Name of the event, e.g. order.placed. */
    public String getName() {
        return name;
    }

    public String getContentType() {
        return contentType;
    }

    /** JSON payload. */
    public String getBody() {
        return body;
    }

    @Override
    public String toString() {
        return name + " (" + contentType + "): " + body;
    }
}`;

const EVENT_TRANSPORT = `
/** Sends events through whatever the application chooses: EventBridge, SQS, HTTP to subscribers... */
@FunctionalInterface
public interface EventTransport {

    void send(EventMessage message);
}`;

function publisherClass(model: ApiModel, layout: EventLayout): { path: string; content: string } {
  const java = new JavaFile(layout.pkg, 'EventPublisher');
  const mapper = java.use(layout.mapper);
  const methods = model.events.map((event) =>
    [
      ...javadoc([event.summary, event.description, `Event "${event.name}".`, '', '@throws InvalidEventException when the payload breaks the contract (nothing is sent)'].filter((line) => line !== undefined).join('\n'), '    '),
      ...(event.deprecated ? ['    @Deprecated'] : []),
      `    public void ${event.id}(${java.use(`${layout.model}.${payloadClass(event)}`)} payload) {`,
      `        publish(Events.${eventConstant(event)}, payload);`,
      '    }',
    ].join('\n'),
  );
  const body = `/** Publishes the events of the API: validates each payload against the contract and hands it to the transport. */
public final class EventPublisher {

    private final EventTransport transport;
    private final ${mapper} mapper;

    /** mapper writes the payloads as JSON: the one the application uses for the API. */
    public EventPublisher(EventTransport transport, ${mapper} mapper) {
        this.transport = ${java.use('java.util.Objects')}.requireNonNull(transport, "transport");
        this.mapper = Objects.requireNonNull(mapper, "mapper");
    }

${methods.join('\n\n')}

    private void publish(Events event, Object payload) {
        String body;
        Object tree;
        try {
            body = mapper.writeValueAsString(payload);
            tree = mapper.readValue(body, Object.class);
        } catch (Exception unwritable) {
            throw new IllegalStateException("Cannot write the payload of event " + event.getName() + " as JSON", unwritable);
        }
        ${java.use('java.util.List')}<Violation> violations = EventSchemas.VALIDATOR.validate(event.getSchema(), tree);
        if (!violations.isEmpty()) {
            throw new InvalidEventException(event.getName(), violations);
        }
        transport.send(new EventMessage(event.getName(), event.getContentType(), body));
    }
}`;
  return { path: java.path, content: java.render(body) };
}

/** Writes the events package; nothing when the contract has no events. */
export function writeEvents(context: GenerateContext, layout: EventLayout): void {
  const { model } = context;
  if (model.events.length === 0) return;
  const files = [
    file(layout.pkg, 'Violation', VIOLATION),
    file(layout.pkg, 'InvalidEventException', INVALID_EVENT),
    file(layout.pkg, 'UnknownEventException', UNKNOWN_EVENT),
    file(layout.pkg, 'EventValidator', VALIDATOR),
    schemasClass(model, layout),
    eventsEnum(model, layout),
    handlerInterface(model, layout),
    dispatcherClass(model, layout),
  ];
  if (layout.server) files.push(file(layout.pkg, 'EventMessage', EVENT_MESSAGE), file(layout.pkg, 'EventTransport', EVENT_TRANSPORT), publisherClass(model, layout));
  for (const { path, content } of files) context.write(path, content);

  for (const event of model.events) {
    context.symbol(`event:${event.name}`, `void ${event.id}(${payloadClass(event)})`);
    if (layout.server) context.symbol(`publisher:${event.name}`, `void ${event.id}(${payloadClass(event)})`);
  }
}

export interface EventTestLayout extends EventLayout {
  /** Package and source root of the test. */
  testPkg: string;
  /** Annotation lines and field declaration that give the test a `mapper`. */
  mapperSetup: (java: JavaFile) => { annotations: string[]; field: string };
}

/** A payload the dispatcher must reject: an object missing its required properties, or not an object. */
function invalidJson(model: ApiModel, event: ApiEvent): string {
  const schema = objectSchema(model, event.payload.type.type);
  return schema && !schema.properties.some((property) => property.required) ? '[]' : '{}';
}

/** Tests of the events: each one dispatched (and published, in servers) with its example; invalid payloads rejected. */
export function writeEventTests(context: GenerateContext, layout: EventTestLayout): void {
  const { model } = context;
  if (model.events.length === 0) return;
  const java = new JavaFile(layout.testPkg, 'EventsTest', 'src/test/java');
  const test = java.use('org.junit.jupiter.api.Test');
  const assertions = java.use('org.junit.jupiter.api.Assertions');
  const list = java.use('java.util.List');
  const arrayList = java.use('java.util.ArrayList');
  for (const name of ['EventDispatcher', 'EventHandler', 'InvalidEventException', 'UnknownEventException', 'Events', ...(layout.server ? ['EventMessage', 'EventPublisher'] : [])]) java.use(`${layout.pkg}.${name}`);
  const setup = layout.mapperSetup(java);
  const methods: string[] = [];

  for (const event of model.events) {
    const type = java.use(`${layout.model}.${payloadClass(event)}`);
    const sample = javaString(compactJson(eventSample(model, event)));
    const method = event.id.charAt(0).toUpperCase() + event.id.slice(1);
    methods.push(`    @${test}
    void dispatches${method}() throws Exception {
        ${list}<${type}> received = new ${arrayList}<>();
        EventDispatcher dispatcher = new EventDispatcher(new EventHandler() {
            @Override
            public void ${event.id}(${type} payload) {
                received.add(payload);
            }
        }, mapper);
        ${assertions}.assertTrue(dispatcher.dispatch(${javaString(event.name)}, ${sample}));
        Assertions.assertEquals(1, received.size());
        assertJson(${sample}, mapper.writeValueAsString(received.get(0)));
    }

    @Test
    void rejectsAnInvalid${method}() {
        EventDispatcher dispatcher = new EventDispatcher(new EventHandler() {
            @Override
            public void ${event.id}(${type} payload) {
                Assertions.fail("an invalid payload must not reach the handler");
            }
        }, mapper);
        InvalidEventException error = Assertions.assertThrows(InvalidEventException.class, () -> dispatcher.dispatch(${javaString(event.name)}, ${javaString(invalidJson(model, event))}));
        Assertions.assertEquals(${javaString(event.name)}, error.getEvent());
        Assertions.assertFalse(error.getViolations().isEmpty());
        Assertions.assertThrows(InvalidEventException.class, () -> dispatcher.dispatch(${javaString(event.name)}, "{"));
    }`);
    if (layout.server) {
      methods.push(`    @Test
    void publishes${method}() throws Exception {
        List<EventMessage> sent = new ArrayList<>();
        new EventPublisher(sent::add, mapper).${event.id}(mapper.readValue(${sample}, ${type}.class));
        Assertions.assertEquals(1, sent.size());
        Assertions.assertEquals(${javaString(event.name)}, sent.get(0).getName());
        Assertions.assertEquals(${javaString(event.payload.mediaType)}, sent.get(0).getContentType());
        assertJson(${sample}, sent.get(0).getBody());
        List<${type}> received = new ArrayList<>();
        new EventDispatcher(new EventHandler() {
            @Override
            public void ${event.id}(${type} payload) {
                received.add(payload);
            }
        }, mapper).dispatch(sent.get(0).getName(), sent.get(0).getBody());
        Assertions.assertEquals(1, received.size());
    }`);
      const schema = objectSchema(model, event.payload.type.type);
      if (schema?.properties.some((property) => property.required)) {
        methods.push(`    @Test
    void doesNotPublishAnInvalid${method}() {
        List<EventMessage> sent = new ArrayList<>();
        EventPublisher publisher = new EventPublisher(sent::add, mapper);
        Assertions.assertThrows(InvalidEventException.class, () -> publisher.${event.id}(new ${type}()));
        Assertions.assertTrue(sent.isEmpty());
    }`);
      }
    }
  }
  const first = model.events[0]!;
  methods.push(`    @Test
    void eventsWithoutAMethodAreValidatedAndIgnored() {
        EventDispatcher dispatcher = new EventDispatcher(new EventHandler() { }, mapper);
        Assertions.assertTrue(dispatcher.dispatch(${javaString(first.name)}, ${javaString(compactJson(eventSample(model, first)))}));
        Assertions.assertThrows(InvalidEventException.class, () -> dispatcher.dispatch(${javaString(first.name)}, ${javaString(invalidJson(model, first))}));
    }

    @Test
    void unknownEventsAreIgnoredOrRejected() {
        Assertions.assertFalse(new EventDispatcher(new EventHandler() { }, mapper).dispatch("unknown.event", "not json"));
        UnknownEventException error = Assertions.assertThrows(UnknownEventException.class,
                () -> new EventDispatcher(new EventHandler() { }, mapper, EventDispatcher.UnknownEvents.REJECT).dispatch("unknown.event", "{}"));
        Assertions.assertEquals("unknown.event", error.getEvent());
    }

    @Test
    void theCatalogListsEveryEvent() {
        Assertions.assertEquals(${model.events.length}, Events.values().length);
${model.events.map((event) => `        Assertions.assertEquals(Events.${eventConstant(event)}, Events.fromName(${javaString(event.name)}));`).join('\n')}
    }`);

  const body = `/** Every event is dispatched${layout.server ? ' and published' : ''} with its example, and an invalid payload is rejected. */
${setup.annotations.join('\n')}${setup.annotations.length > 0 ? '\n' : ''}class EventsTest {

${setup.field}

    private void assertJson(String expected, String actual) throws Exception {
        assertSameJson(mapper.readTree(expected), mapper.readTree(actual));
    }

${sameJsonAssertion(java, layout.mapper.replace(/ObjectMapper$/, 'JsonNode'))}

${methods.join('\n\n')}
}`;
  context.write(java.path, java.render(body));
}
