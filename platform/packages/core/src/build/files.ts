import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

/** Regular expression of a glob with `*` (any characters but "/") and `**` (any path). */
function globExpression(pattern: string): RegExp {
  let source = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === '*' && pattern[index + 1] === '*') {
      source += '.*';
      index += 1;
      if (pattern[index + 1] === '/') index += 1;
    } else if (char === '*') source += '[^/]*';
    else source += char.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

/** Every file under `dir`, as paths relative to it with "/". */
export function listFiles(dir: string): string[] {
  const found: string[] = [];
  const walk = (current: string, prefix: string) => {
    if (!existsSync(current)) return;
    for (const entry of readdirSync(current).sort()) {
      const file = path.join(current, entry);
      const relative = prefix ? `${prefix}/${entry}` : entry;
      if (statSync(file).isDirectory()) walk(file, relative);
      else found.push(relative);
    }
  };
  walk(dir, '');
  return found;
}

/** Files of `dir` that match any of the globs (relative to `dir`), as absolute paths. */
export function matchFiles(dir: string, patterns: string[]): string[] {
  const expressions = patterns.map(globExpression);
  return listFiles(dir)
    .filter((file) => expressions.some((expression) => expression.test(file)))
    .map((file) => path.join(dir, file));
}
