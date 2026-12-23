import { afterAll, describe, expect, it } from 'bun:test';
import {
  type MongoKernelInput,
  runMongoKernel
} from '@sidecar/providers/mongodb/script/mongoKernel';
import { buildQuerySandbox } from '@sidecar/providers/mongodb/script/sandboxGlobals';
import { stopWarmScriptWorker } from '@sidecar/providers/mongodb/script/worker/scriptHost';

/**
 * What a MongoDB script can reach, by each route. A script runs in its own worker: its global
 * scope holds the shell globals only, and the known escape, a host function's `constructor`,
 * lands in the WORKER's realm, which holds no driver, client, store or secret of the sidecar's.
 * That realm can still read files, open sockets and start processes: Bun gives a worker no
 * permissions. This is the limit `docs/security-model.md` states; it is not a sandbox.
 */

afterAll(async () => {
  await stopWarmScriptWorker();
});

/** A marker in the sidecar's realm, which no route of a script may read. */
(globalThis as Record<string, unknown>)['__monghoulSidecarMarker'] = 'sidecar';
process.env['MONGHOUL_PROBE_SECRET'] = 'in the sidecar';

type Route = 'user' | 'mcp' | 'autoRun';
const ROUTES: Route[] = ['user', 'mcp', 'autoRun'];

async function answerOf(text: string, origin: Route = 'user'): Promise<unknown> {
  const db = { databaseName: 'shop', collection: () => ({}) };
  const outcome = await runMongoKernel({
    client: { db: () => db } as unknown as MongoKernelInput['client'],
    database: 'shop',
    text,
    signal: new AbortController().signal,
    timeoutMs: 10_000,
    deadlineAt: Date.now() + 10_000,
    policy: {
      sandboxOrigin: origin,
      connectionName: 'prod',
      writeProtection: undefined,
      bypassWriteProtection: false
    },
    resultLimit: 100,
    autoExplain: false
  });
  if (outcome.status !== 'success') throw new Error(outcome.message);
  return outcome.value;
}

/** Evaluates `body` through the escape: the `Function` of the realm a shell global came from. */
const viaHostFunction = (body: string) => `ObjectId.isValid.constructor(${JSON.stringify(body)})()`;

describe.each(ROUTES)("a script's global scope, on the %s route", (route) => {
  it('holds no host object: no process, require, Bun, module or sidecar marker', async () => {
    expect(
      await answerOf(
        '[typeof process, typeof require, typeof Bun, typeof module, typeof globalThis.__monghoulSidecarMarker]',
        route
      )
    ).toEqual(['undefined', 'undefined', 'undefined', 'undefined', 'undefined']);
  });

  it('cannot load a module by name: import() of a built-in fails', async () => {
    expect(
      await answerOf(
        "(async () => { try { await import('node:fs'); return 'loaded' } catch (e) { return 'refused' } })()",
        route
      )
    ).toBe('refused');
  });

  it(route === 'user' ? 'keeps fetch' : 'withdraws fetch by name', async () => {
    const answer = await answerOf(
      "(() => { try { fetch('http://127.0.0.1:9').catch(() => {}); return 'sent' } catch (e) { return e.message } })()",
      route
    );
    if (route === 'user') expect(answer).toBe('sent');
    else expect(answer).toContain('Network access is not available');
  });

  it("still reaches the worker's files, network and processes through a host function", async () => {
    expect(
      await answerOf(
        `[${[
          viaHostFunction('return typeof process.getBuiltinModule("node:fs").readFileSync'),
          viaHostFunction('return typeof fetch'),
          viaHostFunction('return typeof Bun.spawn')
        ].join(', ')}]`,
        route
      )
    ).toEqual(['function', 'function', 'function']);
  });
});

describe('the escape through a host function', () => {
  it("lands in the worker's realm, not the sidecar's", async () => {
    expect(
      await answerOf(
        `[${[
          viaHostFunction('return Bun.isMainThread'),
          viaHostFunction('return typeof require'),
          viaHostFunction('return typeof globalThis.__monghoulSidecarMarker'),
          viaHostFunction('return process.env.MONGHOUL_PROBE_SECRET ?? null'),
          viaHostFunction('return Object.keys(process.env).filter((k) => k !== "TZ").length')
        ].join(', ')}]`
      )
    ).toEqual([false, 'undefined', 'undefined', null, 0]);
  });
});

describe('the sandbox globals', () => {
  it('withdraw fetch for an MCP query', () => {
    const sandbox = buildQuerySandbox({
      db: {},
      timerGlobals: {},
      abortSignal: new AbortController().signal,
      logCapture: {},
      origin: 'mcp'
    });
    expect(() => (sandbox['fetch'] as () => void)()).toThrow(/Network access is not available/);
  });
});
