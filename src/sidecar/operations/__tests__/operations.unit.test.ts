import { afterEach, beforeEach, describe, expect, it, jest, mock } from 'bun:test';
import { runWithMCPActivityContext } from '@sidecar/mcp/activity/mcpActivityContext';
import {
  endTransportGeneration,
  startTransportGeneration
} from '@sidecar/mcp/transport/transportGeneration';
import { OperationsModel, USER_CODE_KINDS } from '@sidecar/operations/operationsModel';
import { subscribe } from '@sidecar/platform/eventBus';
import { readSources, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';

/**
 * Each object literal with `kind: 'copy'` in `file`: its line, and the source text of its
 * `connectionId` and `targetConnectionId` (`targetConnectionId` alone for the shorthand).
 */
function copyRegistrations(file: SourceFile) {
  const found: { line: number; source?: string; target?: string }[] = [];
  for (const node of file.nodes()) {
    if (node.type !== 'ObjectExpression') continue;
    const properties = (node.properties as (typeof node)[]).filter(
      (each) => each.type === 'Property'
    );
    const propertyText = (name: string) => {
      const property = properties.find((each) => (each.key as { name?: string }).name === name);
      const value = property?.value as typeof node | undefined;
      return value ? file.text.slice(value.start, value.end) : undefined;
    };
    if (propertyText('kind') !== "'copy'") continue;
    found.push({
      line: file.lineOf(node.start),
      source: propertyText('connectionId'),
      target: propertyText('targetConnectionId')
    });
  }
  return found;
}

/** A copy whose target is missing, or is its source again. */
const targetMissing = (copy: { source?: string; target?: string }) =>
  !copy.target || copy.target === copy.source || /source/i.test(copy.target);

describe('copy registrations', () => {
  it('every copy between two connections names its target, so a delete of either stops it', () => {
    // A rename copies inside one connection, so its target is its source.
    const ONE_CONNECTION = ['src/sidecar/providers/mongodb/catalog/databaseRename.ts'];
    const files = readSources('src/sidecar').filter((file) => !ONE_CONNECTION.includes(file.name));
    const copies = files.flatMap((file) =>
      copyRegistrations(file).map((copy) => ({ ...copy, name: `${file.name}:${copy.line}` }))
    );
    // The control: the two copies between connections are found.
    expect(copies.length).toBeGreaterThanOrEqual(2);
    expect(copies.filter(targetMissing).map((copy) => copy.name)).toEqual([]);
  });

  it('the check catches a copy with no target, or with its source as the target', () => {
    const planted = sampleSource(
      'src/sidecar/x.ts',
      [
        "register({ kind: 'copy', connectionId: source.id });",
        "register({ kind: 'copy', connectionId: source.id, targetConnectionId: source.id });",
        "register({ kind: 'copy', connectionId: a.id, targetConnectionId: b.id });",
        "// register({ kind: 'copy', connectionId: c.id });"
      ].join('\n')
    );
    expect(copyRegistrations(planted).map(targetMissing)).toEqual([true, true, false]);
  });
});

/** Mirrors `LINGER_MS` in the model: how long a settled row stays before it is dropped. */
const LINGER_MS = 5000;
/** Mirrors `UPDATE_THROTTLE_MS`: minimum gap between two `operation:updated` for one operation. */
const UPDATE_THROTTLE_MS = 200;

describe('OperationsModel', () => {
  let model: OperationsModel;
  let events: any[];
  let unsub: () => void;

  /** Everything the model broadcast that is not an `operation:*` lifecycle event. */
  const sideEffects = () => events.filter((e) => !String(e.type).startsWith('operation:'));
  const ofType = (type: string) => events.filter((e) => e.type === type);

  beforeEach(() => {
    // Fake timers make both halves of the model deterministic: `advanceTimersByTime` fires the
    // linger-delete timers AND moves `Date.now()`, which is what the update throttle reads.
    jest.useFakeTimers();
    model = new OperationsModel();
    events = [];
    unsub = subscribe((e) => events.push(e));
  });

  afterEach(() => {
    unsub();
    jest.useRealTimers();
  });

  describe('register', () => {
    it('registers an operation with a stop function', () => {
      const stopFn = mock(() => {});
      model.register('op-1', stopFn, { kind: 'query', title: 'Query on shop' });
      expect(model.has('op-1')).toBe(true);
    });

    it('overwrites existing operation with same id', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'query', title: 'Query on shop' }
      );
      const newStop = mock(() => {});
      model.register('op-1', newStop, { kind: 'query', title: 'Query on shop' });
      model.stop('op-1');
      expect(newStop).toHaveBeenCalled();
    });

    it('describes an operation registered through RegisterOptions', () => {
      model.register(
        'op-1',
        mock(() => {}),
        {
          kind: 'query',
          title: 'Query on shop',
          connectionId: 'conn-1'
        }
      );

      const [op] = model.getAll();
      expect(op).toMatchObject({
        id: 'op-1',
        kind: 'query',
        status: 'running',
        title: 'Query on shop',
        connectionId: 'conn-1',
        // Defaults: indeterminate, cancellable, generic description.
        progress: null,
        cancellable: true,
        progressDescription: 'Running…'
      });
      expect(typeof op?.createdAt).toBe('string');
    });

    it('honours determinate / cancellable / description options', () => {
      model.register(
        'op-1',
        mock(() => {}),
        {
          kind: 'export',
          title: 'Export orders',
          determinate: true,
          cancellable: false,
          progressDescription: 'Starting export...'
        }
      );

      expect(model.getAll()[0]).toMatchObject({
        progress: 0,
        cancellable: false,
        progressDescription: 'Starting export...'
      });
    });

    it('emits operation:started with the full row', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'connect', title: 'Connecting to local' }
      );

      expect(ofType('operation:started')).toHaveLength(1);
      expect(events[0].payload.operation).toMatchObject({
        id: 'op-1',
        kind: 'connect',
        status: 'running',
        title: 'Connecting to local'
      });
    });

    it('never leaks the server-only fields into an event payload', () => {
      // `onSuccess`/`onError`/`quiet` are registry wiring — the renderer must not see them.
      model.register(
        'op-1',
        mock(() => {}),
        {
          kind: 'import',
          title: 'Import orders',
          quiet: true,
          onSuccess: [{ type: 'toast:show', payload: { message: 'done', level: 'success' } }],
          onError: [{ type: 'connectionTree:invalidate' }]
        }
      );

      const { operation } = events[0].payload;
      expect(operation.quiet).toBeUndefined();
      expect(operation.onSuccess).toBeUndefined();
      expect(operation.onError).toBeUndefined();
    });

    it('re-registering a settled id starts a fresh row', () => {
      // Legal and expected: `connect:<connectionId>` is deterministic, so a second attempt lands
      // on the id the first one is lingering on.
      const stopFn = mock(() => {});
      model.register('op-1', stopFn, { kind: 'connect', title: 'Connecting to c1' });
      model.stop('op-1');
      model.register('op-1', stopFn, { kind: 'connect', title: 'Connecting to c1' });

      const tasks = model.getAll();
      expect(tasks).toHaveLength(1);
      expect(tasks[0]).toMatchObject({ id: 'op-1', status: 'running' });
    });
  });

  describe('stop', () => {
    it('calls stop function and returns true', () => {
      const stopFn = mock(() => {});
      model.register('op-1', stopFn, { kind: 'query', title: 'Query on shop' });
      const result = model.stop('op-1');
      expect(result).toBe(true);
      expect(stopFn).toHaveBeenCalledTimes(1);
    });

    it('returns false for non-existent operation', () => {
      expect(model.stop('non-existent')).toBe(false);
    });

    it('marks task as cancelled when stopped', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'export', title: 'Task', determinate: true }
      );
      model.updateProgress('op-1', 50, '50%');
      model.stop('op-1');

      expect(model.getAll()[0]).toMatchObject({
        status: 'cancelled',
        progressDescription: 'Cancelled by user'
      });
    });

    it('refuses a task that has already settled', () => {
      // A finished task lingers so the UI can show its verdict. Cancelling it must not rewrite the
      // row to `cancelled` or toast `… cancelled`: a completed export would read as cancelled and
      // contradict the file on disk.
      const settle: Record<string, (id: string) => void> = {
        completed: (id) => model.updateProgress(id, 100, 'Exported 10,000 documents'),
        failed: (id) => model.markAsFailed(id, 'Disk full'),
        cancelled: (id) => model.stop(id)
      };

      for (const status of ['completed', 'failed', 'cancelled'] as const) {
        const id = `op-${status}`;
        const stopFn = mock(() => {});
        model.register(id, stopFn, { kind: 'export', title: 'Export orders', determinate: true });
        settle[status]!(id);
        const settledRow = model.getAll().find((op) => op.id === id);
        stopFn.mockClear();
        events.length = 0;

        expect(model.stop(id)).toBe(false);
        expect(stopFn).not.toHaveBeenCalled();
        expect(model.getAll().find((op) => op.id === id)).toEqual(settledRow!);
        expect(events).toEqual([]);
      }
    });

    it('broadcasts a cancellation toast, then settles the row', () => {
      model.register(
        'op-1',
        mock(() => {}),
        {
          kind: 'export',
          title: 'Export orders',
          determinate: true
        }
      );
      events.length = 0;

      model.stop('op-1');

      expect(events[0]).toEqual({
        type: 'toast:show',
        payload: { message: 'Export orders cancelled', level: 'info' }
      });
      expect(events[1].type).toBe('operation:settled');
      expect(events[1].payload.operation).toMatchObject({
        id: 'op-1',
        status: 'cancelled',
        progressDescription: 'Cancelled by user'
      });
    });

    it('drops the cancelled row after the linger window, announcing the removal', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'export', title: 'Export orders' }
      );
      model.stop('op-1');
      events.length = 0;

      jest.advanceTimersByTime(LINGER_MS - 1);
      expect(model.has('op-1')).toBe(true);
      expect(ofType('operation:removed')).toHaveLength(0);

      jest.advanceTimersByTime(1);
      expect(model.has('op-1')).toBe(false);
      expect(ofType('operation:removed')).toEqual([
        { type: 'operation:removed', payload: { operationId: 'op-1' } }
      ]);
    });
  });

  describe('stopByConnectionId', () => {
    it('stops every running operation of the connection, with or without a tab', () => {
      const query = mock(() => {});
      const exportJob = mock(() => {});
      const copyFrom = mock(() => {});
      const copyInto = mock(() => {});
      const elsewhere = mock(() => {});
      model.register('op-1', query, {
        kind: 'query',
        title: 'Query',
        connectionId: 'c1',
        tabId: 'tab-a'
      });
      model.register('op-2', exportJob, { kind: 'export', title: 'Export', connectionId: 'c1' });
      model.register('op-3', copyFrom, {
        kind: 'copy',
        title: 'Copy out',
        connectionId: 'c1',
        targetConnectionId: 'c2'
      });
      model.register('op-4', copyInto, {
        kind: 'copy',
        title: 'Copy in',
        connectionId: 'c2',
        targetConnectionId: 'c1'
      });
      model.register('op-5', elsewhere, { kind: 'export', title: 'Other', connectionId: 'c2' });

      expect(model.stopByConnectionId('c1')).toBe(4);
      // A delete's cancel is the user's, not an MCP stop's.
      expect(model.getAll().find((op) => op.id === 'op-1')?.progressDescription).toBe(
        'Cancelled by user'
      );

      for (const stop of [query, exportJob, copyFrom, copyInto]) expect(stop).toHaveBeenCalled();
      expect(elsewhere).not.toHaveBeenCalled();
      expect(ofType('operation:settled').map((e) => e.payload.operation.id)).toEqual([
        'op-1',
        'op-2',
        'op-3',
        'op-4'
      ]);
    });

    it('counts nothing for a connection with no operations, and for one already settled', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'export', title: 'Export', connectionId: 'c1' }
      );
      model.complete('op-1');

      expect(model.stopByConnectionId('c1')).toBe(0);
      expect(model.stopByConnectionId('c9')).toBe(0);
    });

    it('sends the copy target to the client: a delete of it counts the copy', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'copy', title: 'Copy', connectionId: 'c1', targetConnectionId: 'c2' }
      );
      model.register(
        'op-2',
        mock(() => {}),
        { kind: 'export', title: 'Export', connectionId: 'c1' }
      );

      const started = ofType('operation:started').map((e) => e.payload.operation);
      expect(started[0]).toMatchObject({ connectionId: 'c1', targetConnectionId: 'c2' });
      // An operation with no target sends no key.
      expect('targetConnectionId' in started[1]).toBe(false);
      expect(model.getAll().find((info) => info.id === 'op-1')?.targetConnectionId).toBe('c2');
    });
  });

  describe('stopByTransportGeneration', () => {
    const statusOf = (id: string) => model.getAll().find((op) => op.id === id)?.status;
    const registerUnder = (id: string, store: Parameters<typeof runWithMCPActivityContext>[0]) =>
      runWithMCPActivityContext(store, () =>
        model.register(
          id,
          mock(() => {}),
          { kind: 'query', title: id, connectionId: 'c1' }
        )
      );

    it('cancels the unattended runs of that generation only, never a user or approved run', () => {
      // Fresh generations: the counter is per process, and an earlier stop may have ended low ones.
      const first = startTransportGeneration();
      const second = startTransportGeneration();
      registerUnder('mcp-gen-1', { transportGeneration: first });
      registerUnder('mcp-gen-2', { transportGeneration: second });
      // The broker runs an approved call under a store of its own, with no generation.
      registerUnder('approved', {});
      model.register(
        'user',
        mock(() => {}),
        { kind: 'query', title: 'user', connectionId: 'c1' }
      );

      expect(model.stopByTransportGeneration(first)).toBe(1);

      expect([
        statusOf('mcp-gen-1'),
        statusOf('mcp-gen-2'),
        statusOf('approved'),
        statusOf('user')
      ]).toEqual(['cancelled', 'running', 'running', 'running']);
    });

    it('a run that registers after its generation ended stops at once; the next generation runs', () => {
      const ended = startTransportGeneration();
      endTransportGeneration(model);
      registerUnder('late', { transportGeneration: ended });
      const next = startTransportGeneration();
      registerUnder('next', { transportGeneration: next });

      expect([statusOf('late'), statusOf('next')]).toEqual(['cancelled', 'running']);
      // Its row says why.
      expect(model.getAll().find((op) => op.id === 'late')?.progressDescription).toBe(
        'Cancelled because AI access stopped'
      );
    });

    it('a late run after a restart, of any ended generation, stops at once', () => {
      const first = startTransportGeneration();
      endTransportGeneration(model);
      const second = startTransportGeneration();
      endTransportGeneration(model);
      const third = startTransportGeneration();
      // Both late runs register after the next start, as after a port-change restart.
      registerUnder('late-first', { transportGeneration: first });
      registerUnder('late-second', { transportGeneration: second });
      registerUnder('current', { transportGeneration: third });

      expect([statusOf('late-first'), statusOf('late-second'), statusOf('current')]).toEqual([
        'cancelled',
        'cancelled',
        'running'
      ]);
    });

    it('a stop function that throws does not halt the generation stop', () => {
      const generation = startTransportGeneration();
      runWithMCPActivityContext({ transportGeneration: generation }, () => {
        model.register(
          'bad',
          () => {
            throw new Error('stop failed');
          },
          { kind: 'query', title: 'bad', connectionId: 'c1' }
        );
        model.register(
          'good',
          mock(() => {}),
          { kind: 'query', title: 'good', connectionId: 'c1' }
        );
      });

      expect(model.stopByTransportGeneration(generation)).toBe(1);
      expect(statusOf('good')).toBe('cancelled');
    });

    it('keeps the generation in the sidecar: the client never sees it', () => {
      registerUnder('mcp', { transportGeneration: startTransportGeneration() });

      expect(model.getAll().some((info) => 'transportGeneration' in info)).toBe(false);
    });
  });

  describe('closeConnection', () => {
    const statusOf = (id: string) => model.getAll().find((op) => op.id === id)?.status;

    it('cancels the running work, and work that registers later, until it reopens', () => {
      model.register(
        'before',
        mock(() => {}),
        { kind: 'export', title: 'A', connectionId: 'c1' }
      );

      expect(model.closeConnection('c1')).toBe(1);
      const late = mock(() => {});
      model.register('late', late, {
        kind: 'copy',
        title: 'Into c1',
        connectionId: 'c2',
        targetConnectionId: 'c1'
      });
      model.register(
        'other',
        mock(() => {}),
        { kind: 'export', title: 'B', connectionId: 'c2' }
      );

      expect([statusOf('before'), statusOf('late'), statusOf('other')]).toEqual([
        'cancelled',
        'cancelled',
        'running'
      ]);
      expect(late).toHaveBeenCalled();

      model.reopenConnection('c1');
      model.register(
        'after',
        mock(() => {}),
        { kind: 'export', title: 'C', connectionId: 'c1' }
      );
      expect(statusOf('after')).toBe('running');
    });

    it('a stop function that throws is skipped, and the others still stop', () => {
      model.register(
        'bad',
        () => {
          throw new Error('stop failed');
        },
        { kind: 'export', title: 'Bad', connectionId: 'c1' }
      );
      const good = mock(() => {});
      model.register('good', good, { kind: 'export', title: 'Good', connectionId: 'c1' });

      expect(model.closeConnection('c1')).toBe(1);
      expect(good).toHaveBeenCalled();
      expect(statusOf('bad')).toBe('running');
    });
  });

  describe('stopProfileWork', () => {
    it("stops the profile's work and the copies into it, but not the pool's connect", () => {
      const query = mock(() => {});
      const copyInto = mock(() => {});
      const connect = mock(() => {});
      const elsewhere = mock(() => {});
      model.register('op-q', query, { kind: 'query', title: 'Query', connectionId: 'c1' });
      model.register('op-copy', copyInto, {
        kind: 'export',
        title: 'Copy in',
        connectionId: 'c2',
        targetConnectionId: 'c1'
      });
      model.register('connect:c1', connect, {
        kind: 'connect',
        title: 'Connect',
        connectionId: 'c1'
      });
      model.register('op-other', elsewhere, { kind: 'query', title: 'Other', connectionId: 'c2' });

      expect(model.stopProfileWork('c1', 'profile-changed')).toBe(2);

      expect(query).toHaveBeenCalled();
      expect(copyInto).toHaveBeenCalled();
      expect(connect).not.toHaveBeenCalled();
      expect(elsewhere).not.toHaveBeenCalled();
      expect(model.getAll().find((op) => op.id === 'op-q')?.progressDescription).toBe(
        'Cancelled because the connection settings changed'
      );
    });
  });

  describe('a stricter protection', () => {
    const statusOf = (id: string) => model.getAll().find((op) => op.id === id)?.status;

    it("stops every kind that runs the user's code, and nothing else", () => {
      for (const kind of ['query', 'explain', 'preview', 'generatedWrite', 'export'] as const) {
        model.register(`op-${kind}`, () => {}, { kind, title: kind, connectionId: 'c1' });
      }

      expect(model.stopProfileWork('c1', 'protection-changed', USER_CODE_KINDS)).toBe(4);

      expect(statusOf('op-export')).toBe('running');
      for (const kind of ['query', 'explain', 'preview', 'generatedWrite']) {
        expect(statusOf(`op-${kind}`)).toBe('cancelled');
      }
    });

    it('stops user code that read a revision under the floor when it registers late', () => {
      model.raiseProtectionFloor('c1', 3);
      model.register('stale', () => {}, {
        kind: 'query',
        title: 'stale',
        connectionId: 'c1',
        configRevision: 2
      });
      model.register('current', () => {}, {
        kind: 'preview',
        title: 'current',
        connectionId: 'c1',
        configRevision: 3
      });
      model.register('export', () => {}, {
        kind: 'export',
        title: 'export',
        connectionId: 'c1',
        configRevision: 2
      });
      model.register('other', () => {}, {
        kind: 'query',
        title: 'other',
        connectionId: 'c2',
        configRevision: 1
      });
      model.raiseProtectionFloor('c1', 2);

      expect(statusOf('stale')).toBe('cancelled');
      expect(model.getAll().find((op) => op.id === 'stale')?.progressDescription).toBe(
        'Cancelled because write protection changed'
      );
      expect([statusOf('current'), statusOf('export'), statusOf('other')]).toEqual([
        'running',
        'running',
        'running'
      ]);
      // The floor never lowers: a late run at revision 2 still stops.
      model.register('late', () => {}, {
        kind: 'generatedWrite',
        title: 'late',
        connectionId: 'c1',
        configRevision: 2
      });
      expect(statusOf('late')).toBe('cancelled');
    });
  });

  describe('stopByTabId', () => {
    it('stops every running operation registered against the tab', () => {
      const query = mock(() => {});
      const loadMore = mock(() => {});
      const elsewhere = mock(() => {});
      model.register('op-1', query, { kind: 'query', title: 'Query on shop', tabId: 'tab-a' });
      model.register('op-2', loadMore, { kind: 'query', title: 'More on shop', tabId: 'tab-a' });
      model.register('op-3', elsewhere, { kind: 'query', title: 'Query on cms', tabId: 'tab-b' });

      expect(model.stopByTabId('tab-a')).toBe(2);
      expect(model.getAll().find((op) => op.id === 'op-1')?.progressDescription).toBe(
        'Cancelled by user'
      );

      expect(query).toHaveBeenCalled();
      expect(loadMore).toHaveBeenCalled();
      expect(elsewhere).not.toHaveBeenCalled();
    });

    it('settles the row exactly as a Cancel click does', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'query', title: 'Query on shop', tabId: 'tab-a' }
      );

      model.stopByTabId('tab-a');

      const settled = ofType('operation:settled');
      expect(settled).toHaveLength(1);
      expect(settled[0].payload.operation.status).toBe('cancelled');
      // The row lingers so a footer that is still open shows the verdict, then goes.
      expect(model.has('op-1')).toBe(true);
      jest.advanceTimersByTime(LINGER_MS);
      expect(model.has('op-1')).toBe(false);
    });

    it('tells the client which tab an operation belongs to, and leaves the field off otherwise', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'databaseMap', title: 'Database Map: shop', tabId: 'tab-a' }
      );
      model.register(
        'op-2',
        mock(() => {}),
        { kind: 'export', title: 'Export orders' }
      );

      const started = ofType('operation:started').map((e) => e.payload.operation);
      expect(started[0].tabId).toBe('tab-a');
      expect('tabId' in started[1]).toBe(false);
    });

    it('counts nothing for a tab with no operations, and for one already settled', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'query', title: 'Query on shop', tabId: 'tab-a' }
      );
      model.complete('op-1');

      expect(model.stopByTabId('tab-a')).toBe(0);
      expect(model.stopByTabId('tab-unknown')).toBe(0);
    });

    it('leaves an operation with no tab alone', () => {
      const stopFn = mock(() => {});
      model.register('op-1', stopFn, { kind: 'export', title: 'Exporting shop' });

      expect(model.stopByTabId('tab-a')).toBe(0);
      expect(stopFn).not.toHaveBeenCalled();
    });
  });

  describe('setStopFn', () => {
    it('replaces the stop function and keeps the task info', () => {
      // The register happens on the request path, before the worker exists — the real killer
      // arrives from the worker spawn a beat later. `register` would overwrite the task info,
      // which is why this is its own method.
      const placeholder = mock(() => {});
      const killer = mock(() => {});
      model.register('op-1', placeholder, {
        kind: 'export',
        title: 'Export orders',
        progressDescription: 'Starting export...',
        determinate: true
      });

      model.setStopFn('op-1', killer);
      expect(model.getAll()[0]!.title).toBe('Export orders');

      model.stop('op-1');
      expect(killer).toHaveBeenCalledTimes(1);
      expect(placeholder).not.toHaveBeenCalled();
    });

    it('fires immediately when the cancel already landed in the spawn gap', () => {
      // stop() during the beat between register and the worker spawn ran the PLACEHOLDER and
      // marked the task cancelled — the thing to cancel did not exist yet. When the real stop
      // function arrives for a task already cancelled, it runs at once so the fresh worker is
      // terminated rather than left to finish a run the user already cancelled.
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'export', title: 'Export orders', determinate: true }
      );
      model.stop('op-1');

      const killer = mock(() => {});
      model.setStopFn('op-1', killer);
      expect(killer).toHaveBeenCalledTimes(1);
    });

    it('does nothing for a non-existent operation', () => {
      expect(() =>
        model.setStopFn(
          'non-existent',
          mock(() => {})
        )
      ).not.toThrow();
    });
  });

  describe('remove', () => {
    it('removes an operation without calling stop function', () => {
      const stopFn = mock(() => {});
      model.register('op-1', stopFn, { kind: 'query', title: 'Query on shop' });
      model.remove('op-1');
      expect(model.has('op-1')).toBe(false);
      expect(stopFn).not.toHaveBeenCalled();
    });

    it('does nothing for non-existent operation', () => {
      expect(() => model.remove('non-existent')).not.toThrow();
      expect(events).toEqual([]);
    });

    it('announces the removal of a row the client can see', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'copy', title: 'Copy orders' }
      );
      events.length = 0;

      model.remove('op-1');

      expect(events).toEqual([{ type: 'operation:removed', payload: { operationId: 'op-1' } }]);
    });
  });

  describe('has', () => {
    it('returns true for registered operation', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'query', title: 'Query on shop' }
      );
      expect(model.has('op-1')).toBe(true);
    });

    it('returns false for non-existent operation', () => {
      expect(model.has('op-1')).toBe(false);
    });

    it('returns false after removal', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'query', title: 'Query on shop' }
      );
      model.remove('op-1');
      expect(model.has('op-1')).toBe(false);
    });
  });

  describe('updateProgress', () => {
    it('updates progress and description', () => {
      model.register(
        'op-1',
        mock(() => {}),
        {
          kind: 'export',
          title: 'Test',
          progressDescription: 'Starting',
          determinate: true
        }
      );

      model.updateProgress('op-1', 50, '50% done');

      const tasks = model.getAll();
      expect(tasks[0]!.progress).toBe(50);
      expect(tasks[0]!.progressDescription).toBe('50% done');
    });

    it('auto-completes when progress reaches 100', () => {
      model.register(
        'op-1',
        mock(() => {}),
        {
          kind: 'export',
          title: 'Test',
          progressDescription: 'Starting',
          determinate: true
        }
      );

      model.updateProgress('op-1', 100, 'Done!');

      const tasks = model.getAll();
      expect(tasks[0]!.status).toBe('completed');
    });

    it('does not re-complete when already at 100', () => {
      model.register(
        'op-1',
        mock(() => {}),
        {
          kind: 'export',
          title: 'Test',
          determinate: true,
          onSuccess: [{ type: 'test:done', payload: {} }] as any
        }
      );

      model.updateProgress('op-1', 100, 'Done');
      events.length = 0;

      // Second update to 100 should not re-broadcast
      model.updateProgress('op-1', 100, 'Still done');
      expect(events).toHaveLength(0);
    });

    it('broadcasts success event on completion', () => {
      const successEvent = { type: 'export:complete', payload: { file: 'out.csv' } };
      model.register(
        'op-1',
        mock(() => {}),
        {
          kind: 'export',
          title: 'Export',
          determinate: true,
          onSuccess: [successEvent] as any
        }
      );

      model.updateProgress('op-1', 100, 'Done');

      expect(events).toContainEqual({
        type: 'export:complete',
        payload: { file: 'out.csv' }
      });
    });

    it('does not broadcast when no success event configured', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'export', title: 'Test', determinate: true }
      );
      events.length = 0;

      model.updateProgress('op-1', 100, 'Done');

      // The lifecycle event is the only thing on the bus — no producer events, no toast.
      expect(sideEffects()).toHaveLength(0);
      expect(ofType('operation:settled')).toHaveLength(1);
    });

    it('does nothing for non-existent operation', () => {
      expect(() => model.updateProgress('non-existent', 50, 'half')).not.toThrow();
    });

    it('emits operation:updated with the live row', () => {
      model.register(
        'op-1',
        mock(() => {}),
        {
          kind: 'export',
          title: 'Export orders',
          determinate: true
        }
      );
      events.length = 0;

      model.updateProgress('op-1', 25, 'Exported 2,500 documents');

      expect(events).toHaveLength(1);
      expect(events[0].type).toBe('operation:updated');
      expect(events[0].payload.operation).toMatchObject({
        id: 'op-1',
        progress: 25,
        progressDescription: 'Exported 2,500 documents',
        status: 'running'
      });
    });

    it('throttles updates to one per operation per 200ms', () => {
      // Workers post progress per batch — thousands of times for a large export — and the SSE
      // queue behind `system.onTaskEvent` is unbounded.
      model.register(
        'op-1',
        mock(() => {}),
        {
          kind: 'export',
          title: 'Export',
          determinate: true
        }
      );
      events.length = 0;

      model.updateProgress('op-1', 1, 'one');
      model.updateProgress('op-1', 2, 'two');
      jest.advanceTimersByTime(UPDATE_THROTTLE_MS - 1);
      model.updateProgress('op-1', 3, 'three');
      expect(ofType('operation:updated')).toHaveLength(1);

      jest.advanceTimersByTime(1);
      model.updateProgress('op-1', 4, 'four');
      expect(ofType('operation:updated')).toHaveLength(2);
      // Suppressing the broadcast never suppresses the value itself.
      expect(model.getAll()[0]!.progress).toBe(4);
    });

    it('broadcasts the last held-back update at the end of the window, once', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'query', title: 'Script' }
      );
      events.length = 0;
      model.updateProgress('op-1', 0, 'Statement 1 of 3');
      model.updateProgress('op-1', 33, 'Statement 2 of 3');
      model.updateProgress('op-1', 66, 'Statement 3 of 3');
      expect(ofType('operation:updated')).toHaveLength(1);
      jest.advanceTimersByTime(UPDATE_THROTTLE_MS);
      const updates = ofType('operation:updated');
      expect(updates).toHaveLength(2);
      expect(updates[1].payload.operation.progressDescription).toBe('Statement 3 of 3');
      // Nothing more without a new update.
      jest.advanceTimersByTime(UPDATE_THROTTLE_MS * 3);
      expect(ofType('operation:updated')).toHaveLength(2);
    });

    it('drops the held-back broadcast of an operation that settled or went', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'query', title: 'Script' }
      );
      model.register(
        'op-2',
        mock(() => {}),
        { kind: 'query', title: 'Script' }
      );
      model.updateProgress('op-1', 0, 'one');
      model.updateProgress('op-1', 50, 'two');
      model.updateProgress('op-2', 0, 'one');
      model.updateProgress('op-2', 50, 'two');
      events.length = 0;
      model.complete('op-1');
      model.remove('op-2');
      jest.advanceTimersByTime(UPDATE_THROTTLE_MS);
      expect(ofType('operation:updated')).toHaveLength(0);
    });

    it('throttles per operation, not globally', () => {
      model.register(
        'a',
        mock(() => {}),
        { kind: 'export', title: 'A', determinate: true }
      );
      model.register(
        'b',
        mock(() => {}),
        { kind: 'import', title: 'B', determinate: true }
      );
      events.length = 0;

      model.updateProgress('a', 10, 'a');
      model.updateProgress('b', 10, 'b');

      expect(ofType('operation:updated')).toHaveLength(2);
    });

    it('never throttles the terminal transition', () => {
      model.register(
        'op-1',
        mock(() => {}),
        {
          kind: 'export',
          title: 'Export',
          determinate: true
        }
      );
      model.updateProgress('op-1', 50, 'half');
      events.length = 0;

      // Immediately after an update that DID broadcast — inside the throttle window.
      model.updateProgress('op-1', 100, 'Done');

      expect(ofType('operation:settled')).toHaveLength(1);
      expect(ofType('operation:updated')).toHaveLength(0);
      expect(events[0].payload.operation).toMatchObject({ status: 'completed', progress: 100 });
    });

    it('turns an indeterminate row determinate when a number arrives', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'sync', title: 'Sync' }
      );
      expect(model.getAll()[0]!.progress).toBeNull();

      model.updateProgress('op-1', 100, 'Done');

      expect(model.getAll()[0]).toMatchObject({ status: 'completed', progress: 100 });
    });
  });

  describe('complete', () => {
    it('settles an indeterminate operation', () => {
      // The whole reason it exists: an indeterminate row can never reach `updateProgress(100)`.
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'stats', title: 'Collection stats' }
      );
      events.length = 0;

      model.complete('op-1');

      const [op] = model.getAll();
      expect(op).toMatchObject({ status: 'completed', progress: null });
      expect(ofType('operation:settled')).toHaveLength(1);
      expect(events[0].payload.operation).toMatchObject({ id: 'op-1', status: 'completed' });
    });

    it('fills the bar of a determinate operation', () => {
      model.register(
        'op-1',
        mock(() => {}),
        {
          kind: 'export',
          title: 'Export',
          determinate: true
        }
      );
      model.updateProgress('op-1', 40, 'Exported 4,000 documents');

      model.complete('op-1');

      expect(model.getAll()[0]).toMatchObject({ status: 'completed', progress: 100 });
    });

    it('broadcasts the onSuccess events before settling', () => {
      const successEvent = { type: 'connectionTree:invalidate' } as const;
      model.register(
        'op-1',
        mock(() => {}),
        {
          kind: 'copy',
          title: 'Copy orders',
          onSuccess: [successEvent]
        }
      );
      events.length = 0;

      model.complete('op-1');

      expect(events[0]).toEqual(successEvent);
      expect(events[1].type).toBe('operation:settled');
    });

    it('drops the row after the linger window', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'stats', title: 'Collection stats' }
      );
      model.complete('op-1');
      events.length = 0;

      jest.advanceTimersByTime(LINGER_MS);

      expect(model.has('op-1')).toBe(false);
      expect(events).toEqual([{ type: 'operation:removed', payload: { operationId: 'op-1' } }]);
    });

    it('does nothing for an operation that already settled', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'stats', title: 'Collection stats' }
      );
      model.stop('op-1');
      events.length = 0;

      model.complete('op-1');

      expect(model.getAll()[0]!.status).toBe('cancelled');
      expect(events).toEqual([]);
    });

    it('does nothing for an unknown operation', () => {
      expect(() => model.complete('non-existent')).not.toThrow();
      expect(events).toEqual([]);
    });
  });

  describe('linger-delete identity guard', () => {
    it('does not let a settled row take its successor with it', () => {
      // `connect:<connectionId>` is deterministic, so attempt N+1 lands on the id attempt N is
      // still lingering on. Without the guard, N's timer deletes N+1's live row — and tells the
      // client the connection attempt it is watching was removed.
      model.register(
        'connect:c1',
        mock(() => {}),
        { kind: 'connect', title: 'Connecting to c1' }
      );
      model.stop('connect:c1');

      jest.advanceTimersByTime(LINGER_MS - 100);
      model.register(
        'connect:c1',
        mock(() => {}),
        { kind: 'connect', title: 'Connecting to c1' }
      );
      events.length = 0;

      jest.advanceTimersByTime(200); // past the first attempt's linger deadline

      expect(model.has('connect:c1')).toBe(true);
      expect(model.getAll()[0]).toMatchObject({ status: 'running' });
      expect(ofType('operation:removed')).toHaveLength(0);
    });

    it('still removes the successor on its own deadline', () => {
      model.register(
        'connect:c1',
        mock(() => {}),
        { kind: 'connect', title: 'Connecting to c1' }
      );
      model.stop('connect:c1');
      jest.advanceTimersByTime(LINGER_MS - 100);
      model.register(
        'connect:c1',
        mock(() => {}),
        { kind: 'connect', title: 'Connecting to c1' }
      );
      model.stop('connect:c1');
      events.length = 0;

      jest.advanceTimersByTime(LINGER_MS);

      expect(model.has('connect:c1')).toBe(false);
      expect(ofType('operation:removed')).toHaveLength(1);
    });

    it('does not announce a removal for a row already removed by hand', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'export', title: 'Export' }
      );
      model.stop('op-1');
      model.remove('op-1');
      events.length = 0;

      jest.advanceTimersByTime(LINGER_MS);

      expect(ofType('operation:removed')).toHaveLength(0);
    });
  });

  describe('getAll', () => {
    it('returns empty array when no operations', () => {
      expect(model.getAll()).toEqual([]);
    });

    it('returns every registered operation, whatever its kind', () => {
      // Nothing is invisible: a query execution registered for cancellation is listed like any
      // other.
      model.register(
        'a-query',
        mock(() => {}),
        { kind: 'query', title: 'Query on shop' }
      );
      model.register(
        'an-export',
        mock(() => {}),
        { kind: 'export', title: 'Export orders', determinate: true }
      );

      expect(model.getAll().map((op) => op.id)).toEqual(['a-query', 'an-export']);
    });

    it('hands out copies, not the registry records', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'query', title: 'Query on shop' }
      );

      const first = model.getAll()[0] as any;
      first.title = 'mutated';

      expect(model.getAll()[0]!.title).toBe('Query on shop');
    });
  });

  describe('markAsUnknown', () => {
    /**
     * A write went out with no answer: the database may or may not have it. That is louder than
     * news, so the toast is a warning, and it says what to do.
     */
    it('warns, and tells the user to check the database before a new run', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'query', title: 'Query on shop' }
      );
      events.length = 0;

      model.markAsUnknown('op-1', 'The server did not answer the write.');

      expect(events).toContainEqual({
        type: 'toast:show',
        payload: {
          message:
            'Query on shop: The server did not answer the write. Check the database before you run it again.',
          level: 'warning'
        }
      });
      expect(model.getAll()[0]!.status).toBe('unknown');
    });

    it('says the advice once when the message already gives it', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'query', title: 'Query on shop' }
      );
      events.length = 0;

      model.markAsUnknown('op-1', 'No answer. Check the database before you run it again.');

      expect(events).toContainEqual({
        type: 'toast:show',
        payload: {
          message: 'Query on shop: No answer. Check the database before you run it again.',
          level: 'warning'
        }
      });
    });
  });

  describe('markAsFailed', () => {
    it('sets status to failed and leaves progress where the work stopped', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'export', title: 'Failing', determinate: true }
      );
      model.updateProgress('op-1', 75, '75%');

      model.markAsFailed('op-1', 'Network timeout');

      const tasks = model.getAll();
      expect(tasks[0]!.status).toBe('failed');
      // Not zeroed: the footer row and the modal both draw the bar where it stopped, and a
      // cancel — which never touched `progress` — would otherwise render by a different rule.
      expect(tasks[0]!.progress).toBe(75);
      expect(tasks[0]!.progressDescription).toBe('Failed: Network timeout');
    });

    it('leaves an indeterminate row without a bar', () => {
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'connect', title: 'Connecting to local' }
      );

      model.markAsFailed('op-1', 'ECONNREFUSED');

      expect(model.getAll()[0]).toMatchObject({ status: 'failed', progress: null });
    });

    it('broadcasts error toast and onError events on failure', () => {
      const errorEvent = { type: 'export:error', payload: { taskId: 'op-1' } };
      model.register(
        'op-1',
        mock(() => {}),
        {
          kind: 'export',
          title: 'Export',
          determinate: true,
          onError: [errorEvent] as any
        }
      );

      model.markAsFailed('op-1', 'Disk full');

      expect(events).toContainEqual({
        type: 'toast:show',
        payload: { message: 'Export failed: Disk full', level: 'error' }
      });

      expect(events).toContainEqual(errorEvent);
    });

    it('settles the row', () => {
      model.register(
        'op-1',
        mock(() => {}),
        {
          kind: 'export',
          title: 'Export',
          determinate: true
        }
      );
      events.length = 0;

      model.markAsFailed('op-1', 'Disk full');

      expect(ofType('operation:settled')).toHaveLength(1);
      expect(ofType('operation:settled')[0].payload.operation).toMatchObject({
        status: 'failed',
        progressDescription: 'Failed: Disk full'
      });
    });

    it('does nothing for non-existent operation', () => {
      expect(() => model.markAsFailed('non-existent', 'error')).not.toThrow();
      expect(events).toEqual([]);
    });

    it('leaves a cancelled task cancelled, with no failure toast', () => {
      // Terminating a worker settles its promise on the error path, and every caller's catch
      // marks the task failed — so the user's own cancel came back a moment later as
      // "<task> failed: Worker stopped with exit code 1". A cancelled task stays cancelled.
      model.register(
        'op-1',
        mock(() => {}),
        { kind: 'export', title: 'Export orders', determinate: true }
      );
      model.updateProgress('op-1', 40, 'Exported 4,000 documents');
      model.stop('op-1');
      events.length = 0;

      model.markAsFailed('op-1', 'Worker stopped with exit code 1');

      expect(model.getAll()[0]).toMatchObject({
        status: 'cancelled',
        progressDescription: 'Cancelled by user'
      });
      expect(events).toEqual([]);
    });
  });

  describe('quiet operations', () => {
    it('cancels without a toast, but still settles', () => {
      // Request-path operations: the mutation the user is awaiting already rejects.
      model.register(
        'op-1',
        mock(() => {}),
        {
          kind: 'query',
          title: 'Query on shop',
          quiet: true
        }
      );
      events.length = 0;

      model.stop('op-1');

      expect(sideEffects()).toEqual([]);
      expect(ofType('operation:settled')).toHaveLength(1);
      expect(model.getAll()[0]!.status).toBe('cancelled');
    });

    it('fails without a toast, but still fires its onError events', () => {
      const errorEvent = { type: 'connectionTree:invalidate' } as const;
      model.register(
        'op-1',
        mock(() => {}),
        {
          kind: 'query',
          title: 'Query on shop',
          quiet: true,
          onError: [errorEvent]
        }
      );
      events.length = 0;

      model.markAsFailed('op-1', 'Cursor killed');

      expect(sideEffects()).toEqual([errorEvent]);
      expect(ofType('operation:settled')).toHaveLength(1);
    });

    it('is off by default, so long tasks keep their toasts', () => {
      const options = { kind: 'export', title: 'Export orders', determinate: true } as const;
      model.register(
        'op-1',
        mock(() => {}),
        options
      );
      events.length = 0;
      model.stop('op-1');

      model.register(
        'op-2',
        mock(() => {}),
        options
      );
      model.markAsFailed('op-2', 'Disk full');

      expect(sideEffects()).toEqual([
        { type: 'toast:show', payload: { message: 'Export orders cancelled', level: 'info' } },
        {
          type: 'toast:show',
          payload: { message: 'Export orders failed: Disk full', level: 'error' }
        }
      ]);
    });
  });

  describe('stopAll', () => {
    it('terminates every operation without a word on the bus', () => {
      // Shutdown path: toasts and lifecycle events have nobody left to reach.
      const a = mock(() => {});
      const b = mock(() => {});
      model.register('a', a, { kind: 'export', title: 'Export orders' });
      model.register('b', b, { kind: 'query', title: 'Query on shop' });
      events.length = 0;

      model.stopAll();

      expect(a).toHaveBeenCalledTimes(1);
      expect(b).toHaveBeenCalledTimes(1);
      expect(model.getAll()).toEqual([]);
      expect(events).toEqual([]);
    });

    it('keeps going when a stop function throws', () => {
      model.register(
        'a',
        () => {
          throw new Error('boom');
        },
        { kind: 'export', title: 'Export orders' }
      );
      const b = mock(() => {});
      model.register('b', b, { kind: 'query', title: 'Query on shop' });

      expect(() => model.stopAll()).not.toThrow();
      expect(b).toHaveBeenCalledTimes(1);
      expect(model.has('a')).toBe(false);
    });
  });

  describe('a cancel request and a row with no Cancel', () => {
    it('requestCancel stops a cancellable row and refuses one registered with cancellable false', () => {
      const stopA = mock(() => {});
      const stopB = mock(() => {});
      model.register('a', stopA, { kind: 'admin', title: 'A', cancellable: false });
      model.register('b', stopB, { kind: 'stats', title: 'B' });
      expect(model.requestCancel('a')).toEqual({ stopped: false, notCancellable: true });
      expect(model.requestCancel('b')).toEqual({ stopped: true });
      expect(model.requestCancel('missing')).toEqual({ stopped: false });
      expect(stopA).not.toHaveBeenCalled();
      // A disconnect, a delete and an edit still stop it.
      expect(model.stop('a')).toBe(true);
      expect(stopA).toHaveBeenCalled();
    });

    it('setNotCancellable drops the Cancel of a running row and tells the client', () => {
      model.register(
        'c',
        mock(() => {}),
        { kind: 'copy', title: 'C' }
      );
      events.length = 0;
      model.setNotCancellable('c');
      expect(model.getAll().find((op) => op.id === 'c')?.cancellable).toBe(false);
      expect(events.some((e: { type: string }) => e.type === 'operation:updated')).toBe(true);
      expect(model.requestCancel('c').stopped).toBe(false);
    });

    it('setStopOnRequestOnly: a sweep leaves the run, a requested stop ends it', () => {
      const write = mock(() => {});
      const generation = startTransportGeneration();
      runWithMCPActivityContext({ transportGeneration: generation }, () =>
        model.register('w', write, {
          kind: 'query',
          title: 'Write',
          connectionId: 'ch1',
          tabId: 'tab-w'
        })
      );
      model.setStopOnRequestOnly('w');
      // A tab close, a disconnect, a profile edit or delete and a transport end wait.
      expect(model.stopByTabId('tab-w')).toBe(0);
      expect(model.stopProfileWork('ch1', 'profile-changed')).toBe(0);
      expect(model.stopByConnectionId('ch1')).toBe(0);
      expect(model.stopByTransportGeneration(generation)).toBe(0);
      expect(write).not.toHaveBeenCalled();
      // The user's Stop and MCP `operation_cancel` still end it.
      expect(model.requestCancel('w')).toEqual({ stopped: true });
      expect(write).toHaveBeenCalledTimes(1);
    });
  });
});
