import { spawn } from 'node:child_process';
import { fail } from '../util/errors.js';

export interface ExecResult {
  status: number;
  stdout: string;
  stderr: string;
}

export interface ExecOptions {
  /** Environment of the process (by default, that of apifirst). */
  env?: NodeJS.ProcessEnv;
  /** Written to the standard input of the process. */
  input?: string;
  /** Receives the output of the process as it comes (both streams). */
  onOutput?: (chunk: Buffer) => void;
}

/** Runs a program and resolves with its exit status and output; never rejects for a failing exit status. */
export type Exec = (command: string, args: string[], options?: ExecOptions) => Promise<ExecResult>;

export const spawnExec: Exec = (command, args, options = {}) =>
  new Promise((resolve) => {
    const child = spawn(command, args, { env: options.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => {
      stdout.push(chunk);
      options.onOutput?.(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr.push(chunk);
      options.onOutput?.(chunk);
    });
    child.on('error', (error) => resolve({ status: 127, stdout: '', stderr: `${command}: ${error.message}` }));
    child.on('close', (code) => resolve({ status: code ?? 1, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') }));
    child.stdin.end(options.input ?? '');
  });

/** Named volume that keeps a directory of the runner containers between builds (a dependency cache). */
export function cacheVolume(containerPath: string): string {
  return `apifirst-cache${containerPath.replace(/[^A-Za-z0-9_.]+/g, '-')}`.replace(/-+$/, '');
}

/**
 * The Docker engine, used only through the docker CLI. Files go in and out of the containers with
 * `docker cp` instead of bind mounts, so that it works the same when apifirst itself runs in a
 * container (the Node.js image of the project) or against a remote engine (Docker-in-Docker in CI).
 */
export class Docker {
  constructor(
    private readonly exec: Exec = spawnExec,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  /** Why Docker cannot be used here, or undefined when it can. */
  async unavailable(): Promise<string | undefined> {
    const result = await this.exec('docker', ['version', '--format', '{{.Server.Version}}'], { env: this.env });
    if (result.status === 0) return undefined;
    if (result.status === 127) return 'the docker command is not installed here. In the container of a contract project, rebuild its image, which brings the Docker CLI: docker compose build';
    const detail = result.stderr.trim().split('\n').at(-1);
    return `the Docker engine does not answer${detail ? ` (${detail})` : ''}. Start Docker; in the container of a contract project, its compose.yaml mounts the socket of the machine (/var/run/docker.sock)`;
  }

  /**
   * Starts a container of `image` that stays idle until it is removed: commands run in it with
   * `exec`, and files go in and out with `copyIn` and `copyOut`. `caches` are directories of the
   * container kept in named volumes; `envNames` are variables passed from the environment of apifirst.
   */
  async start(image: string, { caches = [], name }: { caches?: string[]; name?: string } = {}): Promise<Container> {
    const volumes = caches.flatMap((dir) => ['-v', `${cacheVolume(dir)}:${dir}`]);
    const created = await this.exec(
      'docker',
      ['create', ...(name ? ['--name', name] : []), '--add-host', 'host.docker.internal:host-gateway', ...volumes, '--entrypoint', 'sh', image, '-c', 'tail -f /dev/null'],
      { env: this.env },
    );
    if (created.status !== 0) {
      const detail = lastLine(created.stderr);
      const login = /denied|unauthorized|authentication required/i.test(created.stderr) ? '. The ci-cd images are in GitHub Packages: docker login ghcr.io with a token that can read the packages of eagerminds' : '';
      fail(`Cannot create a container of ${image}: ${detail}${login}`);
    }
    const id = created.stdout.trim().split('\n').at(-1) ?? '';
    const container = new Container(this.exec, this.env, id);
    const started = await this.exec('docker', ['start', id], { env: this.env });
    if (started.status !== 0) {
      await container.remove();
      fail(`Cannot start a container of ${image}: ${lastLine(started.stderr)}`);
    }
    return container;
  }
}

export class Container {
  constructor(
    private readonly exec: Exec,
    private readonly env: NodeJS.ProcessEnv,
    readonly id: string,
  ) {}

  /** Runs a shell script in the container; `env` values are passed by name, never on the command line. */
  run(script: string, { workdir, env = {}, onOutput }: { workdir?: string; env?: Record<string, string>; onOutput?: (chunk: Buffer) => void } = {}): Promise<ExecResult> {
    const names = Object.keys(env).flatMap((name) => ['-e', name]);
    return this.exec('docker', ['exec', ...(workdir ? ['-w', workdir] : []), ...names, this.id, 'sh', '-c', script], { env: { ...this.env, ...env }, ...(onOutput ? { onOutput } : {}) });
  }

  /** Copies a file or the contents of a directory of this machine to a path of the container. */
  async copyIn(source: string, destination: string, { contents = false } = {}): Promise<void> {
    const parent = contents ? destination : destination.replace(/\/[^/]+\/?$/, '') || '/';
    await this.mustRun(`mkdir -p '${parent.replace(/'/g, "'\\''")}'`);
    const result = await this.exec('docker', ['cp', contents ? `${source}/.` : source, `${this.id}:${destination}`], { env: this.env });
    if (result.status !== 0) fail(`Cannot copy ${source} into the container: ${lastLine(result.stderr)}`);
  }

  /** Copies a file or the contents of a directory of the container to this machine. */
  async copyOut(source: string, destination: string, { contents = false } = {}): Promise<void> {
    const result = await this.exec('docker', ['cp', contents ? `${this.id}:${source}/.` : `${this.id}:${source}`, destination], { env: this.env });
    if (result.status !== 0) fail(`Cannot copy ${source} out of the container: ${lastLine(result.stderr)}`);
  }

  async remove(): Promise<void> {
    await this.exec('docker', ['rm', '-f', this.id], { env: this.env });
  }

  private async mustRun(script: string): Promise<void> {
    const result = await this.run(script);
    if (result.status !== 0) fail(`The container could not run "${script}": ${lastLine(result.stderr || result.stdout)}`);
  }
}

function lastLine(text: string): string {
  return text.trim().split('\n').filter(Boolean).at(-1) ?? 'no output';
}
