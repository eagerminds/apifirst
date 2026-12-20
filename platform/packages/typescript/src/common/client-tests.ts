import { compactJson, isTriState, mapPath, objectSchema, sampleOf, type ApiGroup, type ApiModel, type Content, type HeaderView, type OperationView } from '@api-first/core/sdk';
import { headerText, outcomeAssertions, paramKey, sampleLiteral, sampleStrings, tsKey } from './ts.js';

/**
 * Test cases of the fetch-based clients (backends, React and JavaScript): every operation called
 * against a fake fetch, checking the request it sends and the result it returns. The caller provides
 * the prelude, which must define `client` (credentials `test-<scheme>`, base URL http://localhost/base/),
 * `last` (the last request: method, url, headers, body), `respond(status, contentType, body, extra)`,
 * `ApiError` and one `<Tag>Api` class per tag. `js` writes the cases without type annotations.
 */
export function clientTestCases(model: ApiModel, groups: ApiGroup[], js = false): string[] {
  const credential = (scheme: string) => `test-${scheme}`;
  const tests: string[] = [];

  const callArguments = (view: OperationView, body?: string): string[] => sampleArguments(model, view, body);

  const respondWith = (status: number, result: Content | undefined, headers: HeaderView[] = []): string => {
    const extra = headers.length > 0 ? `, ${compactJson(Object.fromEntries(headers.map((header) => [header.name, headerText(model, header)])))}` : '';
    if (result?.kind === 'json') return `respond(${status}, ${JSON.stringify(result.mediaType)}, ${JSON.stringify(compactJson(sampleOf(model, result.type, 'full')))}${extra});`;
    if (result) return `respond(${status}, ${JSON.stringify(result.mediaType)}, ${result.kind === 'text' ? "'sample'" : "'sample-content'"}${extra});`;
    return `respond(${status}, null, null${extra});`;
  };
  const respond = (view: OperationView): string => (view.resultForm ? respondWith(view.outcomes[0]!.status, view.outcomes[0]!.result, view.outcomes[0]!.headers) : respondWith(view.successStatus, view.result));
  const bodyText = js ? 'last.body' : 'last.body as string';
  const formFile = (name: string) => (js ? `last.body.get(${JSON.stringify(name)})` : `(last.body.get(${JSON.stringify(name)}) as File)`);

  for (const group of groups) {
    for (const view of group.operations) {
      const { operation } = view;
      const path = `/base${mapPath(operation.path, (parameter) => encodeURIComponent(sampleStrings(model, view.pathParams.find((candidate) => candidate.name === parameter)!)[0] ?? ''))}`;
      const query = view.queryParams
        .flatMap((parameter) => {
          const values = sampleStrings(model, parameter);
          return parameter.explode ? values.map((value) => `${parameter.name}=${value}`) : [`${parameter.name}=${values.join(',')}`];
        })
        .join('&');
      const lines = [`test('${group.name}Api.${operation.id}', async () => {`, `  ${respond(view)}`, `  ${view.result || view.resultForm ? 'const result = ' : ''}await new ${group.name}Api(client).${operation.id}(${callArguments(view).join(', ')});`, ''];
      lines.push(`  assert.equal(last.method, ${JSON.stringify(operation.method.toUpperCase())});`, `  assert.equal(last.url.pathname, ${JSON.stringify(path)});`, `  assert.equal(decodeURIComponent(last.url.search), ${JSON.stringify(query ? `?${query}` : '')});`);
      for (const parameter of view.headerParams) lines.push(`  assert.equal(last.headers[${JSON.stringify(parameter.name)}], ${JSON.stringify(sampleStrings(model, parameter).join(','))});`);
      for (const schemeName of Object.keys(operation.security[0] ?? {})) {
        const scheme = model.securitySchemes[schemeName];
        if (scheme?.type === 'http' && scheme.scheme === 'bearer') lines.push(`  assert.equal(last.headers['Authorization'], ${JSON.stringify(`Bearer ${credential(schemeName)}`)});`);
        else if (scheme?.type === 'apiKey' && scheme.in === 'header') lines.push(`  assert.equal(last.headers[${JSON.stringify(scheme.parameterName)}], ${JSON.stringify(credential(schemeName))});`);
      }
      if (operation.security.length === 0) lines.push("  assert.equal(last.headers['Authorization'], undefined);");

      if (view.body?.kind === 'json') {
        lines.push(`  assert.equal(last.headers['Content-Type'], ${JSON.stringify(view.body.mediaType)});`, `  assert.deepEqual(JSON.parse(${bodyText}), ${compactJson(sampleOf(model, view.body.type, 'full'))});`);
      } else if (view.body?.kind === 'form') {
        lines.push(`  assert.equal(last.headers['Content-Type'], ${JSON.stringify(view.body.mediaType)});`, `  const form = new URLSearchParams(${bodyText});`);
        for (const property of objectSchema(model, view.body.type.type)!.properties) {
          lines.push(`  assert.equal(form.get(${JSON.stringify(property.name)}), ${JSON.stringify(String(sampleOf(model, property.type, 'full', property.name)))});`);
        }
      } else if (view.body?.kind === 'multipart') {
        lines.push('  assert.ok(last.body instanceof FormData);', "  assert.equal(last.headers['Content-Type'], undefined, 'fetch adds the multipart boundary itself');");
        for (const property of objectSchema(model, view.body.type.type)!.properties) {
          if (property.type.type.kind === 'binary') lines.push(`  assert.equal(${formFile(property.name)}.name, 'sample.txt');`, `  assert.equal(await ${formFile(property.name)}.text(), 'sample-content');`);
          else lines.push(`  assert.equal(last.body.get(${JSON.stringify(property.name)}), ${JSON.stringify(String(sampleOf(model, property.type, 'full', property.name)))});`);
        }
      } else if (!view.body) {
        lines.push('  assert.equal(last.body, undefined);');
      }

      if (view.resultForm) lines.push(...outcomeAssertions(model, view.outcomes[0]!, js));
      else if (view.result?.kind === 'json') lines.push(`  assert.deepEqual(result, ${compactJson(sampleOf(model, view.result.type, 'full'))});`);
      else if (view.result?.kind === 'binary') lines.push("  assert.equal(await result.text(), 'sample-content');");
      else if (view.result?.kind === 'text') lines.push("  assert.equal(result, 'sample');");
      lines.push('});');
      tests.push(lines.join('\n'));

      // Every other declared success response is a result too (a 304 or a redirection included).
      if (view.resultForm) {
        for (const outcome of view.outcomes.slice(1)) {
          tests.push(
            [
              `test('${group.name}Api.${operation.id} returns the ${outcome.status} response as a result', async () => {`,
              `  ${respondWith(outcome.status, outcome.result, outcome.headers)}`,
              `  const result = await new ${group.name}Api(client).${operation.id}(${callArguments(view).join(', ')});`,
              ...outcomeAssertions(model, outcome, js),
              '});',
            ].join('\n'),
          );
        }
      }

      const schema = view.body?.kind === 'json' ? objectSchema(model, view.body.type.type) : undefined;
      const triState = schema?.properties.find(isTriState);
      if (schema && triState && !schema.properties.some((property) => property.required)) {
        tests.push(
          [
            `test('${group.name}Api.${operation.id} sends an explicit null apart from an absent property', async () => {`,
            `  ${respond(view)}`,
            `  await new ${group.name}Api(client).${operation.id}(${callArguments(view, `{ ${tsKey(triState.name)}: null }`).join(', ')});`,
            `  assert.equal(last.body, ${JSON.stringify(compactJson({ [triState.name]: null }))});`,
            '',
            `  ${respond(view)}`,
            `  await new ${group.name}Api(client).${operation.id}(${callArguments(view, '{}').join(', ')});`,
            "  assert.equal(last.body, '{}');",
            '});',
          ].join('\n'),
        );
      }
    }
  }

  const failing = groups.flatMap((group) => group.operations.map((view) => ({ group, view }))).find(({ view }) => view.errors.some((response) => response.contents.some((content) => content.kind === 'json' && objectSchema(model, content.type.type))));
  if (failing) {
    const response = failing.view.errors.find((candidate) => candidate.contents.some((content) => content.kind === 'json' && objectSchema(model, content.type.type)))!;
    const content = response.contents.find((candidate) => candidate.kind === 'json')!;
    const status = /^\d+$/.test(response.status) ? Number(response.status) : 500;
    const sample = compactJson(sampleOf(model, content.type, 'full'));
    tests.push(
      [
        "test('error responses reject with an ApiError carrying the error model', async () => {",
        `  respond(${status}, ${JSON.stringify(content.mediaType)}, ${JSON.stringify(sample)});`,
        `  await assert.rejects(new ${failing.group.name}Api(client).${failing.view.operation.id}(${callArguments(failing.view).join(', ')}), (${js ? 'error' : 'error: unknown'}) => {`,
        '    assert.ok(error instanceof ApiError);',
        `    assert.equal(error.status, ${status});`,
        `    assert.deepEqual(error.body, ${sample});`,
        '    return true;',
        '  });',
        '});',
      ].join('\n'),
    );
  }
  return tests;
}

/**
 * Arguments of a call to an operation with sample values, in order: path parameters, body and the
 * params object. `body` replaces the sample body.
 */
export function sampleArguments(model: ApiModel, view: OperationView, body?: string): string[] {
  const list = view.pathParams.map((parameter) => sampleLiteral(model, parameter.type, parameter.name));
  if (view.body) {
    if (body !== undefined) list.push(body);
    else if (view.body.kind === 'json') list.push(compactJson(sampleOf(model, view.body.type, 'full')));
    else if (view.body.kind === 'multipart' || view.body.kind === 'form') {
      const form = objectSchema(model, view.body.type.type)!;
      list.push(`{ ${form.properties.map((property) => `${tsKey(property.name)}: ${property.type.type.kind === 'binary' ? "new File(['sample-content'], 'sample.txt', { type: 'text/plain' })" : sampleLiteral(model, property.type, property.name)}`).join(', ')} }`);
    } else list.push(view.body.kind === 'text' ? "'sample'" : "new Blob(['sample-content'])");
  }
  if (view.paramsName) list.push(`{ ${view.optionParams.map((parameter) => `${paramKey(parameter)}: ${sampleLiteral(model, parameter.type, parameter.name)}`).join(', ')} }`);
  return list;
}
