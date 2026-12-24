import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SqliteConfig } from '@shared/providers/sqlite/sqliteConfig';
import { CONNECTION_CANCELLED } from '@sidecar/providers/mongodb/client/connectionPool';
import { StaleProfileRevisionError } from '@sidecar/providers/providerUnavailable';
import { SqliteContexts, type SqliteTarget } from '@sidecar/providers/sqlite/host/sqliteContexts';
import {
  SqliteHostEnded,
  SqliteHostProcess
} from '@sidecar/providers/sqlite/host/sqliteHostProcess';
import type { SqliteQueryAnswer } from '@sidecar/providers/sqlite/host/sqliteHostProtocol';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The SQLite host processes of a profile generation: a lease reuses an idle host, four are in use
 * at most and the fifth waits, a killed host is replaced, a delete kills the hosts in use, an edit
 * ends the old generation, an idle generation ends, and a refused open gives its permit back. Real
 * host processes from the source entry.
 */

const ENTRY = resolve(REPO_ROOT, 'src/sidecar/index.ts');
let dir = '';
let file = '';
const contexts: SqliteContexts[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-contexts-'));
  file = join(dir, 'pool.db');
  const db = new Database(file, { create: true });
  db.run('CREATE TABLE t (n INTEGER)');
  db.close();
});
afterEach(async () => {
  for (const pool of contexts.splice(0)) await pool.closeAll();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const config = (over: Partial<SqliteConfig> = {}): SqliteConfig => ({
  version: 1,
  path: file,
  queryTimeoutMs: 30_000,
  resultCap: 1000,
  accessMode: 'read-write',
  ...over
});

const target = (revision = 1, over: Partial<SqliteConfig> = {}): SqliteTarget => ({
  connectionId: 'c1',
  revision,
  config: config(over),
  password: undefined,
  sshPassword: undefined
});

function pool(options: ConstructorParameters<typeof SqliteContexts>[0] = {}) {
  const created = new SqliteContexts({ entry: () => ENTRY, ...options });
  contexts.push(created);
  return created;
}

const LONG =
  'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c';

describe('SqliteContexts', () => {
  it('a lease opens a host and a second lease reuses it; the root goes online', async () => {
    const status: [string, boolean][] = [];
    const contexts = pool({ onStatus: (id, open) => status.push([id, open]) });
    const first = await contexts.lease(target());
    const answer = await first.host.request<SqliteQueryAnswer>({
      op: 'query',
      sql: 'SELECT 1 AS one',
      params: [],
      cap: 10
    });
    expect(answer.rows).toEqual([[{ kind: 'integer', text: '1' }]]);
    first.release();
    const second = await contexts.lease(target());
    expect(second.host).toBe(first.host);
    second.release();
    expect(contexts.hostCount('c1')).toBe(1);
    expect(status).toEqual([['c1', true]]);
    expect(contexts.openIds()).toEqual(['c1']);
  }, 30_000);

  it('four hosts are in use at most; the fifth waits for a release and takes its host', async () => {
    const contexts = pool();
    const leases = await Promise.all([1, 2, 3, 4].map(() => contexts.lease(target())));
    expect(new Set(leases.map((lease) => lease.host)).size).toBe(4);
    let fifthDone = false;
    const fifth = contexts.lease(target()).then((lease) => {
      fifthDone = true;
      return lease;
    });
    await Bun.sleep(200);
    expect(fifthDone).toBe(false);
    expect(contexts.inFlight('c1')).toBe(4);
    leases[0]?.release();
    const taken = await fifth;
    expect(taken.host).toBe(leases[0]?.host as never);
    for (const lease of [...leases.slice(1), taken]) lease.release();
  }, 30_000);

  it('a waiter that stops leaves the queue', async () => {
    const contexts = pool({ hostsPerProfile: 1 });
    const held = await contexts.lease(target());
    const stop = new AbortController();
    const waiting = contexts.lease(target(), stop.signal);
    stop.abort(new Error('stopped'));
    expect((await rejection<Error>(waiting)).message).toBe('stopped');
    held.release();
    // The permit is free again: the next lease does not wait.
    const next = await contexts.lease(target());
    next.release();
  }, 30_000);

  it('release(true) kills the host, and the next lease starts a new one', async () => {
    const contexts = pool();
    const lease = await contexts.lease(target());
    const running = lease.host.request({ op: 'query', sql: LONG, params: [], cap: 1 });
    await Bun.sleep(200);
    lease.release(true);
    const ended = await rejection<SqliteHostEnded>(running);
    expect(ended).toBeInstanceOf(SqliteHostEnded);
    expect(contexts.hostCount('c1')).toBe(0);
    const next = await contexts.lease(target());
    expect(next.host).not.toBe(lease.host);
    next.release();
  }, 30_000);

  it('a delete kills the hosts in use, rejects the waiters and refuses new leases', async () => {
    const contexts = pool({ hostsPerProfile: 1 });
    const lease = await contexts.lease(target());
    // Each refusal is caught at once, so neither waits unhandled.
    const running = rejection<SqliteHostEnded>(
      lease.host.request({ op: 'query', sql: LONG, params: [], cap: 1 })
    );
    const waiting = rejection<Error>(contexts.lease(target()));
    await Bun.sleep(200);
    contexts.refuse('c1');
    await contexts.close('c1');
    expect(await running).toBeInstanceOf(SqliteHostEnded);
    expect((await waiting).message).toBe(CONNECTION_CANCELLED);
    lease.release();
    expect(await rejection(contexts.lease(target()))).toBeInstanceOf(StaleProfileRevisionError);
  }, 30_000);

  it('a delete or an edit during a host start ends that host', async () => {
    const started: SqliteHostProcess[] = [];
    const start = SqliteHostProcess.start;
    SqliteHostProcess.start = (entry: string, execPath?: string) => {
      const host = start.call(SqliteHostProcess, entry, execPath);
      started.push(host);
      return host;
    };
    try {
      const deleted = pool();
      const leasing = rejection(deleted.lease(target()));
      await Bun.sleep(5);
      deleted.refuse('c1');
      expect(await leasing).toBeInstanceOf(StaleProfileRevisionError);
      const edited = pool();
      const old = rejection(edited.lease({ ...target(1), connectionId: 'c2' }));
      await Bun.sleep(5);
      edited.raiseFloor('c2', 2);
      expect(await old).toBeInstanceOf(StaleProfileRevisionError);
      await Promise.all(started.map((host) => host.ended));
      expect(started.length).toBe(2);
      expect(started.filter((host) => host.alive)).toEqual([]);
    } finally {
      SqliteHostProcess.start = start;
      for (const host of started) host.kill();
    }
  }, 30_000);

  it('an edit ends the old generation: an old caller is refused, its host ends at release', async () => {
    const contexts = pool();
    const old = await contexts.lease(target(1));
    contexts.raiseFloor('c1', 2);
    await contexts.close('c1', 2);
    // The caller of revision 1 finishes; its host is killed when it comes back.
    old.release();
    await old.host.ended;
    expect(old.host.alive).toBe(false);
    expect(await rejection(contexts.lease(target(1)))).toBeInstanceOf(StaleProfileRevisionError);
    const fresh = await contexts.lease(target(2, { accessMode: 'read-only' }));
    expect(fresh.host).not.toBe(old.host);
    fresh.release();
  }, 30_000);

  it('a generation idle past its time ends: its hosts go and the root goes offline', async () => {
    const status: boolean[] = [];
    const contexts = pool({ idleMs: 150, onStatus: (_id, open) => status.push(open) });
    const lease = await contexts.lease(target());
    lease.release();
    expect(contexts.hostCount('c1')).toBe(1);
    await Bun.sleep(400);
    expect(contexts.hostCount('c1')).toBe(0);
    expect(status).toEqual([true, false]);
    expect(contexts.openIds()).toEqual([]);
  }, 30_000);

  it('a refused open gives its permit back with the user words', async () => {
    const contexts = pool({ hostsPerProfile: 1 });
    const missing = await rejection<Error>(
      contexts.lease(target(1, { path: join(dir, 'missing.db') }))
    );
    expect(missing.message).toBe(
      'The file does not exist. Choose the file again, or create a new one.'
    );
    expect(contexts.inFlight('c1')).toBe(0);
  }, 30_000);
});
