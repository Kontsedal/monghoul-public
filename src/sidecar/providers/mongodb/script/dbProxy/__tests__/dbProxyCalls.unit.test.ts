import { describe, expect, it } from 'bun:test';
import { createDbProxy } from '@sidecar/providers/mongodb/script/dbProxy/dbProxy';
import { type CallRun, issueCall } from '@sidecar/providers/mongodb/script/dbProxy/dbProxyCalls';
import { createWriteGuard } from '@sidecar/providers/mongodb/script/dbProxy/writeGuard';

/**
 * Every driver call the proxy issues takes the run's signal, so Stop and the deadline reach it,
 * and joins the run's pending set, so the run waits for a call the script did not await.
 */

interface Seen {
  call: string;
  options: { signal?: AbortSignal } | undefined;
}

/** A `Db` whose methods record their options and answer when the test says so. */
function fakeDb(dbName: string, seen: Seen[], releases: Array<() => void>): any {
  const later = (call: string, options: unknown) => {
    seen.push({ call, options: options as Seen['options'] });
    return new Promise((resolve) => releases.push(() => resolve({ ok: 1 })));
  };
  return {
    databaseName: dbName,
    command: (doc: object, options?: unknown) =>
      later(`${dbName}.command:${Object.keys(doc)[0]}`, options),
    dropDatabase: (options?: unknown) => later(`${dbName}.dropDatabase`, options),
    runCursorCommand: (doc: object, options?: unknown) => {
      seen.push({
        call: `${dbName}.runCursorCommand:${Object.keys(doc)[0]}`,
        options: options as Seen['options']
      });
      return { close: async () => {} };
    },
    admin: () => ({ command: (_doc: object, options?: unknown) => later('admin()', options) }),
    collection: (name: string) => ({
      indexes: (options?: unknown) => later(`${dbName}.${name}.indexes`, options)
    })
  };
}

function setup(guarded: boolean) {
  const seen: Seen[] = [];
  const releases: Array<() => void> = [];
  const controller = new AbortController();
  const writeGuard = guarded
    ? createWriteGuard({
        connectionName: 'prod',
        writeProtection: { enabled: true, protectedDatabases: ['warehouse'] },
        dbName: 'shop'
      })
    : undefined;
  const made = createDbProxy(fakeDb('shop', seen, releases), controller.signal, {
    writeGuard,
    openSiblingDb: (name) => fakeDb(name, seen, releases)
  });
  return { ...made, proxy: made.proxy as any, seen, releases, signal: controller.signal };
}

const CALLS: Array<[string, (proxy: any) => unknown, string]> = [
  ['db.command', (p) => p.command({ ping: 1 }), 'shop.command:ping'],
  ['db.runCommand', (p) => p.runCommand({ ping: 1 }), 'shop.command:ping'],
  ['db.adminCommand', (p) => p.adminCommand({ ping: 1 }), 'admin.command:ping'],
  ['db.admin().command', (p) => p.admin().command({ ping: 1 }), 'admin.command:ping'],
  ['db.dropDatabase', (p) => p.dropDatabase(), 'shop.dropDatabase'],
  [
    'a collection method with no options of its own',
    (p) => p.orders.indexes(),
    'shop.orders.indexes'
  ]
];

for (const guarded of [false, true]) {
  describe(`a driver call ${guarded ? 'under' : 'with no'} write protection`, () => {
    for (const [label, run, call] of CALLS) {
      it(`${label} takes the signal, and the run waits for it`, async () => {
        const { proxy, seen, releases, signal, settlePending } = setup(guarded);
        void run(proxy);
        expect(seen.map((s) => s.call)).toEqual([call]);
        expect(seen[0]?.options?.signal).toBe(signal);

        let settled = false;
        const waiting = settlePending().then(() => {
          settled = true;
        });
        await Bun.sleep(5);
        expect(settled).toBe(false);
        for (const release of releases) release();
        await waiting;
        expect(settled).toBe(true);
      });
    }

    it('db.runCursorCommand takes the signal', () => {
      const { proxy, seen, signal } = setup(guarded);
      proxy.runCursorCommand({ find: 'orders' });
      expect(seen[0]?.call).toBe('shop.runCursorCommand:find');
      expect(seen[0]?.options?.signal).toBe(signal);
    });
  });
}

describe('a call that may write', () => {
  const READS: Array<[string, (proxy: any) => unknown]> = [
    ['a read command', (p) => p.command({ ping: 1 })],
    ['a read through runCommand', (p) => p.runCommand({ find: 'orders' })],
    ['a read admin command', (p) => p.adminCommand({ listDatabases: 1 })],
    ['a collection read', (p) => p.orders.indexes()]
  ];
  const WRITES: Array<[string, (proxy: any) => unknown]> = [
    ['an insert sent as a command', (p) => p.command({ insert: 'orders', documents: [{}] })],
    ['a write through runCommand', (p) => p.runCommand({ delete: 'orders', deletes: [] })],
    ['an admin command that is not a known read', (p) => p.adminCommand({ fsync: 1 })],
    ['an admin handle command', (p) => p.admin().command({ setParameter: 1 })],
    [
      'a command with a write stage',
      (p) => p.command({ aggregate: 'o', pipeline: [{ $out: 'x' }] })
    ],
    ['a Db method that is not a known read', (p) => p.dropDatabase()]
  ];
  for (const [label, run] of READS) {
    it(`does not count ${label}`, () => {
      const { proxy, getObservations } = setup(false);
      run(proxy);
      expect(getObservations().mayHaveWritten).toBe(false);
    });
  }
  for (const [label, run] of WRITES) {
    it(`counts ${label}`, () => {
      const { proxy, getObservations } = setup(false);
      run(proxy);
      expect(getObservations().mayHaveWritten).toBe(true);
    });
  }
});

describe('issueCall', () => {
  const runOf = (signal?: AbortSignal) => {
    const events: string[] = [];
    const run: CallRun = {
      signal,
      pending: new Set(),
      onWrite: () => events.push('write')
    };
    return { run, events };
  };

  it("adds the signal to a copy of the caller's options, and keeps the caller's bag", () => {
    const signal = new AbortController().signal;
    const { run } = runOf(signal);
    const bag = { comment: 'x' };
    let got: unknown[] = [];
    issueCall(run, (...args: unknown[]) => (got = args), {}, [{ a: 1 }, bag], 1, true);
    expect(got).toEqual([{ a: 1 }, { comment: 'x', signal }]);
    expect(bag).toEqual({ comment: 'x' });
  });

  it('pads the arguments up to the options place', () => {
    const signal = new AbortController().signal;
    const { run } = runOf(signal);
    let got: unknown[] = [];
    issueCall(run, (...args: unknown[]) => (got = args), {}, [], 2, true);
    expect(got).toEqual([undefined, undefined, { signal }]);
  });

  it('reports a call that may write before it is sent, and holds its promise', async () => {
    const { run, events } = runOf();
    const sent = issueCall(
      run,
      () => {
        events.push('sent');
        return Promise.reject(new Error('refused by the server'));
      },
      {},
      [],
      undefined,
      false
    );
    expect(events).toEqual(['write', 'sent']);
    expect(run.pending.size).toBe(1);
    // The held copy swallows the rejection; the caller's promise still rejects.
    await Promise.all(run.pending);
    expect(await (sent as Promise<unknown>).catch((error: Error) => error.message)).toBe(
      'refused by the server'
    );
  });

  it('lets go of a call with no place for the signal when the signal aborts', async () => {
    const controller = new AbortController();
    const { run } = runOf(controller.signal);
    let got: unknown[] = [];
    const sent = issueCall(
      run,
      (...args: unknown[]) => {
        got = args;
        return new Promise(() => {});
      },
      {},
      ['name'],
      undefined,
      true
    );
    expect(got).toEqual(['name']);
    controller.abort();
    await Promise.all(run.pending);
    expect(sent).toBeInstanceOf(Promise);
  });

  it('holds a call with no place for the signal until it answers while the run goes on', async () => {
    const { run } = runOf(new AbortController().signal);
    let answer: (value: unknown) => void = () => {};
    issueCall(run, () => new Promise((resolve) => (answer = resolve)), {}, [], undefined, true);
    let settled = false;
    const waiting = Promise.all(run.pending).then(() => {
      settled = true;
    });
    await Bun.sleep(5);
    expect(settled).toBe(false);
    answer({ ok: 1 });
    await waiting;
    expect(settled).toBe(true);
  });
});

/**
 * A `Db` with the driver's `Admin`: the helpers that wrap `Admin.command` and `validateCollection`
 * take no signal, and `listDatabases` and `removeUser` read one from their options. `command` and
 * every call that has the signal end when it aborts. Nothing else ever answers.
 */
function slowDb(dbName: string, seen: Seen[]): any {
  const untilAborted = (call: string, options: unknown) => {
    seen.push({ call, options: options as Seen['options'] });
    const signal = (options as Seen['options'])?.signal;
    return new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  };
  const never = (call: string, options: unknown) => {
    seen.push({ call, options: options as Seen['options'] });
    return new Promise(() => {});
  };
  return {
    databaseName: dbName,
    command: (doc: object, options?: unknown) =>
      untilAborted(`${dbName}.command:${Object.keys(doc)[0]}`, options),
    admin: () => ({
      command: (doc: object, options?: unknown) =>
        never(`admin().command:${Object.keys(doc)[0]}`, options),
      buildInfo: (options?: unknown) => never('admin().buildInfo', options),
      serverInfo: (options?: unknown) => never('admin().serverInfo', options),
      serverStatus: (options?: unknown) => never('admin().serverStatus', options),
      ping: (options?: unknown) => never('admin().ping', options),
      replSetGetStatus: (options?: unknown) => never('admin().replSetGetStatus', options),
      validateCollection: (_name: string, options?: unknown) =>
        never('admin().validateCollection', options),
      listDatabases: (options?: unknown) => untilAborted('admin().listDatabases', options),
      removeUser: (_name: string, options?: unknown) => untilAborted('admin().removeUser', options)
    })
  };
}

describe('a db.admin() helper and Stop', () => {
  const HELPERS: Array<[string, (admin: any) => unknown, string]> = [
    ['buildInfo', (a) => a.buildInfo(), 'admin.command:buildinfo'],
    ['serverInfo', (a) => a.serverInfo(), 'admin.command:buildinfo'],
    ['serverStatus', (a) => a.serverStatus(), 'admin.command:serverStatus'],
    ['ping', (a) => a.ping(), 'admin.command:ping'],
    ['replSetGetStatus', (a) => a.replSetGetStatus(), 'admin.command:replSetGetStatus'],
    ['listDatabases', (a) => a.listDatabases({ nameOnly: true }), 'admin().listDatabases'],
    ['removeUser', (a) => a.removeUser('u'), 'admin().removeUser'],
    ['validateCollection', (a) => a.validateCollection('orders'), 'admin().validateCollection']
  ];

  for (const [helper, call, sent] of HELPERS) {
    it(`${helper}: a Stop during the call settles the run`, async () => {
      const seen: Seen[] = [];
      const controller = new AbortController();
      const { proxy, settlePending } = createDbProxy(slowDb('shop', seen), controller.signal, {
        openSiblingDb: (name) => slowDb(name, seen)
      });
      void (call((proxy as any).admin()) as Promise<unknown>).catch(() => {});
      expect(seen.map((s) => s.call)).toEqual([sent]);
      controller.abort();
      const outcome = await Promise.race([
        settlePending().then(() => 'settled'),
        Bun.sleep(1_000).then(() => 'still waiting')
      ]);
      expect(outcome).toBe('settled');
    });
  }

  it('validateCollection gets no signal, which it would send to the server in its command', () => {
    const seen: Seen[] = [];
    const { proxy } = createDbProxy(slowDb('shop', seen), new AbortController().signal, {
      openSiblingDb: (name) => slowDb(name, seen)
    });
    void (proxy as any).admin().validateCollection('orders', { full: true });
    expect(seen[0]?.options as unknown).toEqual({ full: true });
  });

  it('a helper sent as an admin command keeps its options and reads', () => {
    const seen: Seen[] = [];
    const controller = new AbortController();
    const { proxy, getObservations } = createDbProxy(slowDb('shop', seen), controller.signal, {
      openSiblingDb: (name) => slowDb(name, seen)
    });
    void (proxy as any).admin().serverStatus({ comment: 'c' });
    expect(seen[0]?.options as unknown).toEqual({ comment: 'c', signal: controller.signal });
    expect(getObservations().mayHaveWritten).toBe(false);
  });
});
