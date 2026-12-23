/**
 * Docker containers that one test file starts and removes for itself: a server set up in a way the
 * shared fixture is not, such as PostgreSQL with pg_stat_statements preloaded or a ClickHouse
 * cluster of two replicas.
 *
 * - Each name has a random suffix, and each published port is one the system gave as free, so
 *   two runs on one Docker never meet.
 * - The ID of each container and network is recorded as soon as Docker answers it, so `removeAll`
 *   removes those and nothing else, also after a start that failed half way.
 * - Every container and network carries the label `monghoul-test-private`, and the label
 *   `monghoul-test-owner` with the host and the process ID of the run that made it. A run that
 *   was killed leaves its own behind; `sweepStale` removes the ones whose owner process has ended
 *   on this host. Age alone never removes one: a paused or long run keeps its
 *   servers. A process ID that the system gave again keeps the old ones, which
 *   errs on the side of the run.
 * - Every Docker call has a time limit.
 */
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { hostname } from 'node:os';

/** The longest one Docker call may take. */
const DOCKER_CALL_MS = 120_000;

/** The label of every container and network of this helper. */
export const PRIVATE_LABEL = 'monghoul-test-private';

/** The label that names the run that made a container or a network: `<host>:<process ID>`. */
export const OWNER_LABEL = 'monghoul-test-owner';

/** Whether a process runs on this host: `kill(pid, 0)` sends nothing and fails for no process. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process is there, and this user may not signal it.
    return (error as { code?: unknown }).code === 'EPERM';
  }
}

/** Where a sweep runs, and how it asks whether a process is there. */
export interface SweepHost {
  host: string;
  pid: number;
  alive: (pid: number) => boolean;
}

const THIS_HOST: SweepHost = { host: hostname(), pid: process.pid, alive: processAlive };

/** A port the system gives as free on loopback now. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/** One Docker call: its arguments and its time limit; it answers the output's text. */
export type DockerRun = (args: string[], timeout?: number) => string;

const runDocker: DockerRun = (args, timeout = DOCKER_CALL_MS) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout
  }).trim();

export interface ContainerSpec {
  image: string;
  /** The container's host name in its network, and the start of its name. */
  name: string;
  network?: string;
  env?: Readonly<Record<string, string>>;
  /** `host port -> container port`, published on loopback. */
  ports?: Readonly<Record<number, number>>;
  tmpfs?: readonly string[];
  /** Files to copy in before the start: `container path -> host path`. */
  files?: Readonly<Record<string, string>>;
  extraArgs?: readonly string[];
  /** The arguments after the image: the server's own options. */
  command?: readonly string[];
}

/** The containers and networks of one test file. */
export class PrivateContainers {
  readonly #containers: string[] = [];
  readonly #networks: string[] = [];
  readonly #docker: DockerRun;
  readonly #host: SweepHost;
  /** The suffix of every name this file makes. */
  readonly suffix = crypto.randomUUID().slice(0, 8);

  constructor(docker: DockerRun = runDocker, host: SweepHost = THIS_HOST) {
    this.#docker = docker;
    this.#host = host;
  }

  /** The labels of everything this file makes: the helper's, and its owner. */
  #labels(): string[] {
    return [
      '--label',
      PRIVATE_LABEL,
      '--label',
      `${OWNER_LABEL}=${this.#host.host}:${this.#host.pid}`
    ];
  }

  /** A network of this file; its name ends with the suffix. */
  network(prefix: string): string {
    const name = `${prefix}-${this.suffix}`;
    this.#networks.push(this.#docker(['network', 'create', ...this.#labels(), name]));
    return name;
  }

  /** Creates, fills and starts one container. Its name is `<name>-<suffix>`. */
  start(spec: ContainerSpec): string {
    const name = `${spec.name}-${this.suffix}`;
    const args = ['create', '--name', name, '--hostname', name, ...this.#labels()];
    if (spec.network) args.push('--network', spec.network);
    for (const [key, value] of Object.entries(spec.env ?? {})) args.push('-e', `${key}=${value}`);
    for (const [host, inner] of Object.entries(spec.ports ?? {})) {
      args.push('-p', `127.0.0.1:${host}:${inner}`);
    }
    for (const path of spec.tmpfs ?? []) args.push('--tmpfs', path);
    args.push(...(spec.extraArgs ?? []), spec.image, ...(spec.command ?? []));
    this.#containers.push(this.#docker(args));
    for (const [inner, host] of Object.entries(spec.files ?? {})) {
      this.#docker(['cp', host, `${name}:${inner}`]);
    }
    this.#docker(['start', name]);
    return name;
  }

  /** Runs a command in a container of this file, with a time limit. */
  exec(name: string, args: string[], timeout = 30_000): string {
    return this.#docker(['exec', name, ...args], timeout);
  }

  /** Stops a container of this file: a replica that goes down. */
  stop(name: string): void {
    this.#docker(['stop', '--time', '1', name], 60_000);
  }

  /** Removes the containers and networks this file made, and nothing else. */
  removeAll(): void {
    for (const id of this.#containers.splice(0)) {
      try {
        this.#docker(['rm', '-f', id], 60_000);
      } catch {
        // Gone already.
      }
    }
    for (const id of this.#networks.splice(0)) {
      try {
        this.#docker(['network', 'rm', id], 60_000);
      } catch {
        // Gone already.
      }
    }
  }

  /**
   * Removes the labelled containers and networks whose owner process has ended on this host: what a
   * killed run left. One with no owner label, an owner on another host, or an owner that still runs
   * stays, whatever its age.
   */
  sweepStale(): string[] {
    const removed: string[] = [];
    const stale = (kind: 'container' | 'network') => {
      const list =
        kind === 'container'
          ? ['ps', '-a', '-q', '--filter', `label=${PRIVATE_LABEL}`]
          : ['network', 'ls', '-q', '--filter', `label=${PRIVATE_LABEL}`];
      const ids = this.#docker(list).split(/\s+/).filter(Boolean);
      if (ids.length === 0) return [];
      const inspect = kind === 'container' ? ['inspect'] : ['network', 'inspect'];
      const labels = kind === 'container' ? '.Config.Labels' : '.Labels';
      const format = `{{.Id}} {{index ${labels} "${OWNER_LABEL}"}}`;
      return this.#docker([...inspect, '--format', format, ...ids])
        .split('\n')
        .map((line) => line.trim().split(' '))
        .filter(([, owner]) => this.#ownerEnded(owner ?? ''))
        .map(([id]) => id as string);
    };
    try {
      for (const id of stale('container')) {
        this.#docker(['rm', '-f', id], 60_000);
        removed.push(id);
      }
      for (const id of stale('network')) {
        this.#docker(['network', 'rm', id], 60_000);
        removed.push(id);
      }
    } catch {
      // A sweep that fails leaves the old ones for the next run.
    }
    return removed;
  }

  /** Whether an owner label names a process of this host that has ended. */
  #ownerEnded(owner: string): boolean {
    const at = owner.lastIndexOf(':');
    if (at <= 0) return false;
    const pid = Number(owner.slice(at + 1));
    if (owner.slice(0, at) !== this.#host.host || !Number.isInteger(pid) || pid <= 0) return false;
    return pid !== this.#host.pid && !this.#host.alive(pid);
  }
}

/** Calls `check` until it answers, at most `limitMs`; the last error when it never does. */
export async function waitUntil(check: () => Promise<unknown>, limitMs = 90_000): Promise<void> {
  const deadline = Date.now() + limitMs;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await Bun.sleep(500);
    }
  }
}
