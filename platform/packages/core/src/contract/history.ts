import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import semver from 'semver';
import type { Project } from '../config/project.js';
import { PlatformError } from '../util/errors.js';
import { isObject } from '../util/stable.js';
import { bundleContract } from './bundle.js';

/**
 * The published versions of a contract project come from the git tags `v<semver>` of its
 * repository: each tag is a release, and the tree of the tag has the contract of that release. The
 * contract is read from git (never from a registry or a CI provider), so every machine with the
 * repository sees the same versions.
 */

export interface TaggedContract {
  /** Version of the release: the tag without its "v". */
  version: string;
  tag: string;
  /** The contract of the tag, bundled like the current one. */
  document: Record<string, unknown>;
}

export interface ContractHistory {
  /** Releases, oldest first (SemVer order). */
  releases: TaggedContract[];
  /** Why some tags, or the whole history, were left out. */
  warnings: string[];
}

interface GitResult {
  ok: boolean;
  stdout: Buffer;
  stderr: string;
  /** git is not installed. */
  missing: boolean;
}

function git(cwd: string, args: string[], input?: string): GitResult {
  const result = spawnSync('git', args, {
    cwd,
    input,
    maxBuffer: 1024 * 1024 * 1024,
    // English messages (to tell "not a repository" apart) and never a prompt for credentials.
    env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' },
  });
  const missing = (result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
  return { ok: !result.error && result.status === 0, stdout: result.stdout ?? Buffer.alloc(0), stderr: (result.stderr ?? Buffer.alloc(0)).toString('utf8').trim(), missing };
}

/** Files of the contract format (YAML and JSON) under `prefix` in the tree of `ref`: path -> blob id. */
function contractFilesAt(dir: string, ref: string, prefix: string): Map<string, string> | undefined {
  const listing = git(dir, ['ls-tree', '-r', '-z', '--full-tree', ref, ...(prefix ? ['--', prefix] : [])]);
  if (!listing.ok) return undefined;
  const files = new Map<string, string>();
  for (const entry of listing.stdout.toString('utf8').split('\0')) {
    // "<mode> <type> <object>\t<path>": only regular files (no links, no submodules).
    const match = /^(100644|100755) blob ([0-9a-f]+)\t(.+)$/s.exec(entry);
    if (match && /\.(ya?ml|json)$/i.test(match[3]!)) files.set(match[3]!, match[2]!);
  }
  return files;
}

/** Reads blobs in one `git cat-file --batch`; blobs already in `cache` are not read again. */
function readBlobs(dir: string, ids: string[], cache: Map<string, Buffer>): boolean {
  const pending = [...new Set(ids.filter((id) => !cache.has(id)))];
  if (pending.length === 0) return true;
  const result = git(dir, ['cat-file', '--batch'], `${pending.join('\n')}\n`);
  if (!result.ok) return false;
  let offset = 0;
  for (const id of pending) {
    const newline = result.stdout.indexOf(0x0a, offset);
    if (newline === -1) return false;
    const [, type, size] = result.stdout.subarray(offset, newline).toString('utf8').split(' ');
    if (type !== 'blob') return false;
    const start = newline + 1;
    const end = start + Number(size);
    cache.set(id, result.stdout.subarray(start, end));
    offset = end + 1; // the newline after the content
  }
  return true;
}

/**
 * The contract of every release tag of the repository of `project`. The tree of each tag is checked
 * out (only its YAML and JSON files under the project directory) into a temporary directory and its
 * contract bundled there, with the same boundary as the current one: references resolve as they
 * did in that release.
 */
export function contractHistory(project: Project): ContractHistory {
  const warnings: string[] = [];
  const located = git(project.dir, ['rev-parse', '--show-prefix']);
  if (located.missing) return { releases: [], warnings: ['git is not installed: the published versions of the contract (its git tags) cannot be read.'] };
  if (!located.ok) {
    if (/not a git repository/i.test(located.stderr)) return { releases: [], warnings };
    return { releases: [], warnings: [`git cannot read the repository of the project, so its published versions are left out: ${located.stderr.split('\n')[0]}`] };
  }
  const prefix = located.stdout.toString('utf8').trim();
  const contractPath = `${prefix}${path.relative(project.dir, project.contractFile).split(path.sep).join('/')}`;

  const tags = git(project.dir, ['tag', '--list', 'v*']);
  if (!tags.ok) return { releases: [], warnings: [`git cannot list the tags of the repository: ${tags.stderr.split('\n')[0]}`] };
  const versions = tags.stdout
    .toString('utf8')
    .split('\n')
    .map((tag) => tag.trim())
    .filter((tag) => semver.valid(tag.slice(1)) === tag.slice(1))
    .map((tag) => ({ tag, version: tag.slice(1) }))
    .sort((a, b) => semver.compare(a.version, b.version));
  if (versions.length === 0) return { releases: [], warnings };

  const releases: TaggedContract[] = [];
  const foreign: string[] = [];
  const blobs = new Map<string, Buffer>();
  const workDir = mkdtempSync(path.join(tmpdir(), 'apifirst-history-'));
  try {
    for (const { tag, version } of versions) {
      const files = contractFilesAt(project.dir, `refs/tags/${tag}`, prefix);
      if (!files) {
        warnings.push(`Cannot read the tree of the tag ${tag}; its version is left out.`);
        continue;
      }
      if (!files.has(contractPath)) continue; // the tag is older than the contract
      if (!readBlobs(project.dir, [...files.values()], blobs)) {
        warnings.push(`Cannot read the files of the tag ${tag}; its version is left out.`);
        continue;
      }
      const tree = path.join(workDir, tag);
      for (const [file, id] of files) {
        const target = path.join(tree, ...file.split('/'));
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, blobs.get(id)!);
      }
      let document: Record<string, unknown>;
      try {
        document = bundleContract(path.join(tree, ...contractPath.split('/')), path.join(tree, ...prefix.split('/').filter(Boolean))).document;
      } catch (error) {
        if (!(error instanceof PlatformError)) throw error;
        warnings.push(`The contract of the tag ${tag} cannot be bundled, so its version is left out: ${error.message.split('\n')[0]}`);
        continue;
      }
      const declared = isObject(document.info) ? document.info.version : undefined;
      if (declared !== version) {
        foreign.push(`${tag} (info.version ${typeof declared === 'string' ? declared : 'missing'})`);
        continue;
      }
      releases.push({ version, tag, document });
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
  if (foreign.length > 0) {
    warnings.push(`Tags left out because their contract declares another version (not releases of this contract): ${foreign.join(', ')}.`);
  }
  return { releases, warnings };
}
