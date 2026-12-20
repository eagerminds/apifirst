/** Splits any identifier style (camelCase, snake_case, kebab-case, Header-Case...) into lowercase words. */
export function words(identifier: string): string[] {
  return identifier
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase());
}

const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

export function pascalCase(identifier: string): string {
  return words(identifier).map(capitalize).join('');
}

export function camelCase(identifier: string): string {
  const pascal = pascalCase(identifier);
  return pascal.charAt(0).toLowerCase() + pascal.slice(1);
}

export function snakeCase(identifier: string): string {
  return words(identifier).join('_');
}

export function upperSnakeCase(identifier: string): string {
  return snakeCase(identifier).toUpperCase();
}

export function kebabCase(identifier: string): string {
  return words(identifier).join('-');
}
