/**
 * The parts of a test fixture's control that every engine's fixture shares: the seed hash, the
 * compose arguments, the held-port check and the owner check. `postgresFixtureControl.ts` and
 * `clickhouseFixtureControl.ts` give them their files and names.
 *
 * - One fixture per machine: the containers and ports are fixed. `up` and `down` refuse to act on
 *   a fixture that another checkout started, because compose would recreate or remove it under
 *   that checkout's running suites.
 * - The seed hash: compose does not see a change to a seed file, so `up` passes their SHA-256 to
 *   the servers. A changed file changes the value, compose recreates the servers, and the fixture
 *   case compares the server's value with the files.
 * - A held port: a bind on 127.0.0.1 alone misses a listener on 0.0.0.0, `::` or `::1` on Windows
 *   and macOS. So the check also connects to 127.0.0.1 and ::1, and binds 0.0.0.0. The bind on
 *   0.0.0.0 sees a listener on a LAN address on Linux and Windows, but not on macOS: there a
 *   wildcard bind with SO_REUSEADDR, which libuv always sets, succeeds beside it. So the check
 *   also connects to each address of the machine's own interfaces.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/** The SHA-256 of the seed files, in order, with their line ends made LF. */
export function seedShaOf(root: string, files: string[]): string {
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n'));
    hash.update('\0');
  }
  return hash.digest('hex');
}

/** The `docker compose` arguments for `up` or `down`. `down` removes the project's volumes. */
export function composeArgsOf(file: string, command: 'up' | 'down'): string[] {
  const base = ['docker', 'compose', '-f', file];
  return command === 'up'
    ? [...base, 'up', '-d', '--build', '--wait']
    : [...base, 'down', '-v', '--remove-orphans'];
}

function canConnect(port: number, host: string): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ port, host });
    const settle = (open: boolean) => {
      socket.destroy();
      done(open);
    };
    socket.setTimeout(500);
    socket.once('connect', () => settle(true));
    socket.once('timeout', () => settle(false));
    socket.once('error', () => settle(false));
  });
}

function canBind(port: number, host: string): Promise<boolean> {
  return new Promise((done) => {
    const server = createServer();
    server.once('error', () => done(false));
    server.listen({ port, host, exclusive: true }, () => server.close(() => done(true)));
  });
}

/**
 * The machine's own non-loopback addresses. An IPv6 link-local address is left out, because a
 * connect to it needs a scope ID.
 */
function interfaceAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .filter((entry) => !entry.internal && !entry.address.toLowerCase().startsWith('fe80:'))
    .map((entry) => entry.address);
}

/** Whether a process listens on `port` on loopback, on every address or on a LAN address. */
export async function portHeld(port: number): Promise<boolean> {
  // At once, not one after another: a connect to a free port can wait its whole 500 ms timeout,
  // and a machine has several addresses.
  const hosts = ['127.0.0.1', '::1', ...interfaceAddresses()];
  const connected = await Promise.all(hosts.map((host) => canConnect(port, host)));
  if (connected.some(Boolean)) return true;
  return !(await canBind(port, '127.0.0.1')) || !(await canBind(port, '0.0.0.0'));
}

/** The running containers of a compose project and the checkout that started each one. */
export async function projectOwners(project: string): Promise<Map<string, string>> {
  const proc = Bun.spawn(
    [
      'docker',
      'ps',
      '--filter',
      `label=com.docker.compose.project=${project}`,
      '--format',
      '{{.Names}}\t{{.Label "com.docker.compose.project.working_dir"}}'
    ],
    { stdout: 'pipe', stderr: 'ignore' }
  );
  const text = await new Response(proc.stdout).text();
  await proc.exited;
  const owners = new Map<string, string>();
  for (const line of text.split(/\r?\n/).filter(Boolean)) {
    const [name, dir] = line.split('\t');
    if (name) owners.set(name, dir ?? '');
  }
  return owners;
}

/** Whether two paths name the same folder (case and separators aside, for Windows). */
export function sameFolder(a: string, b: string): boolean {
  const norm = (path: string) => resolve(path).replaceAll('\\', '/').toLowerCase();
  return norm(a) === norm(b);
}

/** The other checkout that runs the fixture, or null. */
export function foreignOwner(owners: Map<string, string>, root: string): string | null {
  for (const dir of owners.values()) if (!sameFolder(dir, root)) return dir;
  return null;
}

/** What `up` and `down` need to know about one engine's fixture. */
export interface FixtureSpec {
  /** The engine's name in the messages, such as "PostgreSQL". */
  readonly engine: string;
  readonly composeFile: string;
  readonly project: string;
  /** The fixture's containers and the loopback ports each one publishes. */
  readonly containers: Record<string, readonly number[]>;
  /** The environment variable that carries the seed hash, and its files. */
  readonly seedEnv: string;
  readonly seedFiles: string[];
  /** The `package.json` script that stops the fixture, for the held-port message. */
  readonly downScript: string;
}

async function run(
  root: string,
  args: string[],
  env: Record<string, string> = {}
): Promise<number> {
  const proc = Bun.spawn(args, {
    cwd: root,
    env: { ...process.env, ...env },
    stdout: 'inherit',
    stderr: 'inherit'
  });
  return proc.exited;
}

/** The command line of `scripts/<engine>-fixture.ts up|down`. Answers the exit code. */
export async function fixtureCommand(
  spec: FixtureSpec,
  root: string,
  command: string | undefined,
  usage: string
): Promise<number> {
  if (command !== 'up' && command !== 'down') {
    console.error(usage);
    return 2;
  }
  const owners = await projectOwners(spec.project);
  // Compose labels each container with the folder of its compose file, not the checkout's root.
  const other = foreignOwner(owners, join(root, dirname(spec.composeFile)));
  if (other) {
    console.error(
      `The ${spec.engine} fixture runs from another checkout (${other}). Use it as it is, or stop it from there.`
    );
    return 1;
  }
  if (command === 'down') return run(root, composeArgsOf(spec.composeFile, 'down'));
  const taken: string[] = [];
  for (const [container, ports] of Object.entries(spec.containers)) {
    if (owners.has(container)) continue;
    for (const port of ports) if (await portHeld(port)) taken.push(String(port));
  }
  if (taken.length > 0) {
    const ports = taken.length === 1 ? `port ${taken[0]}` : `ports ${taken.join(', ')}`;
    console.error(
      `The ${spec.engine} fixture needs loopback ${ports}, and another process holds it. Stop that process, or run bun run ${spec.downScript} if an old fixture holds it.`
    );
    return 1;
  }
  return run(root, composeArgsOf(spec.composeFile, 'up'), {
    [spec.seedEnv]: seedShaOf(root, spec.seedFiles)
  });
}
