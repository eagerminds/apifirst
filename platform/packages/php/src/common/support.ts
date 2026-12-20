import { GENERATED_NOTICE, type Dialect, type PhpNames } from './php.js';

/**
 * Hand-written support classes emitted verbatim into every generated PHP library, so libraries
 * are self-contained. The code is valid PHP 7.4; the only dialect-specific part is enum reading.
 */
const php = (namespace: string, name: string, body: string) => ({
  path: `src/Support/${name}.php`,
  content: `<?php\n\n${GENERATED_NOTICE}\n\ndeclare(strict_types=1);\n\nnamespace ${namespace};\n\n${body.trim()}\n`,
});

export function supportFiles(names: PhpNames, dialect: Dialect): Array<{ path: string; content: string }> {
  const namespace = names.support;
  const enumReader = dialect.enums
    ? String.raw`

    /**
     * @template T of \BackedEnum
     * @param class-string<T> $enum
     * @param mixed $value
     * @return T
     */
    public static function enum(string $enum, $value, string $path)
    {
        if (is_int($value) || is_string($value)) {
            try {
                $case = $enum::tryFrom($value);
            } catch (\TypeError $error) {
                $case = null;
            }
            if ($case !== null) {
                return $case;
            }
        }

        throw new DeserializationException($path, 'must be one of: ' . implode(', ', array_map(static fn ($case) => (string) $case->value, $enum::cases())));
    }`
    : '';

  return [
    php(
      namespace,
      'Violation',
      String.raw`
/** A value that breaks a constraint of the contract. */
final class Violation implements \JsonSerializable
{
    private string $path;

    private string $message;

    public function __construct(string $path, string $message)
    {
        $this->path = $path;
        $this->message = $message;
    }

    /** Location of the value, e.g. "lines[0].quantity". */
    public function getPath(): string
    {
        return $this->path;
    }

    public function getMessage(): string
    {
        return $this->message;
    }

    public function __toString(): string
    {
        return ltrim($this->path . ' ' . $this->message);
    }

    #[\ReturnTypeWillChange]
    public function jsonSerialize()
    {
        return ['field' => $this->path, 'message' => $this->message];
    }
}`,
    ),
    php(
      namespace,
      'DeserializationException',
      String.raw`
/** Thrown when decoded JSON does not have the shape the contract declares. */
final class DeserializationException extends \InvalidArgumentException
{
    private Violation $violation;

    public function __construct(string $path, string $message)
    {
        $this->violation = new Violation($path, $message);
        parent::__construct((string) $this->violation);
    }

    public function getViolation(): Violation
    {
        return $this->violation;
    }
}`,
    ),
    php(
      namespace,
      'ValidationException',
      String.raw`
/** Thrown when a request breaks the constraints of the contract. */
final class ValidationException extends \InvalidArgumentException
{
    /** @var list<Violation> */
    private array $violations;

    /**
     * @param list<Violation> $violations
     */
    public function __construct(array $violations)
    {
        $this->violations = $violations;
        parent::__construct(implode('; ', array_map('strval', $violations)));
    }

    /**
     * @return list<Violation>
     */
    public function getViolations(): array
    {
        return $this->violations;
    }
}`,
    ),
    php(
      namespace,
      'FileContent',
      String.raw`
/** Binary content sent to or received from the API, with its optional file name and media type. */
final class FileContent
{
    private string $content;

    private ?string $filename;

    private ?string $contentType;

    public function __construct(string $content, ?string $filename = null, ?string $contentType = null)
    {
        $this->content = $content;
        $this->filename = $filename;
        $this->contentType = $contentType;
    }

    public static function fromPath(string $path, ?string $filename = null, ?string $contentType = null): self
    {
        $content = file_get_contents($path);
        if ($content === false) {
            throw new \RuntimeException('Cannot read ' . $path);
        }

        return new self($content, $filename ?? basename($path), $contentType);
    }

    public function getContent(): string
    {
        return $this->content;
    }

    public function getFilename(): ?string
    {
        return $this->filename;
    }

    public function getContentType(): ?string
    {
        return $this->contentType;
    }
}`,
    ),
    php(
      namespace,
      'Json',
      String.raw`
/** JSON encoding and decoding as the generated models expect it. */
final class Json
{
    private const FLAGS = JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION | JSON_THROW_ON_ERROR;

    private function __construct()
    {
    }

    /**
     * @param mixed $value
     */
    public static function encode($value): string
    {
        return json_encode($value, self::FLAGS);
    }

    /**
     * @return mixed
     */
    public static function decode(string $json)
    {
        try {
            return json_decode($json, true, 512, JSON_THROW_ON_ERROR);
        } catch (\JsonException $exception) {
            throw new DeserializationException('', 'is not valid JSON: ' . $exception->getMessage());
        }
    }

    /**
     * @return array<string, mixed>
     */
    public static function decodeObject(string $json): array
    {
        return Read::object(self::decode($json), '');
    }

    /** RFC 3339 text of an instant, keeping its offset and fraction of a second. */
    public static function dateTime(\DateTimeInterface $value): string
    {
        $fraction = rtrim($value->format('u'), '0');
        $offset = $value->getOffset() === 0 ? 'Z' : $value->format('P');

        return $value->format('Y-m-d\TH:i:s') . ($fraction === '' ? '' : '.' . $fraction) . $offset;
    }
}`,
    ),
    php(
      namespace,
      'Models',
      String.raw`
/**
 * Builds models from decoded JSON. A union is an interface its variants implement, so a schema can
 * be a variant of several unions; Unions lists, for each one, its discriminator and its variants.
 */
final class Models
{
    private function __construct()
    {
    }

    /**
     * Builds a model class, or the variant of a union interface its discriminator selects.
     *
     * @template T of object
     * @param class-string<T> $class
     * @param array<string, mixed> $data
     * @return T
     */
    public static function fromArray(string $class, array $data, string $path = ''): object
    {
        $union = Unions::ALL[$class] ?? null;
        if ($union === null) {
            return $class::fromArray($data, $path);
        }
        [$property, $variants] = $union;
        $value = $data[$property] ?? null;
        $key = is_bool($value) ? ($value ? 'true' : 'false') : $value;
        if ((!is_string($key) && !is_int($key)) || !isset($variants[$key])) {
            throw new DeserializationException($path . $property, 'must be one of: ' . implode(', ', array_keys($variants)));
        }

        return $variants[$key]::fromArray($data, $path);
    }

    /**
     * @template T of object
     * @param class-string<T> $class
     * @return T
     */
    public static function fromJson(string $class, string $json): object
    {
        return self::fromArray($class, Json::decodeObject($json));
    }
}`,
    ),
    php(
      namespace,
      'Read',
      String.raw`
/** Reads decoded JSON values, failing with a precise message when the type is not the expected one. */
final class Read
{
    private function __construct()
    {
    }

    /**
     * @param mixed $value
     */
    public static function string($value, string $path): string
    {
        if (!is_string($value)) {
            throw new DeserializationException($path, 'must be a string');
        }

        return $value;
    }

    /**
     * @param mixed $value
     */
    public static function int($value, string $path): int
    {
        if (is_int($value)) {
            return $value;
        }
        if (is_float($value) && floor($value) === $value && abs($value) < PHP_INT_MAX) {
            return (int) $value;
        }

        throw new DeserializationException($path, 'must be an integer');
    }

    /**
     * @param mixed $value
     */
    public static function float($value, string $path): float
    {
        if (!is_int($value) && !is_float($value)) {
            throw new DeserializationException($path, 'must be a number');
        }

        return (float) $value;
    }

    /**
     * @param mixed $value
     */
    public static function bool($value, string $path): bool
    {
        if (!is_bool($value)) {
            throw new DeserializationException($path, 'must be a boolean');
        }

        return $value;
    }

    /**
     * @param mixed $value
     */
    public static function date($value, string $path): \DateTimeImmutable
    {
        $date = is_string($value) ? \DateTimeImmutable::createFromFormat('!Y-m-d', $value, new \DateTimeZone('UTC')) : false;
        if ($date === false || $date->format('Y-m-d') !== $value) {
            throw new DeserializationException($path, 'must be a date (YYYY-MM-DD)');
        }

        return $date;
    }

    /**
     * @param mixed $value
     */
    public static function dateTime($value, string $path): \DateTimeImmutable
    {
        if (is_string($value) && preg_match('/^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/', $value) === 1) {
            try {
                return new \DateTimeImmutable($value);
            } catch (\Exception $exception) {
                // reported below
            }
        }

        throw new DeserializationException($path, 'must be a date-time (RFC 3339)');
    }

    /**
     * @param mixed $value
     */
    public static function file($value, string $path): FileContent
    {
        if (!$value instanceof FileContent) {
            throw new DeserializationException($path, 'must be a file');
        }

        return $value;
    }

    /**
     * @param mixed $value
     * @return array<string, mixed>
     */
    public static function object($value, string $path): array
    {
        if (!is_array($value) || ($value !== [] && array_keys($value) === range(0, count($value) - 1))) {
            throw new DeserializationException(rtrim($path, '.'), 'must be an object');
        }

        return $value;
    }

    /**
     * Reads a JSON array, converting each item with $read(item, path).
     *
     * @param mixed $value
     * @return list<mixed>
     */
    public static function items($value, string $path, callable $read): array
    {
        if (!is_array($value) || ($value !== [] && array_keys($value) !== range(0, count($value) - 1))) {
            throw new DeserializationException($path, 'must be an array');
        }
        $items = [];
        foreach ($value as $index => $item) {
            $items[] = $read($item, $path . '[' . $index . ']');
        }

        return $items;
    }

    /**
     * Reads a JSON object used as a map, converting each value with $read(value, path).
     *
     * @param mixed $value
     * @return array<string, mixed>
     */
    public static function map($value, string $path, callable $read): array
    {
        if (!is_array($value)) {
            throw new DeserializationException($path, 'must be an object');
        }
        $map = [];
        foreach ($value as $key => $item) {
            $map[(string) $key] = $read($item, $path . '.' . $key);
        }

        return $map;
    }${enumReader}
}`,
    ),
    php(
      namespace,
      'Check',
      String.raw`
/** Constraint checks shared by the generated models. Null values are never checked here. */
final class Check
{
    private function __construct()
    {
    }

    /**
     * @param mixed $value
     * @param list<Violation> $violations
     */
    public static function required($value, string $path, array &$violations): void
    {
        if ($value === null) {
            $violations[] = new Violation($path, 'is required');
        }
    }

    /**
     * @param list<Violation> $violations
     */
    public static function length(?string $value, ?int $minimum, ?int $maximum, string $path, array &$violations): void
    {
        if ($value === null) {
            return;
        }
        $length = (int) preg_match_all('/./su', $value);
        if ($minimum !== null && $length < $minimum) {
            $violations[] = new Violation($path, 'must have at least ' . $minimum . ' character(s)');
        }
        if ($maximum !== null && $length > $maximum) {
            $violations[] = new Violation($path, 'must have at most ' . $maximum . ' character(s)');
        }
    }

    /**
     * @param list<Violation> $violations
     */
    public static function pattern(?string $value, string $regex, string $path, array &$violations): void
    {
        if ($value !== null && preg_match($regex, $value) !== 1) {
            $violations[] = new Violation($path, 'does not match the expected format');
        }
    }

    /**
     * @param list<Violation> $violations
     */
    public static function email(?string $value, string $path, array &$violations): void
    {
        if ($value !== null && filter_var($value, FILTER_VALIDATE_EMAIL) === false) {
            $violations[] = new Violation($path, 'must be an email address');
        }
    }

    /**
     * @param list<Violation> $violations
     */
    public static function uuid(?string $value, string $path, array &$violations): void
    {
        if ($value !== null && preg_match('/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/', $value) !== 1) {
            $violations[] = new Violation($path, 'must be a UUID');
        }
    }

    /**
     * @param int|float|null $value
     * @param int|float|null $minimum
     * @param int|float|null $maximum
     * @param list<Violation> $violations
     */
    public static function range($value, $minimum, bool $exclusiveMinimum, $maximum, bool $exclusiveMaximum, string $path, array &$violations): void
    {
        if ($value === null) {
            return;
        }
        if ($minimum !== null && ($exclusiveMinimum ? $value <= $minimum : $value < $minimum)) {
            $violations[] = new Violation($path, 'must be ' . ($exclusiveMinimum ? 'greater than ' : 'at least ') . $minimum);
        }
        if ($maximum !== null && ($exclusiveMaximum ? $value >= $maximum : $value > $maximum)) {
            $violations[] = new Violation($path, 'must be ' . ($exclusiveMaximum ? 'less than ' : 'at most ') . $maximum);
        }
    }

    /**
     * @param array<mixed>|null $value
     * @param list<Violation> $violations
     */
    public static function count(?array $value, ?int $minimum, ?int $maximum, string $path, array &$violations): void
    {
        if ($value === null) {
            return;
        }
        if ($minimum !== null && count($value) < $minimum) {
            $violations[] = new Violation($path, 'must have at least ' . $minimum . ' item(s)');
        }
        if ($maximum !== null && count($value) > $maximum) {
            $violations[] = new Violation($path, 'must have at most ' . $maximum . ' item(s)');
        }
    }

    /**
     * @param mixed $value
     * @param list<mixed> $allowed
     * @param list<Violation> $violations
     */
    public static function oneOf($value, array $allowed, string $path, array &$violations): void
    {
        if ($value !== null && !in_array($value, $allowed, true)) {
            $violations[] = new Violation($path, 'must be one of: ' . implode(', ', $allowed));
        }
    }
}`,
    ),
  ];
}
