import { compactJson, sampleObject, type ApiModel } from '@api-first/core/sdk';
import { jsonSchemas } from './models.js';
import { PhpFile, docblock, phpClass, phpString, type PhpNames } from './php.js';

/** Test sources shared by the generated server and client libraries. */

const JSON_ASSERT = String.raw`
/** Compares JSON documents by content: key order and 1 versus 1.0 do not matter, everything else does. */
final class JsonAssert
{
    public static function same(string $expected, string $actual): void
    {
        Assert::assertSame(self::canonical($expected), self::canonical($actual));
    }

    private static function canonical(string $json): string
    {
        return json_encode(self::normalize(json_decode($json, false, 512, JSON_THROW_ON_ERROR)), JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
    }

    /**
     * @param mixed $value
     * @return mixed
     */
    private static function normalize($value)
    {
        if (is_object($value)) {
            $properties = get_object_vars($value);
            ksort($properties);
            $object = new \stdClass();
            foreach ($properties as $name => $property) {
                $object->{$name} = self::normalize($property);
            }

            return $object;
        }
        if (is_array($value)) {
            return array_map([self::class, 'normalize'], $value);
        }
        if (is_float($value) && floor($value) === $value) {
            return (int) $value;
        }

        return $value;
    }
}`;

export function jsonAssertFile(testsNamespace: string): { path: string; content: string } {
  const file = new PhpFile(testsNamespace, 'JsonAssert', 'tests');
  file.use('PHPUnit\\Framework\\Assert');
  return { path: file.path, content: file.render(JSON_ASSERT.trim()) };
}

export function modelTest(model: ApiModel, names: PhpNames, testsNamespace: string): { file: PhpFile; content: string } {
  const file = new PhpFile(testsNamespace, 'ModelJsonTest', 'tests');
  const json = file.use(`${names.support}\\Json`);
  const out = [
    ...docblock([
      'Every model must read and write the JSON the contract describes: optional properties are omitted when absent, nullable ones keep an explicit null, and nothing else is added.',
    ]),
    `final class ModelJsonTest extends ${file.use('PHPUnit\\Framework\\TestCase')}`,
    '{',
  ];
  jsonSchemas(model).forEach((schema, index) => {
    const type = file.use(`${names.model}\\${phpClass(schema.name)}`);
    out.push(...(index > 0 ? [''] : []), `    public function test${phpClass(schema.name)}(): void`, '    {');
    for (const mode of ['full', 'minimal', 'nulls'] as const) {
      const sample = phpString(compactJson(sampleObject(model, schema.name, mode)));
      out.push(`        $model = ${type}::fromJson(${sample});`, `        JsonAssert::same(${sample}, ${json}::encode($model));`, "        self::assertSame([], array_map('strval', $model->validate()));");
    }
    out.push('    }');
  });
  out.push('}');
  return { file, content: file.render(out.join('\n')) };
}
