import { readFileSync } from 'node:fs';

let cached: string | undefined;

/** Version of the installed @api-first/core package. */
export function platformVersion(): string {
  if (cached === undefined) {
    const manifest = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string };
    cached = manifest.version;
  }
  return cached;
}
