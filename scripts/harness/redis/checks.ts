/**
 * The Redis harness's checks: our own RESP client against a server the environment names. They
 * cover connect and HELLO, every RESP3 type, bytes, SCAN, Stop, and the command facts. The SSH
 * tunnel is covered by `tests/integration/providers/redis/client/redisTunnel.integration.test.ts`, and the scan in
 * `run-harness.sh` checks that the binary holds no credential.
 *
 *   HARNESS_REDIS_HOST             default 127.0.0.1
 *   HARNESS_REDIS_PORT             default 26380 (the fixture's Redis 8)
 *   HARNESS_REDIS_TLS_PORT         the server's TLS port; with HARNESS_REDIS_CA the TLS checks run
 *   HARNESS_REDIS_SERVER_NAME      the name the certificate names; default localhost
 *   HARNESS_REDIS_USER             required: the fixture's admin, `monghoul_admin`
 *   HARNESS_REDIS_PASSWORD         required: its password
 *   HARNESS_REDIS_READER_USER      required: the fixture's reader, `monghoul_reader`
 *   HARNESS_REDIS_READER_PASSWORD  required: its password
 *   HARNESS_REDIS_CA               the fixture CA; HARNESS_REDIS_OTHER_CA a CA that signed nothing
 *   HARNESS_REDIS_CLIENT_CERT      with HARNESS_REDIS_CLIENT_KEY: a client certificate for a server that asks
 *   HARNESS_REDIS_NEED_MODULE      1: the server must have the JSON module (Redis 8, Valkey 8), so the
 *                                  module check fails where it would skip
 *   HARNESS_REDIS_REQUIRED         1: a server that does not answer fails the run; else it skips
 *
 * The binary holds no default password. The checks print no password. A write uses keys of its
 * own in database 2 and removes them, so the seed never changes. The server needs the fixture's
 * seed (`tests/fixtures/redis/seed.redis`) and its DEBUG command.
 */
import { readFileSync } from 'node:fs';
import {
  RedisConnection,
  type RedisEndpoint
} from '../../../src/sidecar/providers/redis/client/redisConnection';
import {
  RedisConnectionError,
  RedisServerError
} from '../../../src/sidecar/providers/redis/client/redisErrors';
import {
  type RedisReply,
  replyText
} from '../../../src/sidecar/providers/redis/client/redisReplies';

export type Check = (group: string, name: string, body: () => Promise<unknown>) => Promise<void>;

/**
 * The `DEBUG PROTOCOL` types the RESP3 check asks for, one a RESP3 kind; `attrib` and `push`
 * follow them. The recorder and the reply server read this list, so the three cannot drift.
 */
export const RESP3_TYPES = [
  'string',
  'integer',
  'double',
  'bignum',
  'null',
  'array',
  'set',
  'map',
  'verbatim',
  'true'
] as const;

interface Settings {
  readonly admin: RedisEndpoint;
  readonly reader: RedisEndpoint;
  readonly tls: RedisEndpoint | null;
  readonly otherCa: RedisEndpoint | null;
}

function settingsOf(env: Record<string, string | undefined>): Settings | string {
  const user = env['HARNESS_REDIS_USER'];
  const password = env['HARNESS_REDIS_PASSWORD'];
  const readerUser = env['HARNESS_REDIS_READER_USER'];
  const readerPassword = env['HARNESS_REDIS_READER_PASSWORD'];
  if (!user || !password || !readerUser || !readerPassword) {
    return 'HARNESS_REDIS_USER, HARNESS_REDIS_PASSWORD, HARNESS_REDIS_READER_USER and HARNESS_REDIS_READER_PASSWORD are not all set';
  }
  const host = env['HARNESS_REDIS_HOST'] ?? '127.0.0.1';
  const admin: RedisEndpoint = {
    dialHost: host,
    port: Number(env['HARNESS_REDIS_PORT'] ?? 26380),
    serverName: env['HARNESS_REDIS_SERVER_NAME'] ?? 'localhost',
    tls: null,
    username: user,
    password
  };
  const ca = env['HARNESS_REDIS_CA'];
  const tlsPort = env['HARNESS_REDIS_TLS_PORT'];
  const read = (path: string | undefined) => (path ? readFileSync(path, 'utf8') : null);
  const tlsOf = (caPath: string): RedisEndpoint => ({
    ...admin,
    port: Number(tlsPort),
    tls: {
      caPem: read(caPath),
      certPem: read(env['HARNESS_REDIS_CLIENT_CERT']),
      keyPem: read(env['HARNESS_REDIS_CLIENT_KEY'])
    }
  });
  const otherCa = env['HARNESS_REDIS_OTHER_CA'];
  return {
    admin,
    reader: { ...admin, username: readerUser, password: readerPassword },
    tls: ca && tlsPort ? tlsOf(ca) : null,
    otherCa: ca && tlsPort && otherCa ? tlsOf(otherCa) : null
  };
}

const OPEN = { connectTimeoutMs: 5000 };

/** The bytes of a reply. */
const bytesOf = (reply: RedisReply | undefined): Buffer =>
  reply && 'bytes' in reply ? Buffer.from(reply.bytes) : Buffer.alloc(0);

function expect(ok: boolean, message: string): void {
  if (!ok) throw new Error(message);
}

/** Whether the server lists a client of this ID. */
async function listed(connection: RedisConnection, id: string): Promise<boolean> {
  const list = replyText(await connection.call(['CLIENT', 'LIST', 'ID', id]));
  return list.includes(`id=${id} `);
}

/** A promise's outcome, as a word and a message, never a throw. */
async function outcomeOf(promise: Promise<RedisReply>): Promise<{ kind: string; text: string }> {
  try {
    const reply = await promise;
    return { kind: reply.kind, text: replyText(reply) };
  } catch (error) {
    return {
      kind: error instanceof RedisConnectionError ? `closed:${error.failure}` : 'thrown',
      text: error instanceof Error ? error.message : String(error)
    };
  }
}

/** Connect, HELLO, a wrong password, and TLS. */
async function connectChecks(
  check: Check,
  admin: RedisConnection,
  settings: Settings,
  runId: string
): Promise<void> {
  await check(
    'connect',
    'HELLO 3 with an ACL user names the server, its version and its mode',
    async () => {
      expect(admin.protocol === 3, `protocol ${admin.protocol}`);
      const { server, version, mode } = admin.hello;
      expect(Boolean(server && version) && mode === 'standalone', JSON.stringify(admin.hello));
      return { server, version, mode };
    }
  );
  await check(
    'connect',
    'a wrong password is WRONGPASS, and the error holds no secret',
    async () => {
      const secret = `harness-wrong-${runId}`;
      try {
        await RedisConnection.open({ ...settings.reader, password: secret }, OPEN);
      } catch (error) {
        expect(error instanceof RedisServerError && error.prefix === 'WRONGPASS', String(error));
        expect(!(error as Error).message.includes(secret), 'the error holds the password');
        return;
      }
      throw new Error('the login was taken');
    }
  );
  if (settings.tls) {
    await check('connect', 'TLS with the CA and the saved host as the server name', async () => {
      const tls = await RedisConnection.open(settings.tls as RedisEndpoint, OPEN);
      try {
        expect(replyText(await tls.call(['PING'])) === 'PONG', 'no PONG');
      } finally {
        tls.close();
      }
    });
  }
  if (settings.otherCa) {
    await check('connect', 'TLS with a CA that signed nothing is refused', async () => {
      try {
        (await RedisConnection.open(settings.otherCa as RedisEndpoint, OPEN)).close();
      } catch (error) {
        expect(error instanceof RedisConnectionError && error.failure === 'tls', String(error));
        return;
      }
      throw new Error('the connection was made');
    });
  }
}

/** Every RESP3 type, and bytes that are not text. */
async function replyChecks(check: Check, admin: RedisConnection, runId: string): Promise<void> {
  await check('resp3', 'every RESP3 type comes as its kind, numbers as text', async () => {
    const kinds: string[] = [];
    for (const type of RESP3_TYPES) {
      kinds.push((await admin.call(['DEBUG', 'PROTOCOL', type])).kind);
    }
    const want = 'bulk integer double bignum null array set map verbatim boolean';
    expect(kinds.join(' ') === want, kinds.join(' '));
    const big = await admin.call(['DEBUG', 'PROTOCOL', 'bignum']);
    expect(big.kind === 'bignum' && big.text.length > 30, JSON.stringify(big));
    const attributed = await admin.call(['DEBUG', 'PROTOCOL', 'attrib']);
    expect((attributed.attributes?.length ?? 0) === 1, 'no attribute');
    const afterPush = await admin.call(['DEBUG', 'PROTOCOL', 'push']);
    expect(afterPush.kind === 'bulk', `after a push: ${afterPush.kind}`);
  });

  await check(
    'bytes',
    'a key and a value with NUL, 0xff and invalid UTF-8 round-trip',
    async () => {
      await admin.call(['SELECT', '2']);
      const key = Buffer.concat([
        Buffer.from(`harness:${runId}:`),
        Buffer.from([0, 0xff, 0xc3, 0x28])
      ]);
      const value = Buffer.from([0xff, 0xfe, 0, 0x0d, 0x0a, 0x80]);
      try {
        await admin.call(['SET', key, value]);
        expect(bytesOf(await admin.call(['GET', key])).equals(value), 'GET changed the bytes');
        const scan = await admin.call([
          'SCAN',
          '0',
          'MATCH',
          `harness:${runId}:*`,
          'COUNT',
          '1000'
        ]);
        const keys = scan.kind === 'array' ? scan.items[1] : undefined;
        const found =
          keys?.kind === 'array' && keys.items.some((item) => bytesOf(item).equals(key));
        expect(found, 'SCAN MATCH did not find the key');
      } finally {
        await admin.call(['DEL', key]);
        await admin.call(['SELECT', '0']);
      }
    }
  );
}

/** SCAN over a prefix and over a module's type. */
async function scanChecks(
  check: Check,
  admin: RedisConnection,
  env: Record<string, string | undefined>
): Promise<void> {
  await check(
    'scan',
    'SCAN with MATCH, COUNT and TYPE walks a prefix; the cursor stays text',
    async () => {
      await admin.call(['SELECT', '1']);
      let cursor = '0';
      // SCAN may return a key twice, so the walk counts each key once.
      const found = new Set<string>();
      let calls = 0;
      do {
        const reply = await admin.call([
          'SCAN',
          cursor,
          'MATCH',
          'user:*',
          'COUNT',
          '1000',
          'TYPE',
          'string'
        ]);
        expect(
          reply.kind === 'array' && reply.items[0]?.kind === 'bulk',
          'the cursor is not a blob'
        );
        const items = reply.kind === 'array' ? reply.items : [];
        cursor = replyText(items[0] as RedisReply);
        const keys = items[1];
        if (keys?.kind === 'array') for (const key of keys.items) found.add(replyText(key));
        calls++;
      } while (cursor !== '0' && calls < 10_000);
      await admin.call(['SELECT', '0']);
      // The seed has exactly 20,000 user keys.
      expect(found.size === 20_000, `found ${found.size}`);
      return { found: found.size, calls };
    }
  );
  await check('scan', 'SCAN TYPE of a module type finds its keys', async () => {
    // A server with no JSON module answers JSON.TYPE with an unknown command; where the module
    // is required, that fails the check instead of passing a check that ran nothing.
    const probe = await admin.send(['JSON.TYPE', 'json:doc']);
    if (probe.kind === 'error') {
      expect(env['HARNESS_REDIS_NEED_MODULE'] !== '1', 'the server has no JSON module');
      return 'no JSON module';
    }
    const reply = await admin.call([
      'SCAN',
      '0',
      'MATCH',
      'json:*',
      'COUNT',
      '1000',
      'TYPE',
      'ReJSON-RL'
    ]);
    const keys = reply.kind === 'array' ? reply.items[1] : undefined;
    const names = keys?.kind === 'array' ? keys.items.map(replyText) : [];
    expect(names.includes('json:doc'), names.join(','));
    return 'json:doc';
  });
}

/** The ways to stop a run: a kill, an unblock, a closed socket, and a kill behind a slow command. */
async function stopChecks(
  check: Check,
  admin: RedisConnection,
  settings: Settings,
  runId: string
): Promise<void> {
  await check(
    'stop',
    'CLIENT KILL ID ends a blocked XREAD; CLIENT LIST shows it gone',
    async () => {
      const run = await RedisConnection.open(settings.admin, {
        ...OPEN,
        clientName: `harness-run-${runId}`
      });
      const id = replyText(await run.call(['CLIENT', 'ID']));
      await run.call(['SELECT', '2']);
      const blocked = outcomeOf(
        run.send(['XREAD', 'BLOCK', '0', 'STREAMS', `harness:${runId}:none`, '$'])
      );
      await Bun.sleep(100);
      const started = performance.now();
      const killed = replyText(await admin.call(['CLIENT', 'KILL', 'ID', id]));
      const outcome = await blocked;
      const ms = Math.round(performance.now() - started);
      expect(killed === '1', `CLIENT KILL answered ${killed}`);
      expect(outcome.kind.startsWith('closed'), JSON.stringify(outcome));
      expect(!(await listed(admin, id)), 'the client is still listed');
      return { killed, outcome: outcome.kind, ms };
    }
  );
  await check(
    'stop',
    'CLIENT UNBLOCK ERROR ends a blocked read with an error and keeps the connection',
    async () => {
      const run = await RedisConnection.open(settings.admin, OPEN);
      try {
        const id = replyText(await run.call(['CLIENT', 'ID']));
        await run.call(['SELECT', '2']);
        const blocked = outcomeOf(run.send(['BLPOP', `harness:${runId}:none`, '0']));
        await Bun.sleep(100);
        const unblocked = replyText(await admin.call(['CLIENT', 'UNBLOCK', id, 'ERROR']));
        const outcome = await blocked;
        expect(
          unblocked === '1' && outcome.kind === 'error',
          JSON.stringify({ unblocked, outcome })
        );
        expect(replyText(await run.call(['PING'])) === 'PONG', 'the connection did not go on');
        return { error: outcome.text.split(' ')[0] };
      } finally {
        run.close();
      }
    }
  );
  await check('stop', 'a closed socket alone ends a blocked read on the server', async () => {
    const run = await RedisConnection.open(settings.admin, OPEN);
    const id = replyText(await run.call(['CLIENT', 'ID']));
    await run.call(['SELECT', '2']);
    void outcomeOf(run.send(['BLPOP', `harness:${runId}:none`, '0']));
    await Bun.sleep(100);
    run.close();
    let gone = false;
    for (let i = 0; i < 50 && !gone; i++) {
      await Bun.sleep(20);
      gone = !(await listed(admin, id));
    }
    expect(gone, 'the server keeps the client');
  });
  await check('stop', 'a kill waits behind a slow command, which the server finishes', async () => {
    const run = await RedisConnection.open(settings.admin, OPEN);
    const id = replyText(await run.call(['CLIENT', 'ID']));
    await run.call(['SELECT', '2']);
    const marker = `harness:${runId}:after-sleep`;
    // A block that holds the server for 0.5 s, then writes: the kill cannot stop it once it
    // runs. (A Lua loop over TIME cannot measure it: a script sees one frozen time.)
    // MULTI and the queued commands answer at once; only EXEC waits for the block.
    await run.call(['MULTI']);
    await run.call(['DEBUG', 'SLEEP', '0.5']);
    await run.call(['SET', marker, '1']);
    const slow = outcomeOf(run.send(['EXEC']));
    await Bun.sleep(50);
    const started = performance.now();
    const killer = await RedisConnection.open(settings.admin, OPEN);
    const killed = replyText(await killer.call(['CLIENT', 'KILL', 'ID', id]));
    const ms = Math.round(performance.now() - started);
    const outcome = await slow;
    await killer.call(['SELECT', '2']);
    const written = replyText(await killer.call(['EXISTS', marker]));
    await killer.call(['DEL', marker]);
    killer.close();
    expect(killed === '1', `CLIENT KILL answered ${killed}`);
    // The kill waited for the 0.5 s block, and the block's write landed.
    expect(ms >= 300, `the kill answered after ${ms} ms`);
    expect(written === '1', 'the block did not finish');
    return { killMs: ms, outcome: outcome.kind, serverFinished: written === '1' };
  });
}

/** The command facts, and what the admin and the reader may read. */
async function commandChecks(
  check: Check,
  admin: RedisConnection,
  settings: Settings
): Promise<void> {
  await check('commands', 'COMMAND INFO, COMMAND DOCS and COMMAND GETKEYS answer', async () => {
    const infoReply = await admin.call(['COMMAND', 'INFO', 'GET', 'SET', 'XREAD']);
    expect(infoReply.kind === 'array' && infoReply.items.length === 3, 'COMMAND INFO');
    const docs = await admin.call(['COMMAND', 'DOCS']);
    const docsCount =
      docs.kind === 'map' ? docs.entries.length : docs.kind === 'array' ? docs.items.length / 2 : 0;
    const keys = await admin.call(['COMMAND', 'GETKEYS', 'SET', 'k1', 'v']);
    expect(keys.kind === 'array' && replyText(keys.items[0] as RedisReply) === 'k1', 'GETKEYS');
    const count = replyText(await admin.call(['COMMAND', 'COUNT']));
    return { commands: count, docs: docsCount };
  });
  await check('commands', 'CLIENT NO-TOUCH ON is taken on the browse connection', async () => {
    expect(replyText(await admin.call(['CLIENT', 'NO-TOUCH', 'ON'])) === 'OK', 'no OK');
    await admin.call(['CLIENT', 'NO-TOUCH', 'OFF']);
  });
  await check(
    'commands',
    'CONFIG GET databases: the admin reads it, the reader gets NOPERM',
    async () => {
      const config = await admin.call(['CONFIG', 'GET', 'databases']);
      const databases =
        config.kind === 'map'
          ? replyText(config.entries[0]?.[1] as RedisReply)
          : replyText((config as { items: RedisReply[] }).items[1] as RedisReply);
      const reader = await RedisConnection.open(settings.reader, OPEN);
      try {
        const refused = await reader.send(['CONFIG', 'GET', 'databases']);
        expect(
          refused.kind === 'error' && replyText(refused).startsWith('NOPERM'),
          replyText(refused)
        );
      } finally {
        reader.close();
      }
      return { databases };
    }
  );
}

export async function redisChecks(
  check: Check,
  info: (line: string) => void,
  env: Record<string, string | undefined> = process.env
): Promise<void> {
  const settings = settingsOf(env);
  if (typeof settings === 'string') {
    if (env['HARNESS_REDIS_REQUIRED'] === '1') {
      await check('setup', 'the environment names the server', async () => {
        throw new Error(settings);
      });
    } else info(`INFO skipped: ${settings}`);
    return;
  }
  let admin: RedisConnection;
  try {
    admin = await RedisConnection.open(settings.admin, { ...OPEN, clientName: 'harness-browse' });
  } catch (error) {
    if (env['HARNESS_REDIS_REQUIRED'] === '1') {
      await check('setup', 'the server answers', async () => {
        throw error;
      });
    } else info('INFO skipped: the server does not answer');
    return;
  }
  const runId = crypto.randomUUID().slice(0, 8);
  try {
    await connectChecks(check, admin, settings, runId);
    await replyChecks(check, admin, runId);
    await scanChecks(check, admin, env);
    await stopChecks(check, admin, settings, runId);
    await commandChecks(check, admin, settings);
  } finally {
    admin.close();
  }
}
