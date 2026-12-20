import { readFileSync } from 'node:fs';
import path from 'node:path';
import { LineCounter, isNode, parseDocument, type Document } from 'yaml';
import { splitPointer } from '../util/pointer.js';
import { fail } from '../util/errors.js';

interface LoadedFile {
  data: unknown;
  doc: Document;
  lines: LineCounter;
}

/** Reads and caches the YAML/JSON files of a modular contract, keeping source positions. */
export class ContractFiles {
  private readonly cache = new Map<string, LoadedFile>();

  /** Absolute paths of every file read so far, in load order. */
  get paths(): string[] {
    return [...this.cache.keys()];
  }

  read(file: string): unknown {
    return this.load(file).data;
  }

  /** 1-based line of the node addressed by `pointer` inside `file`, when it can be located. */
  lineOf(file: string, pointer: string): number | undefined {
    const loaded = this.cache.get(file);
    if (!loaded) return undefined;
    const segments = splitPointer(pointer);
    // Walk up until an existing node is found, so messages about missing keys still get a line.
    for (let length = segments.length; length >= 0; length--) {
      const node = length === 0 ? loaded.doc.contents : loaded.doc.getIn(segments.slice(0, length), true);
      if (isNode(node) && node.range) return loaded.lines.linePos(node.range[0]).line;
    }
    return undefined;
  }

  private load(file: string): LoadedFile {
    const cached = this.cache.get(file);
    if (cached) return cached;

    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      fail(`Cannot read contract file: ${file}`);
    }
    const lines = new LineCounter();
    const doc = parseDocument(text, { lineCounter: lines, uniqueKeys: true });
    if (doc.errors.length > 0) {
      const first = doc.errors[0]!;
      const line = first.linePos?.[0]?.line;
      fail(`Invalid YAML in ${file}${line ? `:${line}` : ''}: ${first.message.split('\n')[0]}`);
    }
    const loaded: LoadedFile = { data: doc.toJS(), doc, lines };
    this.cache.set(file, loaded);
    return loaded;
  }
}

export function relativeTo(baseDir: string, file: string): string {
  return path.relative(baseDir, file).split(path.sep).join('/');
}
