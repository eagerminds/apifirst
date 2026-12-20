import {
  pascalCase,
  sampleOf,
  type ApiGroup,
  type ApiModel,
  type Content,
  type GenerateContext,
  type OperationView,
  type Parameter,
  type TypeUse,
} from '@api-first/core/sdk';
import { JavaFile, capitalize, javaField, javaSignatureType, javaType, javadoc, type JavaTypeOptions } from './java.js';
import { constraintAnnotations, simpleName } from './models.js';

/** Local names the generated method bodies use themselves. */
const RESERVED_LOCALS = new Set(['params', 'body', 'result', 'api', 'validator', 'response', 'request', 'client']);

export function localName(name: string): string {
  const local = javaField(name);
  return RESERVED_LOCALS.has(local) ? `${local}Value` : local;
}

export function contentType(file: JavaFile, content: Content, options: JavaTypeOptions): string {
  if (content.kind === 'binary') return file.use(options.binaryType);
  if (content.kind === 'text') return 'String';
  return javaType(file, content.type, options);
}

/** Return type of the generated method; operations with a typed result return their result class. */
export function returnType(file: JavaFile, view: OperationView, options: JavaTypeOptions, resultPackage?: string): string {
  if (view.resultForm && resultPackage) return file.use(`${resultPackage}.${pascalCase(view.operation.id)}Response`);
  return view.result ? contentType(file, view.result, options) : 'void';
}

export interface Argument {
  type: string;
  name: string;
  /** What the argument carries, for templates that treat them differently. */
  role: 'path' | 'body' | 'params';
  parameter?: Parameter;
}

/** Arguments of the generated method: path parameters, then the body, then the params object. */
export function methodArguments(file: JavaFile, view: OperationView, options: JavaTypeOptions, apiPackage: string): Argument[] {
  const plain: JavaTypeOptions = { modelPackage: options.modelPackage, binaryType: options.binaryType };
  const list: Argument[] = view.pathParams.map((parameter) => ({ type: javaType(file, parameter.type, plain), name: localName(parameter.name), role: 'path', parameter }));
  if (view.body) list.push({ type: contentType(file, view.body, plain), name: 'body', role: 'body' });
  if (view.paramsName) list.push({ type: file.use(`${apiPackage}.${view.paramsName}`), name: 'params', role: 'params' });
  return list;
}

/** Class holding the query and header parameters of an operation. */
export function paramsClass(view: OperationView, model: ApiModel, pkg: string, options: JavaTypeOptions, validation?: string): { file: JavaFile; content: string } {
  const name = view.paramsName!;
  const file = new JavaFile(pkg, name);
  const plain: JavaTypeOptions = { modelPackage: options.modelPackage, binaryType: options.binaryType };
  const out: string[] = [...javadoc(`Query and header parameters of ${view.operation.id}.`), `public class ${name} {`, ''];
  const members = view.optionParams.map((parameter) => ({ parameter, field: localName(parameter.name), type: javaType(file, parameter.type, plain) }));

  for (const { parameter, field, type } of members) {
    if (validation) {
      if (parameter.required) out.push(`    @${file.use(`${validation}.constraints.NotNull`)}`);
      for (const annotation of constraintAnnotations(file, parameter.type, model, validation)) out.push(`    ${annotation}`);
    }
    out.push(`    private ${type} ${field};`, '');
  }
  for (const { parameter, field, type } of members) {
    out.push(
      ...javadoc(`${parameter.description ?? parameter.name} (${parameter.in} parameter "${parameter.name}"${parameter.required ? ', required' : ''}).`, '    '),
      `    public ${type} get${capitalize(field)}() {`,
      `        return ${field};`,
      '    }',
      '',
      `    public ${name} ${field}(${type} ${field}) {`,
      `        this.${field} = ${field};`,
      '        return this;',
      '    }',
      '',
    );
  }
  out.push(
    '    @Override',
    '    public String toString() {',
    `        return "${name}{" + ${members.map(({ field }, index) => `"${index > 0 ? ', ' : ''}${field}=" + ${field}`).join(' + ')} + "}";`,
    '    }',
    '}',
  );
  return { file, content: file.render(out.join('\n')) };
}

/** Declares the public API surface shared by server interfaces and client classes. */
export function declareApiSymbols(context: GenerateContext, groups: ApiGroup[], binaryType: string): void {
  const binary = simpleName(binaryType);
  const typeOf = (content: Content) => (content.kind === 'binary' ? binary : content.kind === 'text' ? 'String' : javaSignatureType(content.type, binary));
  for (const group of groups) {
    for (const view of group.operations) {
      const args = [
        ...view.pathParams.map((parameter) => javaSignatureType(parameter.type, binary)),
        ...(view.body ? [typeOf(view.body)] : []),
        ...(view.paramsName ? [view.paramsName] : []),
      ];
      const result = view.resultForm ? `${pascalCase(view.operation.id)}Response` : view.result ? typeOf(view.result) : 'void';
      context.symbol(`api:${group.name}.${view.operation.id}`, `${result} ${view.operation.id}(${args.join(', ')})`);
      for (const parameter of view.optionParams) {
        context.symbol(`params:${view.paramsName}.${parameter.name}`, javaSignatureType(parameter.type, binary));
      }
    }
  }
}

/** Sample value of a parameter as it is written in a URL or header (arrays as their items). */
export function parameterSamples(model: ApiModel, parameter: Parameter): string[] {
  const sample = sampleOf(model, parameter.type, 'full', parameter.name);
  return (Array.isArray(sample) ? sample : [sample]).map((value) => String(value));
}

/** Expression turning a path, query or header value into the Java type a method expects. */
export function javaValueOf(file: JavaFile, use: TypeUse, text: string, options: JavaTypeOptions, model: ApiModel): string {
  const type = use.type;
  const literal = JSON.stringify(text);
  switch (type.kind) {
    case 'ref': {
      const schema = model.schemas[type.name];
      const enumType = javaType(file, use, options);
      return schema?.kind === 'enum' && schema.valueType === 'integer' ? `${enumType}.fromValue(${text})` : `${enumType}.fromValue(${literal})`;
    }
    case 'string':
      switch (type.format) {
        case 'date':
          return `${file.use('java.time.LocalDate')}.parse(${literal})`;
        case 'date-time':
          return `${file.use('java.time.OffsetDateTime')}.parse(${literal})`;
        case 'uuid':
          return `${file.use('java.util.UUID')}.fromString(${literal})`;
        case 'uri':
          return `${file.use('java.net.URI')}.create(${literal})`;
        default:
          return literal;
      }
    case 'integer':
      return type.format === 'int64' ? `${text}L` : text;
    case 'number':
      return type.format === 'float' ? `${text}f` : type.format === 'double' ? `${text}d` : `new ${file.use('java.math.BigDecimal')}(${literal})`;
    case 'boolean':
      return text;
    default:
      return literal;
  }
}
