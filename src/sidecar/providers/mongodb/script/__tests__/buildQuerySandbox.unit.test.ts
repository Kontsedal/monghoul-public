import { describe, expect, it } from 'bun:test';
import { buildQuerySandbox } from '@sidecar/providers/mongodb/script/sandboxGlobals';

/**
 * The one place a query's global object is assembled, shared by every `ExecutionService` sandbox
 * path (tab execute, preview and explain, generated write, streaming export). A guard added to
 * only some paths leaves the others unprotected, so the guard lives here.
 *
 * This pins the contents as an exact key set rather than a spot check: a global quietly
 * disappearing is the failure to catch, and `toContain` cannot see it.
 */

function sandbox(origin?: 'user' | 'mcp'): Record<string, unknown> {
  return buildQuerySandbox({
    db: { marker: 'the proxied db' },
    timerGlobals: { setTimeout: () => 0, clearTimeout: () => {} },
    abortSignal: new AbortController().signal,
    logCapture: { console: {}, print: () => {}, printjson: () => {} },
    origin
  });
}

/** The message the withdrawn `fetch` throws, which is the whole of what an assistant is told. */
function networkDenial(built: Record<string, unknown>): string {
  try {
    (built['fetch'] as () => void)();
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error('fetch did not throw — the sandbox was not built with origin "mcp"');
}

describe('buildQuerySandbox', () => {
  it('hands the caller-supplied db, signal, timers and log capture straight through', () => {
    const controller = new AbortController();
    const built = buildQuerySandbox({
      db: { marker: 'db' },
      timerGlobals: { setTimeout: 'timer-marker' },
      abortSignal: controller.signal,
      logCapture: { print: 'log-marker' }
    });

    expect(built['db']).toEqual({ marker: 'db' });
    expect(built['abortSignal']).toBe(controller.signal);
    expect(built['setTimeout']).toBe('timer-marker');
    expect(built['print']).toBe('log-marker');
  });

  it('exposes exactly the libraries the docs promise', () => {
    const built = sandbox();
    for (const name of ['faker', 'luxon', 'dayjs', '_', '_fp', 'z', 'BSON']) {
      expect(built[name]).toBeDefined();
    }
  });

  it('exposes the mongo shell constructors', () => {
    const built = sandbox();
    for (const name of [
      'ObjectId',
      'ISODate',
      'NumberLong',
      'NumberInt',
      'NumberDecimal',
      'BinData',
      'UUID',
      'Timestamp',
      'MinKey',
      'MaxKey',
      'DBRef',
      'id'
    ]) {
      expect(typeof built[name]).toBe('function');
    }
  });

  it('hands out a dayjs that already has its plugins', () => {
    // The sandbox takes its `dayjs` from `sandboxGlobals.ts`, so `.utc()` in a user's query must
    // work without any other module having registered the plugins. This file imports only
    // `sandboxGlobals`.
    const d = sandbox()['dayjs'] as any;
    expect(typeof d.utc).toBe('function');
    expect(typeof d.tz).toBe('function');
    expect(typeof d.duration).toBe('function');
    expect(typeof d().fromNow).toBe('function');
    expect(typeof d().isBetween).toBe('function');
    expect(typeof d().isSameOrBefore).toBe('function');
    expect(typeof d().isSameOrAfter).toBe('function');
    expect(typeof d().week).toBe('function');
  });

  /**
   * The drift guard. A new global reaches users through every execution path or none, and this is
   * the line that changes to add one.
   */
  it('exposes this exact set of names and no others', () => {
    expect(Object.keys(sandbox()).sort()).toEqual(
      [
        'AbortController',
        'AbortSignal',
        'BSON',
        'BinData',
        'Blob',
        'Code',
        'DBRef',
        'Date',
        'Decimal128',
        'Double',
        'ISODate',
        'Int32',
        'Long',
        'MaxKey',
        'MinKey',
        'NumberDecimal',
        'NumberInt',
        'NumberLong',
        'ObjectId',
        'TextDecoder',
        'TextEncoder',
        'Timestamp',
        'URL',
        'URLSearchParams',
        'UUID',
        '_',
        '_fp',
        'abortSignal',
        'atob',
        'btoa',
        'clearTimeout',
        'console',
        'crypto',
        'dayjs',
        'db',
        'faker',
        'fetch',
        'id',
        'luxon',
        'print',
        'printjson',
        'setTimeout',
        'sleep',
        'toEJSON',
        'tojson',
        'z'
      ].sort()
    );
  });

  /**
   * `fetch` is the sandbox's only route off the machine. Probed against a real `vm.createContext`:
   * `process`, `require`, `Bun`, `XMLHttpRequest`, `WebSocket`, `EventSource` and `navigator` are
   * all undefined, dynamic `import()` throws, and the `Function` constructor reaches the context's
   * global rather than the host's. So withdrawing this one name withdraws the capability.
   */
  describe('the network policy', () => {
    it('gives a user-originated query the same globals as before, fetch included', () => {
      // Both spellings, since `origin` is optional and the app passes nothing.
      for (const built of [sandbox(), sandbox('user')]) {
        expect(typeof built['fetch']).toBe('function');
        expect(built['fetch']).toBe(fetch);
      }
    });

    it('replaces fetch with a thrower for an MCP-originated query', () => {
      const built = sandbox('mcp');

      // Still a function, not an absent global: an assistant reading `ReferenceError: fetch is
      // not defined` would conclude the sidecar is broken and retry.
      expect(typeof built['fetch']).toBe('function');
      expect(built['fetch']).not.toBe(fetch);
      expect(() => (built['fetch'] as () => void)()).toThrow(/network access is not available/i);
    });

    /**
     * The message is the only thing an assistant is told about this. These cases pin the promise
     * instead of a phrase: name a route the assistant can take, and name no control whose name can
     * change underneath it.
     */
    it('points the assistant at a route rather than at a setting', () => {
      const message = networkDenial(sandbox('mcp'));

      // The way through: the user runs it, and a user-run query keeps `fetch`.
      expect(message).toContain('workspace_open');
      expect(message).toMatch(/ask the user to run it/i);
      expect(message).toMatch(/fetch is available to a query the user runs/i);
    });

    it('names no control that has been renamed out from under it', () => {
      const message = networkDenial(sandbox('mcp'));

      // Names of settings the product no longer has.
      expect(message).not.toMatch(/review mode/i);
      expect(message).not.toMatch(/MCP Server settings/i);
      // And nothing that may be renamed again.
      expect(message).not.toMatch(/AI Access/i);
    });

    it('changes nothing else about the sandbox', () => {
      // The withdrawal is a substitution, not a filter: everything a query can name is still there,
      // so a denied query fails on the `fetch` line rather than somewhere confusing.
      expect(Object.keys(sandbox('mcp')).sort()).toEqual(Object.keys(sandbox()).sort());
    });
  });
});
