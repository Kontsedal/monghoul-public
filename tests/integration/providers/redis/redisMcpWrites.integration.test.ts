import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { REDIS_REVIEW_LABELS } from '@shared/providers/redis/redisWriteReview';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import { REDIS_OVERRIDE_NOT_TICKED_TEXT } from '@sidecar/providers/redis/assistant/redisApprovals';
import {
  REDIS_EDIT_MADE_DESTRUCTIVE_TEXT,
  REDIS_NOT_CHECKED_HINT
} from '@sidecar/providers/redis/assistant/redisAssistantWrite';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import { type RedisReply, replyText } from '@sidecar/providers/redis/client/redisReplies';
import { callTool, newOperationId } from '@tests/helpers/app/mcpV2';
import { rejection } from '@tests/helpers/rejection';
import {
  RD_FIXTURE_USERS,
  RD_SERVER_NAMES,
  RD_SERVERS,
  type RdFixtureServer,
  type RdFixtureUser,
  rdEndpoint,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { type RedisLossyProxy, startRedisProxy } from '@tests/helpers/servers/redisLossyProxy';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * An assistant's Redis writes through MCP on each fixture server: a plain write under `allow` runs
 * and its receipt answers; a destructive write and a write on a protected profile open a review
 * that runs on Approve; an edit is classified again; a read-only profile refuses with no card; a
 * lost reply is unknown and never sent again; and an ID of an earlier runtime answers from the
 * receipt. Also: the refusal list before any command, an allowlist that keeps db 8 out, NOPERM of
 * the scoped user, the set-other-type card from a real TYPE read, a DEL card edited to an LTRIM,
 * an unknown outcome through a review, a retry after a restart and a profile edit, and JSON.SET.
 * Every key lives in database 8 under the prefix `mcpw:` and goes after each case. Run with
 * `bun run test:redis`.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';
const DB = 8;

type Client = Awaited<ReturnType<TestApp['connectMCP']>>;

let app: TestApp;
const opened: RedisConnection[] = [];
const proxies: RedisLossyProxy[] = [];
beforeEach(async () => {
  app = await createTestApp(`rd-mcpw-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  await app.cleanup();
  for (const proxy of proxies.splice(0)) await proxy.close();
});
afterAll(() => {
  for (const connection of opened) connection.close();
});

/** A direct admin connection on database 8, for the checks and the cleanup. */
async function admin(server: RdFixtureServer): Promise<RedisConnection> {
  const connection = await RedisConnection.open(rdEndpoint(server, 'admin'), {
    connectTimeoutMs: 5000,
    clientName: 'monghoul-test'
  });
  await connection.call(['SELECT', String(DB)]);
  opened.push(connection);
  return connection;
}

const text = (reply: RedisReply) => (reply.kind === 'null' ? null : replyText(reply));

function profile(
  port: number,
  options: {
    readOnly?: boolean;
    protect?: boolean;
    on?: string;
    noPassword?: boolean;
    user?: RdFixtureUser;
    queryTimeoutMs?: number;
  } = {}
): RedisProfileInput {
  const user = RD_FIXTURE_USERS[options.user ?? 'admin'];
  return {
    providerId: 'redis',
    name: `MCP writes ${Math.random().toString(36).slice(2, 8)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: { enabled: options.protect === true },
    savePassword: options.noPassword !== true,
    config: {
      version: 1,
      host: options.on ?? host,
      port,
      database: 0,
      username: user.user ?? '',
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: options.queryTimeoutMs ?? 30_000,
      accessMode: options.readOnly ? 'read-only' : 'read-write',
      keySeparator: ':',
      scanCount: 500,
      databaseFilter: 'with-keys'
    },
    secrets: {
      password: options.noPassword
        ? { action: 'clear' }
        : { action: 'set', value: user.password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
}

const allow = () =>
  app.caller.mcp.updateSettings({
    toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
  });

/** The arguments of one `query_execute` call on database 8, headless. */
async function argsOf(mcp: Client, connectionId: string, code: string) {
  return {
    operationId: await newOperationId(mcp),
    connectionId,
    request: {
      version: 1,
      providerId: 'redis',
      kind: 'command',
      database: String(DB),
      text: code
    },
    presentation: { mode: 'headless' }
  };
}

/** The digest a review binds, and the one the receipt keeps, of a text on database 8. */
async function digestOf(connectionId: string, code: string) {
  const { configRevision } = await app.caller.providerProfiles.get({ connectionId });
  return writeConfirmationDigest({ connectionId, configRevision, database: String(DB), code });
}

/** `operation_get` until the operation completes (at most 5 seconds). */
async function settled(mcp: Client, operationId: string): Promise<Record<string, unknown>> {
  let done: Record<string, unknown> = {};
  for (let poll = 0; poll < 50; poll++) {
    done = (await callTool(mcp, 'operation_get', { operationId })).json;
    if (done['state'] === 'completed') break;
    await Bun.sleep(100);
  }
  return done;
}

/** A call that opens a review: the answer, the card and the console it opened. */
async function review(mcp: Client, connectionId: string, code: string) {
  // The call answers at once rather than wait for the user.
  const args = { ...(await argsOf(mcp, connectionId, code)), waitMs: 0 };
  const answer = await callTool(mcp, 'query_execute', args);
  expect(answer.json, code).toMatchObject({ state: 'review-required' });
  const approval = (await app.caller.mcp.listPendingApprovals()).find(
    (each) => each.operationId === args.operationId
  );
  if (!approval) throw new Error(`no review of ${code}`);
  const tabId = answer.json.tabId as string;
  /** Approve the console's text as it is now, at its revision. */
  const approve = async (overrideWriteProtection = false, revision = 1, now = code) =>
    app.caller.providerApprovals.approveAndExecute({
      tabId,
      approvalId: approval.id,
      operationId: args.operationId,
      expectedDigest: await digestOf(connectionId, now),
      overrideWriteProtection,
      expectedRequestRevision: revision
    });
  return { args, approval, tabId, approve };
}

describe.skipIf(!up)("an assistant's Redis writes through MCP", () => {
  for (const server of RD_SERVER_NAMES) {
    describe(server, () => {
      let raw: RedisConnection;
      let prefix: string;
      const key = (name: string) => `${prefix}${name}`;
      const create = async (options: Parameters<typeof profile>[1] = {}, port?: number) =>
        (
          await app.caller.providerProfiles.create({
            profile: profile(port ?? RD_SERVERS[server].port, options)
          })
        ).id;
      /** A loopback proxy in front of this server. */
      const proxyOf = async (options: Parameters<typeof startRedisProxy>[1] = {}) => {
        const proxy = await startRedisProxy({ host, port: RD_SERVERS[server].port }, options);
        proxies.push(proxy);
        return proxy;
      };
      const get = async (name: string) => text(await raw.call(['GET', key(name)]));

      beforeAll(async () => {
        raw = await admin(server);
        expect(text(await raw.call(['DBSIZE']))).toBe('0');
      });
      beforeEach(() => {
        prefix = `mcpw:${Math.random().toString(36).slice(2, 8)}:`;
      });
      afterEach(async () => {
        let cursor = '0';
        do {
          const page = await raw.call(['SCAN', cursor, 'MATCH', 'mcpw:*', 'COUNT', '1000']);
          if (page.kind !== 'array') break;
          cursor = text(page.items[0] ?? { kind: 'null' }) ?? '0';
          const keys = page.items[1]?.kind === 'array' ? page.items[1].items : [];
          const names = keys.map((one) => text(one) ?? '');
          if (names.length > 0) await raw.call(['UNLINK', ...names]);
        } while (cursor !== '0');
      });
      afterAll(async () => {
        expect(text(await raw.call(['DBSIZE']))).toBe('0');
      });

      it('a plain write under allow runs, and its receipt answers operation_get', async () => {
        const connectionId = await create();
        await allow();
        const mcp = await app.connectMCP();
        const args = await argsOf(mcp, connectionId, `SET ${key('a')} 1`);
        const answer = await callTool(mcp, 'query_execute', args);
        expect(answer.json).toMatchObject({ state: 'completed', outcome: 'success' });
        expect(await app.caller.mcp.listPendingApprovals()).toEqual([]);
        expect(await get('a')).toBe('1');
        expect(app.runtime.writeReceipts.get(args.operationId)).toMatchObject({
          phase: 'committed',
          requesterId: 'mcp',
          modifiedByUser: false,
          submittedDigest: await digestOf(connectionId, args.request.text)
        });
        // The kept outcome goes, as after five minutes; the receipt still answers.
        app.runtime.queryRunCoordinator.forgetResults({ connectionId });
        const state = await callTool(mcp, 'operation_get', { operationId: args.operationId });
        expect(state.json).toMatchObject({
          state: 'completed',
          outcome: 'success',
          review: { modifiedByUser: false }
        });
      });

      it('a destructive write under allow opens a review and runs once on Approve', async () => {
        const connectionId = await create();
        await allow();
        await raw.call(['SET', key('a'), '1']);
        await raw.call(['SET', key('b'), '2']);
        const mcp = await app.connectMCP();
        const held = await review(mcp, connectionId, `DEL ${key('a')} ${key('b')}`);
        expect(held.approval).toMatchObject({
          risk: 'destructive',
          destructiveHints: ['DEL or UNLINK of more than one key'],
          // The card names the engine, so its hints show as sentences.
          argsPreview: { code: `DEL ${key('a')} ${key('b')}`, providerId: 'redis' }
        });
        expect(await app.workspaceRepo.getTab(held.tabId)).toMatchObject({ origin: 'mcp' });
        expect(text(await raw.call(['EXISTS', key('a'), key('b')]))).toBe('2');
        const operationId = held.args.operationId;
        expect(await held.approve()).toEqual({ state: 'accepted', operationId });
        // The executor runs an unreviewed destructive write never: the claim's run is reviewed.
        // An unedited Approve is not the user's edit: the stored text is the assistant's, and
        // the run keeps its digest.
        expect(await settled(mcp, operationId)).toMatchObject({
          state: 'completed',
          outcome: 'success',
          review: {
            modifiedByUser: false,
            executedDigest: await digestOf(connectionId, held.args.request.text)
          }
        });
        expect(app.runtime.writeReceipts.get(operationId)?.modifiedByUser).toBe(false);
        expect(text(await raw.call(['EXISTS', key('a'), key('b')]))).toBe('0');
        // A second Approve answers the first run.
        expect(await held.approve()).toEqual({ state: 'accepted', operationId });
        expect(app.runtime.writeReceipts.get(operationId)?.phase).toBe('committed');
      });

      it('an edit of a read card to a plain write runs as edited; to a destructive one it is refused', async () => {
        const connectionId = await create();
        await raw.call(['SET', key('a'), '1']);
        const mcp = await app.connectMCP();
        // Under the default policy a read asks.
        const read = await review(mcp, connectionId, `GET ${key('a')}`);
        const edit = `SET ${key('a')} 2`;
        await app.caller.redisTabs.saveConsole({
          tabId: read.tabId,
          expectedRequestRevision: 1,
          text: edit
        });
        const operationId = read.args.operationId;
        expect(await read.approve(false, 2, edit)).toEqual({ state: 'accepted', operationId });
        const done = await settled(mcp, operationId);
        expect(done).toMatchObject({
          state: 'completed',
          outcome: 'success',
          review: {
            modifiedByUser: true,
            submittedDigest: await digestOf(connectionId, `GET ${key('a')}`)
          }
        });
        expect(done['review']).not.toHaveProperty('executedDigest');
        expect(await get('a')).toBe('2');
        expect(app.runtime.writeReceipts.get(operationId)).toMatchObject({
          phase: 'committed',
          modifiedByUser: true
        });

        // A read card does not cover a DEL of two keys: refused, and the review stays.
        await raw.call(['SET', key('b'), '1']);
        const other = await review(mcp, connectionId, `GET ${key('b')}`);
        const del = `DEL ${key('a')} ${key('b')}`;
        await app.caller.redisTabs.saveConsole({
          tabId: other.tabId,
          expectedRequestRevision: 1,
          text: del
        });
        const refused = await rejection(other.approve(false, 2, del));
        expect((refused as { code?: string }).code).toBe('BAD_REQUEST');
        expect(refused.message).toBe(REDIS_EDIT_MADE_DESTRUCTIVE_TEXT);
        expect((await app.caller.mcp.listPendingApprovals()).map((each) => each.id)).toEqual([
          other.approval.id
        ]);
        expect(text(await raw.call(['EXISTS', key('a'), key('b')]))).toBe('2');
        await app.caller.mcp.resolveApproval({
          approvalId: other.approval.id,
          decision: 'rejected'
        });
        const after = await callTool(mcp, 'operation_get', { operationId: other.args.operationId });
        expect(after.text).toContain('REVIEW_REJECTED');
      });

      it('a protected profile refuses Approve with no tick and runs with it', async () => {
        const connectionId = await create({ protect: true });
        await allow();
        const mcp = await app.connectMCP();
        // Under allow a write to a protected connection still asks; the card shows no value.
        const held = await review(mcp, connectionId, `SET ${key('p')} PLANTED-VALUE-8`);
        expect(held.approval).toMatchObject({
          risk: 'write',
          writeProtection: { target: String(DB), scope: 'database' },
          argsPreview: { code: `SET ${key('p')} <15 bytes>` }
        });
        const trail = JSON.stringify([
          held.approval,
          app.sqlite.query('SELECT args_summary, args_full FROM mcp_activity').all()
        ]);
        expect(trail).not.toContain('PLANTED-VALUE-8');
        const refused = await rejection(held.approve(false));
        expect((refused as { code?: string }).code).toBe('FORBIDDEN');
        expect(refused.message).toBe(REDIS_OVERRIDE_NOT_TICKED_TEXT);
        expect(await app.caller.mcp.listPendingApprovals()).toHaveLength(1);
        expect(text(await raw.call(['EXISTS', key('p')]))).toBe('0');
        const operationId = held.args.operationId;
        expect(await held.approve(true)).toEqual({ state: 'accepted', operationId });
        expect(await settled(mcp, operationId)).toMatchObject({
          state: 'completed',
          outcome: 'success'
        });
        expect(await get('p')).toBe('PLANTED-VALUE-8');
        expect(await held.approve(true)).toEqual({ state: 'accepted', operationId });
        // The run's log row and the trail after it hold the value's size only.
        const logs = app.sqlite
          .query('SELECT * FROM operation_logs WHERE operation_id = ?')
          .all(operationId);
        expect(logs.length).toBeGreaterThan(0);
        expect(JSON.stringify(logs)).not.toContain('PLANTED-VALUE-8');
        expect(JSON.stringify(logs)).toContain('<15 bytes>');
        const after = app.sqlite.query('SELECT * FROM mcp_activity').all();
        expect(JSON.stringify(after)).not.toContain('PLANTED-VALUE-8');
      });

      it('a MULTI block with one write among reads opens a review and runs as one block', async () => {
        const connectionId = await create();
        await raw.call(['SET', key('x'), '1']);
        const mcp = await app.connectMCP();
        // Under the default policy the block asks, as a write.
        const code = `MULTI\nGET ${key('x')}\nSET ${key('y')} 2\nGET ${key('y')}\nEXEC`;
        const held = await review(mcp, connectionId, code);
        expect(held.approval).toMatchObject({
          risk: 'write',
          presentation: { title: expect.stringContaining('Run a write (MULTI block)') }
        });
        expect(held.approval.destructiveHints ?? []).toEqual([]);
        expect(text(await raw.call(['EXISTS', key('y')]))).toBe('0');
        const operationId = held.args.operationId;
        expect(await held.approve()).toEqual({ state: 'accepted', operationId });
        const done = await settled(mcp, operationId);
        expect(done).toMatchObject({ state: 'completed', outcome: 'success' });
        // One EXEC reply holds the three: the read before the write, the write and the read after.
        const answer = (await callTool(mcp, 'result_get', { operationId })).text;
        const b64 = (value: string) => Buffer.from(value).toString('base64');
        expect(answer).toContain(b64('1'));
        expect(answer).toContain(b64('2'));
        expect(answer).toContain('"writeOutcome":"committed"');
        expect(await get('y')).toBe('2');
        expect(app.runtime.writeReceipts.get(operationId)?.phase).toBe('committed');
      });

      it('a block with a failing command answers committed with the block-failed notice', async () => {
        const connectionId = await create();
        await allow();
        const mcp = await app.connectMCP();
        // INCR of a value that is no number fails inside EXEC, after the SET ran.
        const args = await argsOf(
          mcp,
          connectionId,
          `MULTI\nSET ${key('f')} word\nINCR ${key('f')}\nEXEC`
        );
        const answer = await callTool(mcp, 'query_execute', args);
        expect(answer.json).toMatchObject({ state: 'completed' });
        expect(answer.text).toContain('"writeOutcome":"committed"');
        expect(answer.text).toContain('block-failed');
        // Redis has no rollback: the first command stays done.
        expect(await get('f')).toBe('word');
        expect(app.runtime.writeReceipts.get(args.operationId)?.phase).toBe('committed');
      });

      it('a profile that saves no password gives a card that says the keys were not checked', async () => {
        const connectionId = await create({ noPassword: true });
        await allow();
        const mcp = await app.connectMCP();
        // The tool cannot read the key's type without the password, so a plain SET asks.
        const held = await review(mcp, connectionId, `SET ${key('u')} 1`);
        expect(held.approval).toMatchObject({
          risk: 'destructive',
          destructiveHints: [REDIS_NOT_CHECKED_HINT]
        });
        expect(text(await raw.call(['EXISTS', key('u')]))).toBe('0');
        await app.caller.mcp.resolveApproval({
          approvalId: held.approval.id,
          decision: 'rejected'
        });
        expect(text(await raw.call(['EXISTS', key('u')]))).toBe('0');
      });

      it('a read-only profile refuses a write with WRITE_DISABLED and opens no card', async () => {
        const proxy = await proxyOf();
        const connectionId = await create({ readOnly: true, on: '127.0.0.1' }, proxy.port);
        const mcp = await app.connectMCP();
        // The default policy asks, and still no card opens.
        for (const code of [`SET ${key('r')} 1`, `DEL ${key('r')} ${key('s')}`]) {
          const answer = await callTool(
            mcp,
            'query_execute',
            await argsOf(mcp, connectionId, code)
          );
          expect(answer.json, code).toMatchObject({
            state: 'rejected',
            error: { code: 'WRITE_DISABLED' }
          });
        }
        expect(await app.caller.mcp.listPendingApprovals()).toEqual([]);
        // Nothing was sent: the refusal comes before any connection.
        expect(proxy.connections()).toBe(0);
        expect(text(await raw.call(['EXISTS', key('r')]))).toBe('0');
      });

      it('a lost reply is unknown, and the same call never sends the write again', async () => {
        const proxy = await proxyOf({ mode: 'lose-reply', lose: /\r\nINCR\r\n/ });
        const connectionId = await create({ on: '127.0.0.1' }, proxy.port);
        await allow();
        const mcp = await app.connectMCP();
        const args = await argsOf(mcp, connectionId, `INCR ${key('n')}`);
        const first = await callTool(mcp, 'query_execute', { ...args, waitMs: 30_000 });
        expect(first.json).toMatchObject({ state: 'completed', outcome: 'unknown' });
        expect(app.runtime.writeReceipts.get(args.operationId)?.phase).toBe('unknown');
        // The write ran: the reply was lost, not the command.
        expect(await get('n')).toBe('1');
        const again = await callTool(mcp, 'query_execute', { ...args, waitMs: 30_000 });
        expect(again.json).toMatchObject({ state: 'completed', outcome: 'unknown' });
        expect(proxy.commands.filter((name) => name === 'INCR')).toHaveLength(1);
        expect(await get('n')).toBe('1');
      });

      it('an ID of an earlier runtime answers from the receipt, and another text conflicts', async () => {
        const connectionId = await create();
        await allow();
        const mcp = await app.connectMCP();
        const args = await argsOf(mcp, connectionId, `INCR ${key('n')}`);
        expect((await callTool(mcp, 'query_execute', args)).json).toMatchObject({
          state: 'completed',
          outcome: 'success'
        });
        // The restart: a second app on the same store has a new runtime generation.
        const restarted = await createTestApp('rd-mcpw-restart', { storePath: app.dbPath });
        try {
          await restarted.caller.mcp.updateSettings({
            toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
          });
          const mcp2 = await restarted.connectMCP();
          const retry = await callTool(mcp2, 'query_execute', args);
          expect(retry.json).toMatchObject({ state: 'completed', outcome: 'success' });
          const state = await callTool(mcp2, 'operation_get', { operationId: args.operationId });
          expect(state.json).toMatchObject({
            state: 'completed',
            review: {
              modifiedByUser: false,
              submittedDigest: await digestOf(connectionId, args.request.text)
            }
          });
          const other = await callTool(mcp2, 'query_execute', {
            ...args,
            request: { ...args.request, text: `INCR ${key('m')}` }
          });
          expect(other.json).toMatchObject({
            state: 'rejected',
            error: { code: 'REQUEST_CONFLICT' }
          });
          // Nothing ran again.
          expect(await get('n')).toBe('1');
          expect(text(await raw.call(['EXISTS', key('m')]))).toBe('0');
        } finally {
          await restarted.runtime.redisConnections.closeAll();
          await restarted.cleanup();
        }
      });

      it('refuses SELECT, FLUSHDB, CONFIG SET, ACL SETUSER and EVAL before any command goes', async () => {
        const proxy = await proxyOf();
        const connectionId = await create({ on: '127.0.0.1' }, proxy.port);
        await allow();
        const mcp = await app.connectMCP();
        for (const [code, reason] of [
          ['SELECT 1', 'database'],
          ['FLUSHDB', 'flush'],
          ['CONFIG SET maxmemory 1', 'admin'],
          ['ACL SETUSER mcpw on', 'admin'],
          ['EVAL "return 1" 0', 'script']
        ] as const) {
          const answer = await callTool(
            mcp,
            'query_execute',
            await argsOf(mcp, connectionId, code)
          );
          expect(answer.json, code).toMatchObject({
            state: 'rejected',
            error: { code: 'STATEMENT_NOT_SUPPORTED', reason }
          });
        }
        expect(await app.caller.mcp.listPendingApprovals()).toEqual([]);
        // The server never saw them: no command of this profile went out.
        expect(proxy.commands).toEqual([]);
      });

      it("an allowlist of ['0'] keeps a write on db 8 out with OUT_OF_SCOPE", async () => {
        const connectionId = await create();
        await app.caller.mcp.updateSettings({
          toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' },
          scope: { mode: 'selected', connections: [{ connectionId, databases: ['0'] }] }
        });
        const mcp = await app.connectMCP();
        for (const code of [`SET ${key('o')} 1`, `DEL ${key('o')} ${key('p')}`]) {
          const answer = await callTool(
            mcp,
            'query_execute',
            await argsOf(mcp, connectionId, code)
          );
          expect(answer.json, code).toMatchObject({
            state: 'rejected',
            error: { code: 'OUT_OF_SCOPE' }
          });
        }
        // No card names the target the scope hides, and nothing was written.
        expect(await app.caller.mcp.listPendingApprovals()).toEqual([]);
        expect(text(await raw.call(['EXISTS', key('o')]))).toBe('0');
      });

      it('the scoped user gets NOPERM for a key outside ~app:*, and nothing is written', async () => {
        const connectionId = await create({ user: 'scoped' });
        await allow();
        const mcp = await app.connectMCP();
        // The user may not read the key's TYPE either, so the card says the keys were not checked.
        const held = await review(mcp, connectionId, `SET ${key('s')} 1`);
        expect(held.approval).toMatchObject({
          risk: 'destructive',
          destructiveHints: [REDIS_NOT_CHECKED_HINT]
        });
        const operationId = held.args.operationId;
        expect(await held.approve()).toEqual({ state: 'accepted', operationId });
        expect(await settled(mcp, operationId)).toMatchObject({
          state: 'completed',
          outcome: 'error'
        });
        expect((await callTool(mcp, 'result_get', { operationId })).text).toContain('NOPERM');
        expect(text(await raw.call(['EXISTS', key('s')]))).toBe('0');
      });

      it('a SET over a hash gives the set-other-type card from a real TYPE read', async () => {
        const connectionId = await create();
        await allow();
        await raw.call(['HSET', key('h'), 'f', 'v']);
        await raw.call(['SET', key('t'), 'a']);
        const mcp = await app.connectMCP();
        const held = await review(mcp, connectionId, `SET ${key('h')} 1`);
        expect(held.approval).toMatchObject({
          risk: 'destructive',
          destructiveHints: [REDIS_REVIEW_LABELS['set-other-type']]
        });
        await app.caller.mcp.resolveApproval({
          approvalId: held.approval.id,
          decision: 'rejected'
        });
        expect(text(await raw.call(['TYPE', key('h')]))).toBe('hash');
        // A SET over a string replaces a value of its own type: a plain write, with no card.
        const plain = await callTool(
          mcp,
          'query_execute',
          await argsOf(mcp, connectionId, `SET ${key('t')} b`)
        );
        expect(plain.json).toMatchObject({ state: 'completed', outcome: 'success' });
        expect(await get('t')).toBe('b');
      });

      it('a DEL card edited to an LTRIM is refused: the card did not name the LTRIM', async () => {
        const connectionId = await create();
        await allow();
        await raw.call(['SET', key('a'), '1']);
        await raw.call(['SET', key('b'), '2']);
        await raw.call(['RPUSH', key('l'), 'x', 'y', 'z']);
        const mcp = await app.connectMCP();
        const held = await review(mcp, connectionId, `DEL ${key('a')} ${key('b')}`);
        expect(held.approval.destructiveHints).toEqual(['DEL or UNLINK of more than one key']);
        const edit = `LTRIM ${key('l')} 0 0`;
        await app.caller.redisTabs.saveConsole({
          tabId: held.tabId,
          expectedRequestRevision: 1,
          text: edit
        });
        const refused = await rejection(held.approve(false, 2, edit));
        expect((refused as { code?: string }).code).toBe('BAD_REQUEST');
        expect(refused.message).toBe(REDIS_EDIT_MADE_DESTRUCTIVE_TEXT);
        // The review waits, and nothing ran: the list and the two keys are as they were.
        expect((await app.caller.mcp.listPendingApprovals()).map((each) => each.id)).toEqual([
          held.approval.id
        ]);
        expect(text(await raw.call(['LLEN', key('l')]))).toBe('3');
        expect(text(await raw.call(['EXISTS', key('a'), key('b')]))).toBe('2');
        await app.caller.mcp.resolveApproval({
          approvalId: held.approval.id,
          decision: 'rejected'
        });
      });

      it('a lost reply after Approve is unknown, in the receipt and in the audit row', async () => {
        const proxy = await proxyOf({ mode: 'lose-reply', lose: /\r\nDEL\r\n/ });
        const connectionId = await create({ on: '127.0.0.1' }, proxy.port);
        await allow();
        await raw.call(['SET', key('a'), '1']);
        await raw.call(['SET', key('b'), '2']);
        const mcp = await app.connectMCP();
        const held = await review(mcp, connectionId, `DEL ${key('a')} ${key('b')}`);
        const operationId = held.args.operationId;
        expect(await held.approve()).toEqual({ state: 'accepted', operationId });
        expect(await settled(mcp, operationId)).toMatchObject({
          state: 'completed',
          outcome: 'unknown'
        });
        expect(app.runtime.writeReceipts.get(operationId)?.phase).toBe('unknown');
        // The write ran, once: its reply was lost.
        expect(text(await raw.call(['EXISTS', key('a'), key('b')]))).toBe('0');
        expect(proxy.commands.filter((name) => name === 'DEL')).toHaveLength(1);
        // The audit row of the call says unknown: never success, never error.
        let outcomes: string[] = [];
        for (let poll = 0; poll < 50; poll++) {
          outcomes = (
            app.sqlite
              .query("SELECT outcome FROM mcp_activity WHERE tool_name = 'query_execute'")
              .all() as { outcome: string }[]
          ).map((row) => row.outcome);
          if (outcomes.includes('unknown')) break;
          await Bun.sleep(100);
        }
        expect(outcomes).toContain('unknown');
        expect(outcomes).not.toContain('success');
      });

      it('a retry after a restart with the profile edited in between conflicts, and nothing runs again', async () => {
        const connectionId = await create();
        await allow();
        const mcp = await app.connectMCP();
        const args = await argsOf(mcp, connectionId, `INCR ${key('n')}`);
        expect((await callTool(mcp, 'query_execute', args)).json).toMatchObject({
          state: 'completed',
          outcome: 'success'
        });
        const restarted = await createTestApp('rd-mcpw-edited', { storePath: app.dbPath });
        try {
          await restarted.caller.mcp.updateSettings({
            toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
          });
          // The user edits the profile in the new runtime: its revision goes up.
          const view = await restarted.caller.providerProfiles.get({ connectionId });
          const edited = profile(RD_SERVERS[server].port, { queryTimeoutMs: 20_000 });
          await restarted.caller.providerProfiles.update({
            connectionId,
            expectedConfigRevision: view.configRevision,
            profile: {
              ...edited,
              secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
            }
          });
          const mcp2 = await restarted.connectMCP();
          const retry = await callTool(mcp2, 'query_execute', args);
          expect(retry.json).toMatchObject({
            state: 'rejected',
            error: { code: 'REQUEST_CONFLICT' }
          });
          expect(await get('n')).toBe('1');
        } finally {
          await restarted.runtime.redisConnections.closeAll();
          await restarted.cleanup();
        }
      });

      // Redis 7.4 runs no JSON module in the fixture, so the case skips there.

      it.skipIf(server === 'redis74')(
        'JSON.SET writes a document on a server with JSON',
        async () => {
          const connectionId = await create();
          await allow();
          const mcp = await app.connectMCP();
          const doc = '{"name":"Ada","n":1}';
          const answer = await callTool(
            mcp,
            'query_execute',
            await argsOf(mcp, connectionId, `JSON.SET ${key('j')} $ '${doc}'`)
          );
          expect(answer.json).toMatchObject({ state: 'completed', outcome: 'success' });
          expect(text(await raw.call(['TYPE', key('j')]))).toBe('ReJSON-RL');
          expect(JSON.parse(text(await raw.call(['JSON.GET', key('j')])) ?? 'null')).toEqual({
            name: 'Ada',
            n: 1
          });
        }
      );
    });
  }
});
