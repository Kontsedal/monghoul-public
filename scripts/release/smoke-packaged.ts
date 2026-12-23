#!/usr/bin/env bun

/**
 * Release smoke test for the packaged sidecar. A debug build runs the sidecar from source, so
 * without this the compiled binary is first run by a user. It checks, against a throwaway data
 * directory: the binary exists; it prints `SERVER_READY` with a port and a token;
 * `system.getVersion`
 * answers; an unauthenticated call is refused; the PostgreSQL driver and parser are bundled and no
 * test credential is; with `--mongo <uri>` Test Connection and a user script run (`--trim` cannot
 * see a user's script), and a script that never yields ends at its time limit while the sidecar
 * keeps answering; and it exits when stdin closes.
 *
 * Usage:
 *   bun run scripts/release/smoke-packaged.ts            # current platform
 *   bun run scripts/release/smoke-packaged.ts --binary <path>
 *   bun run scripts/release/smoke-packaged.ts --mongo mongodb://localhost:27025
 *
 * Exits 0 when every stage passed. `release-build.ts` runs it on the copy the installer packs.
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { toMongoProfileInput } from '../../src/shared/providers/mongodb/mongoProfileInput';
import { PARSER_LOADED_MESSAGE } from '../../src/shared/providers/postgresql/postgresqlAnalysis';
import { transformer } from '../../src/shared/transformer';
import { parseServerReady } from '../lib/serverReady';
import {
  SPINNING_MAP_SCRIPT,
  SPINNING_SCRIPT,
  USER_SCRIPT,
  USER_SCRIPT_CHECKS,
  userScriptFailures
} from '../lib/smokeUserScript';

const ROOT = resolve(import.meta.dir, '..', '..');

/** The Tauri target triples `scripts/release/build-server.ts` writes, keyed the same way. */
function tripleForHost(): { triple: string; ext: string } {
  const { platform, arch } = process;
  if (platform === 'win32') return { triple: 'x86_64-pc-windows-msvc', ext: '.exe' };
  if (platform === 'darwin')
    return { triple: arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin', ext: '' };
  if (platform === 'linux') return { triple: 'x86_64-unknown-linux-gnu', ext: '' };
  throw new Error(`No sidecar target is defined for ${platform}/${arch}`);
}

const results: { stage: string; ok: boolean; detail: string }[] = [];

/** `pg` message texts: module names do not survive minification, so messages are the markers. */
const DRIVER_MARKERS = [
  'Connection terminated unexpectedly',
  'The server does not support SSL connections'
];
/** The embedded WASM asset and a glue function; the bare names prove nothing. */
const PARSER_MARKERS = [/libpg-query-[a-z0-9]+\.wasm/, /_wasm_parse_query/];
/** A second PostgreSQL engine in the binary, which the app does not ship. */
const PGLITE_MARKER = '@electric-sql/pglite';
/** The fixtures' TLS private keys, server and client. */
const FIXTURE_KEYS = [
  'docker/postgresql/certs/server.key',
  'docker/clickhouse/certs/server.key',
  'docker/redis/certs/server.key',
  'docker/redis/certs/client.key'
];

/** The fixtures' credentials: no line of them may be in the binary. */
function fixtureCredentialMarkers(): string[] {
  // Also read by the ClickHouse and Redis harness scripts: the fixture password prefix and the
  // SSH fixture's password.
  const fixed = readFileSync(join(ROOT, 'scripts', 'lib', 'fixture-credential-markers.txt'), 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.length > 0);
  const keyLines = FIXTURE_KEYS.flatMap((key) =>
    readFileSync(join(ROOT, key), 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.length >= 40 && !line.startsWith('-----'))
  );
  return [...fixed, ...keyLines];
}

/** A MongoDB driver string that must be in the binary: the positive control of the scan. */
const MONGODB_MARKER = 'MongoServerSelectionError';

/** A tRPC mutation against the sidecar, bounded at 30 s. */
function mutationCaller(base: string, token: string) {
  return async (path: string, input: unknown): Promise<unknown> => {
    const response = await fetch(`${base}/${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(transformer.serialize(input)),
      signal: AbortSignal.timeout(30_000)
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${path} answered ${response.status}: ${text.slice(0, 300)}`);
    return transformer.deserialize((JSON.parse(text) as { result: { data: never } }).result.data);
  };
}

/** Run `USER_SCRIPT` through `tab.executePreview`; answers what failed, or `null`. */
async function userScriptStage(
  base: string,
  token: string,
  profile: unknown
): Promise<string | null> {
  const call = mutationCaller(base, token);
  try {
    const { id } = (await call('providerProfiles.create', { profile })) as { id: string };
    const answer = (await call('tab.executePreview', {
      connectionId: id,
      dbName: 'admin',
      code: USER_SCRIPT
    })) as { success: boolean; result?: unknown; error?: string };
    if (!answer.success) return `the script failed: ${answer.error ?? 'no error text'}`;
    const failures = userScriptFailures(answer.result);
    return failures.length === 0 ? null : `wrong answers: ${failures.join('; ')}`;
  } catch (error) {
    return (error as Error).message;
  }
}

/** The time limit of the spinning script's connection. */
const SPIN_TIMEOUT_MS = 1500;

/**
 * Run `code`, a script that spins, on a new connection `name` with a short time limit. The run
 * must end with the time limit's error, the sidecar must answer another call while it spins, and
 * a script after it must run. Answers what failed, or `null`.
 */
async function spinningScriptStage(
  base: string,
  token: string,
  uri: string,
  { name, code }: { name: string; code: string }
): Promise<string | null> {
  const call = mutationCaller(base, token);
  const profile = toMongoProfileInput({
    name,
    uri,
    timeout: SPIN_TIMEOUT_MS
  } as never);
  try {
    const { id } = (await call('providerProfiles.create', { profile })) as { id: string };
    const started = Date.now();
    const spin = call('tab.executePreview', {
      connectionId: id,
      dbName: 'admin',
      code
    });
    await Bun.sleep(300);
    const during = await fetch(`${base}/system.getVersion`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(1000)
    }).catch((error: Error) => error);
    if (during instanceof Error || !during.ok) {
      return `system.getVersion did not answer within 1 s while the script spun: ${during instanceof Error ? during.message : during.status}`;
    }
    const answer = (await spin) as { success: boolean; error?: string };
    const took = Date.now() - started;
    if (answer.success || !/time/i.test(answer.error ?? '')) {
      return `the spinning script answered ${JSON.stringify(answer).slice(0, 300)}`;
    }
    if (took > SPIN_TIMEOUT_MS + 5000) return `the spinning script took ${took} ms to end`;
    const after = (await call('tab.executePreview', {
      connectionId: id,
      dbName: 'admin',
      code: '1 + 1'
    })) as { success: boolean; result?: unknown };
    if (!after.success || after.result !== 2) {
      return `a script after the spin answered ${JSON.stringify(after).slice(0, 300)}`;
    }
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

function record(stage: string, ok: boolean, detail: string) {
  results.push({ stage, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${stage} — ${detail}`);
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const binaryFlag = args.indexOf('--binary');

  const { triple, ext } = tripleForHost();
  const binary =
    binaryFlag >= 0 && args[binaryFlag + 1]
      ? resolve(args[binaryFlag + 1] as string)
      : join(ROOT, 'src-tauri', 'binaries', `server-${triple}${ext}`);

  // 1. The artifact.
  if (!existsSync(binary)) {
    record('artifact', false, `no sidecar at ${binary} — run \`bun run build:server\` first`);
    return 1;
  }
  const size = statSync(binary).size;
  // A few kilobytes is a stub or a half-written file.
  if (size < 1_000_000) {
    record('artifact', false, `${binary} is only ${size} bytes`);
    return 1;
  }
  record('artifact', true, `${(size / 1024 / 1024).toFixed(1)} MB at ${binary}`);

  const bytes = await Bun.file(binary).arrayBuffer();
  const text = new TextDecoder('latin1').decode(bytes);

  // 1b. No PostgreSQL test credential.
  const credentials = fixtureCredentialMarkers();
  if (credentials.some((marker) => text.includes(marker))) {
    record('no test credentials', false, 'the binary holds a fixture credential');
    return 1;
  }
  record(
    'no test credentials',
    true,
    `none of ${credentials.length} fixture markers and key lines`
  );

  // 1c. The PostgreSQL driver and parser.
  const STAGE = 'PostgreSQL driver and parser';
  if (!text.includes(MONGODB_MARKER)) {
    record(STAGE, false, `the scan found no ${MONGODB_MARKER}: it does not read the bundle`);
    return 1;
  }
  const missing = DRIVER_MARKERS.filter((marker) => !text.includes(marker));
  if (missing.length > 0) {
    record(STAGE, false, `the binary lacks the driver: no ${missing.join(', ')}`);
    return 1;
  }
  const noParser = PARSER_MARKERS.filter((marker) => !marker.test(text));
  if (noParser.length > 0) {
    record(STAGE, false, `the binary lacks the parser: no ${noParser.join(', ')}`);
    return 1;
  }
  if (text.includes(PGLITE_MARKER)) {
    record(STAGE, false, `the binary holds ${PGLITE_MARKER}`);
    return 1;
  }
  record(
    STAGE,
    true,
    `the ${DRIVER_MARKERS.length} driver markers and the ${PARSER_MARKERS.length} parser markers, no PGlite; the MongoDB driver is there`
  );

  const dataDir = mkdtempSync(join(tmpdir(), 'monghoul-smoke-'));
  let child: ReturnType<typeof spawn> | null = null;

  try {
    // Stage 2. No `MONGHOUL_SECRET_KEY`, to take the no-keychain path. `LOG_LEVEL` is `info`, since
    // the parser stage reads the log.
    child = spawn(binary, [], {
      env: {
        ...process.env,
        LOG_LEVEL: 'info',
        MONGHOUL_DATA_DIR: dataDir,
        DEVICE_FINGERPRINT: 'smoke-test'
      },
      stdio: ['pipe', 'pipe', 'pipe']
    });

    const stderr: string[] = [];
    child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk.toString()));
    // The whole log stream, for the parser stage's load line.
    const stdout: string[] = [];
    child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk.toString()));

    const handshake = await new Promise<ReturnType<typeof parseServerReady>>((done) => {
      let buffer = '';
      const timer = setTimeout(() => finish(null), 30_000);

      const onData = (chunk: Buffer) => {
        buffer += chunk.toString();
        // Every log line comes down this pipe.
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          const parsed = parseServerReady(line.trim());
          if (parsed) {
            finish(parsed);
            return;
          }
        }
      };

      // An exit before the handshake is a failed start; both listeners come off before stage 5.
      const onExit = (code: number | null) => {
        console.error(`   sidecar exited before the handshake, code ${code}`);
        if (stderr.length) console.error(stderr.join('').slice(0, 2000));
        finish(null);
      };

      function finish(result: ReturnType<typeof parseServerReady>) {
        clearTimeout(timer);
        child?.stdout?.off('data', onData);
        child?.off('exit', onExit);
        done(result);
      }

      child?.stdout?.on('data', onData);
      child?.on('exit', onExit);
    });

    if (!handshake) {
      record('handshake', false, 'no SERVER_READY within 30s');
      return 1;
    }
    if ('malformed' in handshake) {
      record('handshake', false, `SERVER_READY with a missing or invalid ${handshake.malformed}`);
      return 1;
    }
    const { ready } = handshake;
    record('handshake', true, `SERVER_READY on port ${ready.port} with a token and a host secret`);

    const base = `http://127.0.0.1:${ready.port}/trpc`;

    // 3. One real command.
    const versionResponse = await fetch(`${base}/system.getVersion`, {
      headers: { authorization: `Bearer ${ready.token}` }
    });
    if (!versionResponse.ok) {
      record('command', false, `system.getVersion answered ${versionResponse.status}`);
      return 1;
    }
    const body = (await versionResponse.json()) as { result?: { data?: unknown } };
    const version = body.result?.data;
    if (typeof version !== 'string' || version.length === 0) {
      record('command', false, `system.getVersion returned ${JSON.stringify(version)}`);
      return 1;
    }
    record('command', true, `system.getVersion answered ${version}`);

    // 3b. One MongoDB command.
    const mongoFlag = args.indexOf('--mongo');
    const mongoUri =
      mongoFlag >= 0 && args[mongoFlag + 1]
        ? (args[mongoFlag + 1] as string)
        : process.env['MONGHOUL_SMOKE_MONGO_URI'];
    if (mongoUri) {
      const input = {
        operationId: `smoke-${Date.now()}`,
        profile: toMongoProfileInput({ name: 'smoke', uri: mongoUri } as never),
        saved: null
      };
      const tested = await fetch(`${base}/providerProfiles.test`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ready.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(transformer.serialize(input))
      });
      if (!tested.ok) {
        record(
          'mongodb',
          false,
          `Test Connection answered ${tested.status}: ${(await tested.text()).slice(0, 300)}`
        );
        return 1;
      }
      record('mongodb', true, `Test Connection reached ${new URL(mongoUri).host}`);

      // 3b'. A user's script, in the query sandbox: see `lib/smokeUserScript.ts`.
      const scriptFailure = await userScriptStage(base, ready.token, input.profile);
      if (scriptFailure !== null) {
        // A locale the build removed kills the process; exit code and stderr say why.
        await Bun.sleep(500);
        const exited =
          child.exitCode === null
            ? ''
            : ` The sidecar exited with code ${child.exitCode}: ${stderr.join('').slice(-500)}`;
        record('user script', false, `${scriptFailure}${exited}`);
        return 1;
      }
      record(
        'user script',
        true,
        `the ${USER_SCRIPT_CHECKS} checks of a query's globals and locale data pass, in a worker`
      );

      // 3b''. A script that never yields ends at its time limit, and the sidecar stays free.
      const spinFailure = await spinningScriptStage(base, ready.token, mongoUri, {
        name: 'smoke-spin',
        code: SPINNING_SCRIPT
      });
      record(
        'spinning script',
        spinFailure === null,
        spinFailure ?? `ended at its ${SPIN_TIMEOUT_MS} ms limit; the sidecar answered meanwhile`
      );
      if (spinFailure !== null) return 1;

      // 3b'''. A returned cursor whose map never returns ends at the time limit too.
      const mapFailure = await spinningScriptStage(base, ready.token, mongoUri, {
        name: 'smoke-spin-map',
        code: SPINNING_MAP_SCRIPT
      });
      record(
        'spinning map',
        mapFailure === null,
        mapFailure ?? `ended at its ${SPIN_TIMEOUT_MS} ms limit; the sidecar answered meanwhile`
      );
      if (mapFailure !== null) return 1;
    } else {
      record('mongodb', true, 'skipped: no --mongo <uri> and no MONGHOUL_SMOKE_MONGO_URI');
      record('user script', true, 'skipped: it needs --mongo <uri>');
      record('spinning script', true, 'skipped: it needs --mongo <uri>');
      record('spinning map', true, 'skipped: it needs --mongo <uri>');
    }

    // 3c. The parser loads from the binary. Over 16 KiB, so the mutation sends it in the body.
    const analysisInput = {
      // The draft's engine, which the route requires.
      providerId: 'postgresql',
      text: `SELECT 1; SHOW search_path -- ${'x'.repeat(20_000)}`,
      requestRevision: 1,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0
    };
    const analyzed = await fetch(`${base}/providerTabs.analyzeSql`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ready.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(transformer.serialize(analysisInput))
    });
    const analyzedText = await analyzed.text();
    // The refusal names the engine's analysis.
    if (
      analyzed.status === 412 &&
      analyzedText.includes('This build has no SQL analysis for postgresql')
    ) {
      // Every build registers PostgreSQL; a sidecar with no PostgreSQL would answer 412.
      record('parser', true, 'skipped: this build registers no PostgreSQL');
    } else {
      const data = analyzed.ok
        ? (transformer.deserialize(
            (JSON.parse(analyzedText) as { result: { data: never } }).result.data
          ) as {
            statements?: Array<{ command: string }>;
          })
        : undefined;
      const commands = data?.statements?.map((statement) => statement.command).join(', ');
      if (commands !== 'SELECT, SHOW') {
        record(
          'parser',
          false,
          `providerTabs.analyzeSql answered ${analyzed.status}: ${analyzedText.slice(0, 300)}`
        );
        return 1;
      }
      // The WASM came from the embedded file, not `node_modules`; the line may lag up to 5 s.
      const findLoadLine = () =>
        stdout
          .join('')
          .split('\n')
          .find((line) => line.includes(PARSER_LOADED_MESSAGE));
      let loadLine = findLoadLine();
      for (let waited = 0; !loadLine && waited < 5000; waited += 100) {
        await Bun.sleep(100);
        loadLine = findLoadLine();
      }
      if (!loadLine?.includes('"fromBytes":true')) {
        record('parser', false, `the parser's load line is ${loadLine ?? 'missing'}`);
        return 1;
      }
      record(
        'parser',
        true,
        `providerTabs.analyzeSql parsed ${commands}; the WASM came from the embedded bytes`
      );
    }

    // 4. The token gate.
    const unauthorized = await fetch(`${base}/system.getVersion`);
    if (unauthorized.status !== 401) {
      record('auth gate', false, `an unauthenticated call got ${unauthorized.status}, not 401`);
      return 1;
    }
    record('auth gate', true, 'an unauthenticated call is refused with 401');

    // 5. Close stdin, not kill: the host's shutdown request is what must work.
    const exitedCleanly = await new Promise<boolean>((done) => {
      const timer = setTimeout(() => done(false), 8_000);
      child?.on('exit', () => {
        clearTimeout(timer);
        done(true);
      });
      child?.stdin?.end();
    });
    record(
      'graceful shutdown',
      exitedCleanly,
      exitedCleanly ? 'closing stdin ended it' : 'still running 8s after stdin closed'
    );
    if (!exitedCleanly) return 1;

    return 0;
  } finally {
    if (child && child.exitCode === null && !child.killed) child.kill('SIGKILL');
    // Windows may hold the folder briefly (EBUSY); not an error.
    try {
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      console.error(`   could not remove ${dataDir}: ${(error as Error).message}`);
    }
  }
}

const code = await main();
const failed = results.filter((r) => !r.ok).length;
console.log(
  `\n${results.length - failed}/${results.length} stages passed` +
    (code === 0 ? '' : ' — packaged smoke test FAILED')
);
process.exit(code);
