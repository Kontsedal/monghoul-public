import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { nativeConfig, WorkerTargets } from '@sidecar/dataTransfer/workerTargets';
import {
  applyStoredPassword,
  clearSessionPassword,
  setSessionPassword
} from '@sidecar/providers/profile/sessionPasswords';
import { StaleProfileRevisionError } from '@sidecar/providers/providerUnavailable';
import { rejection } from '@tests/helpers/rejection';

/**
 * The worker target: the driver options and the credentials as data, no secret in the URI, the
 * configuration the job read, and a stop that reaches the open.
 */

const base = {
  id: 'p1',
  name: 'p1',
  configRevision: 4
};
const config = (connection: ConnectionData) =>
  nativeConfig(connection, applyStoredPassword(connection));

afterEach(() => clearSessionPassword('p1'));

describe('nativeConfig', () => {
  it('a form-mode SCRAM profile: the password in `auth`, none in the URI', async () => {
    const native = await config({
      ...base,
      uri: 'mongodb://db.example:27017/?authSource=admin',
      authMethod: 'scram-sha-256',
      username: 'alice',
      password: 's3cret',
      authSource: 'admin',
      timeout: 9000
    } as ConnectionData);
    expect(native.uri).not.toContain('s3cret');
    expect(native.options).toMatchObject({
      auth: { username: 'alice', password: 's3cret' },
      authMechanism: 'SCRAM-SHA-256',
      serverSelectionTimeoutMS: 9000,
      directConnection: true
    });
    // A worker keeps no socket timeout, as in v1: a long count or index build must not fail at
    // the profile's timeout.
    expect(native.options['socketTimeoutMS']).toBeUndefined();
  });

  it('a URI-mode profile: the userinfo password and the option secrets leave the URI', async () => {
    const native = await config({
      ...base,
      uri: 'mongodb://alice@db.example:27017/?proxyHost=proxy.example&tlsCertificateKeyFile=/k.pem',
      password: 'p@ss:word',
      proxyPassword: 'proxy-secret',
      tlsCertificateKeyFilePassword: 'key-secret'
    } as ConnectionData);
    for (const secret of ['p%40ss', 'p@ss', 'proxy-secret', 'key-secret']) {
      expect(native.uri).not.toContain(secret);
    }
    expect(native.uri).toBe(
      'mongodb://db.example:27017/?proxyHost=proxy.example&tlsCertificateKeyFile=/k.pem'
    );
    expect(native.options).toMatchObject({
      auth: { username: 'alice', password: 'p@ss:word' },
      proxyPassword: 'proxy-secret',
      tlsCertificateKeyFilePassword: 'key-secret'
    });
  });

  it('an encoded username reaches `auth` decoded', async () => {
    const native = await config({
      ...base,
      uri: 'mongodb://us%40er%3Ax@db.example:27017',
      password: 'pw'
    } as ConnectionData);
    expect(native.options['auth']).toEqual({ username: 'us@er:x', password: 'pw' });
  });

  it('a session-only password reaches `auth`', async () => {
    setSessionPassword('p1', 'typed-this-session');
    const native = await config({
      ...base,
      uri: 'mongodb://alice@db.example:27017',
      savePassword: false
    } as ConnectionData);
    expect(native.options['auth']).toEqual({ username: 'alice', password: 'typed-this-session' });
    expect(native.uri).toBe('mongodb://db.example:27017');
  });

  it('the CA file, the replica set and the read preference reach the worker', async () => {
    const ca = join(mkdtempSync(join(tmpdir(), 'worker-ca-')), 'ca.pem');
    writeFileSync(ca, '-----BEGIN CERTIFICATE-----\n');
    const native = await config({
      ...base,
      uri: 'mongodb://a.example:27017,b.example:27017',
      sslConfig: { enabled: true, caCertificatePath: ca },
      connectionType: 'replica-set',
      replicaSetName: 'rs0',
      readPreference: 'secondaryPreferred'
    } as ConnectionData);
    expect(native.options).toMatchObject({
      tls: true,
      tlsCAFile: ca,
      replicaSet: 'rs0',
      readPreference: 'secondaryPreferred'
    });
    expect(native.options['directConnection']).toBeUndefined();
  });

  it('is plain data: a structured clone keeps it whole', async () => {
    const native = await config({
      ...base,
      uri: 'mongodb://alice@db.example:27017',
      password: 'pw'
    } as ConnectionData);
    expect(structuredClone(native)).toEqual(native);
  });
});

describe('WorkerTargets', () => {
  const connection = { ...base, uri: 'mongodb://db.example:27017' } as ConnectionData;

  function setup(opts: {
    stale?: 'before' | 'after';
    resolve?: (signal: AbortSignal) => Promise<void>;
  }) {
    const calls: string[] = [];
    let asserted = 0;
    const targets = new WorkerTargets({
      factory: {
        resolveUri: async (_connection, signal) => {
          calls.push('resolve');
          await opts.resolve?.(signal as AbortSignal);
          return { uri: 'mongodb://127.0.0.1:40001', close: async () => void calls.push('close') };
        }
      },
      assertCurrent: () => {
        asserted++;
        if (
          (opts.stale === 'before' && asserted === 1) ||
          (opts.stale === 'after' && asserted === 2)
        ) {
          throw new StaleProfileRevisionError('p1');
        }
      }
    });
    return { targets, calls };
  }

  it('builds the target for the revision the job read', async () => {
    const { targets } = setup({});
    const { target } = await targets.open(connection, new AbortController().signal);
    expect([target.providerId, target.connectionId, target.configRevision]).toEqual([
      'mongodb',
      'p1',
      4
    ]);
    expect(target.nativeConfig.uri).toBe('mongodb://127.0.0.1:40001');
  });

  it('refuses a stale configuration before the tunnel, and closes it when the edit lands during it', async () => {
    const before = setup({ stale: 'before' });
    const first = await rejection(before.targets.open(connection, new AbortController().signal));
    expect([first instanceof StaleProfileRevisionError, before.calls]).toEqual([true, []]);
    const after = setup({ stale: 'after' });
    const second = await rejection(after.targets.open(connection, new AbortController().signal));
    expect([second instanceof StaleProfileRevisionError, after.calls]).toEqual([
      true,
      ['resolve', 'close']
    ]);
  });
});

/**
 * No worker log holds a secret. A source check: in the worker files and in `workerTargets.ts`, no
 * log or print call, no message to the sidecar and no error text names the target, its URI, its
 * options or a secret. A worker's message and its error text reach the operation row and the
 * sidecar log, and its `console` output reaches the app log.
 */

const WORKER_SOURCES = (() => {
  const dir = join(process.cwd(), 'src/sidecar/dataTransfer/workers');
  const files = readdirSync(dir)
    .map((name) => join(dir, name))
    .filter((path) => statSync(path).isFile() && path.endsWith('.ts'));
  return [...files, join(process.cwd(), 'src/sidecar/dataTransfer/workerTargets.ts')];
})();

/**
 * `text` with its comments removed and the text of its string literals removed. A template
 * literal keeps each `${}` expression in brackets, because the expression is code.
 */
function codeOnly(text: string): string {
  let out = '';
  let at = 0;
  function scan(stopAtBrace: boolean): void {
    let depth = 0;
    while (at < text.length) {
      const c = text[at]!;
      const next = text[at + 1];
      if (c === '/' && next === '/') {
        while (at < text.length && text[at] !== '\n') at += 1;
      } else if (c === '/' && next === '*') {
        const end = text.indexOf('*/', at + 2);
        at = end === -1 ? text.length : end + 2;
      } else if (c === "'" || c === '"') {
        at += 1;
        while (at < text.length && text[at] !== c) at += text[at] === '\\' ? 2 : 1;
        at += 1;
        out += `${c}${c}`;
      } else if (c === '`') {
        at += 1;
        out += '`';
        while (at < text.length && text[at] !== '`') {
          if (text[at] === '\\') at += 2;
          else if (text[at] === '$' && text[at + 1] === '{') {
            at += 2;
            out += '(';
            scan(true);
            out += ')';
          } else at += 1;
        }
        at += 1;
        out += '`';
      } else {
        if (stopAtBrace && c === '{') depth += 1;
        if (stopAtBrace && c === '}') {
          if (depth === 0) {
            at += 1;
            return;
          }
          depth -= 1;
        }
        out += c;
        at += 1;
      }
    }
  }
  scan(false);
  return out;
}

/** The argument text of each call whose callee matches `callee`, a pattern that ends at `(`. */
function callArgs(code: string, callee: RegExp): string[] {
  const found: string[] = [];
  for (const match of code.matchAll(callee)) {
    let at = (match.index ?? 0) + match[0].length;
    const start = at;
    let depth = 1;
    while (at < code.length && depth > 0) {
      if (code[at] === '(') depth += 1;
      if (code[at] === ')') depth -= 1;
      at += 1;
    }
    found.push(code.slice(start, at - 1));
  }
  return found;
}

/** A log or print call: `console`, the logger, a write to stdout or stderr. */
const LOG_CALLS = [
  /\b(?:console|logger|log)\s*\.\s*\w+\s*\(/g,
  /\bprocess\s*\.\s*(?:stdout|stderr)\s*\.\s*write\s*\(/g,
  /\b(?:print|printf|debuglog)\s*\(/g
];
/** A message to the sidecar, and an error, whose text the sidecar logs and stores. */
const MESSAGE_CALLS = [/\b(?:sendProgress|sendSuccess|sendError|postMessage)\s*\(/g];
const ERROR_CALLS = [/\bnew\s+\w*Error\s*\(/g];

/**
 * A name that holds the target, its URI, its driver options or a secret. `data` alone, or spread,
 * is the whole worker payload, the target included. `data.options` holds the options of the job,
 * which hold no secret.
 */
const SECRET_NAME =
  /\b(?:target|nativeConfig|uri|dialed|withoutPassword|password|proxyPassword|tlsCertificateKeyFilePassword|auth|aws|secrets?|secretAccessKey|sessionToken|credentials|workerData)\b|(?<![\w$]\s*\.\s*|[\w$])data\b(?!\s*\.)|(?<!data\.)\boptions\b/;

/** Each call of `callees` in `text` whose arguments name a secret, as `call(args)`. */
function secretCalls(text: string, callees: RegExp[]): string[] {
  const code = codeOnly(text);
  return callees.flatMap((callee) =>
    callArgs(code, callee)
      .filter((args) => SECRET_NAME.test(args))
      .map((args) => args.replace(/\s+/g, ' ').trim())
  );
}

describe('no worker log holds the target, its URI or a secret', () => {
  const rel = (path: string) => path.slice(process.cwd().length + 1).replaceAll('\\', '/');

  it('no log, print, message or error text in a worker file names the target, the URI or a secret', () => {
    const leaks = WORKER_SOURCES.flatMap((path) =>
      secretCalls(readFileSync(path, 'utf8'), [...LOG_CALLS, ...MESSAGE_CALLS, ...ERROR_CALLS]).map(
        (call) => `${rel(path)}: ${call}`
      )
    );
    expect(leaks).toEqual([]);
    // The scan reads real calls: the workers send messages and throw errors.
    const calls = WORKER_SOURCES.flatMap((path) => {
      const code = codeOnly(readFileSync(path, 'utf8'));
      return [...MESSAGE_CALLS, ...ERROR_CALLS].flatMap((callee) => callArgs(code, callee));
    });
    expect(calls.length).toBeGreaterThan(20);
  });

  it('the scanner finds a secret in each call form and not in a comment or a string', () => {
    const all = [...LOG_CALLS, ...MESSAGE_CALLS, ...ERROR_CALLS];
    const finds = (text: string) => secretCalls(text, all).length > 0;
    expect(finds('console.log(data.target);')).toBe(true);
    expect(finds('logger.info({ uri }, "opened");')).toBe(true);
    expect(finds('logger.debug({ nativeConfig: data.target.nativeConfig });')).toBe(true);
    expect(finds('process.stderr.write(`${target.nativeConfig.uri}\\n`);')).toBe(true);
    expect(finds('workerUtils.sendError(`failed on ${options.auth.password}`);')).toBe(true);
    expect(finds('workerUtils.sendProgress(5, JSON.stringify(data));')).toBe(true);
    expect(finds('parentPort.postMessage({ type: "x", ...data });')).toBe(true);
    expect(finds('throw new Error(`cannot open ${dialed}`);')).toBe(true);
    expect(finds('throw new TypeError(`bad key ${aws.secretAccessKey}`);')).toBe(true);
    expect(finds('// console.log(data.target);')).toBe(false);
    expect(finds('/* logger.info({ uri }) */')).toBe(false);
    expect(finds('workerUtils.sendProgress(5, "Reading the target uri and password");')).toBe(
      false
    );
    expect(finds('throw new Error(`Invalid filter JSON: ${data.options.filter}`);')).toBe(false);
    expect(finds('workerUtils.sendError(error.message, error.stack);')).toBe(false);
    expect(finds('const uri = target.nativeConfig.uri;')).toBe(false);
  });
});
