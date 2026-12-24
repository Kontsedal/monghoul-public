import { describe, expect, it } from 'bun:test';
import type { EditCapture } from '@sidecar/providers/postgresql/writes/postgresqlEditCapture';
import type { EditSnapshot } from '@sidecar/providers/postgresql/writes/postgresqlEditSnapshots';
import { PostgresqlMutations } from '@sidecar/providers/postgresql/writes/postgresqlMutations';
import {
  createProviderMutationsRouter,
  GRID_IN_SESSION_TEXT
} from '@sidecar/query/actions/providerMutations';
import { createCallerFactory } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';

/**
 * The apply route's claim: a batch runs on the revision of its read or not at all, no prepare of a
 * snapshot is taken while an apply of it runs, and a preview whose snapshot ended never claims.
 */

const CAPTURE: EditCapture = {
  relation: { oid: '16400', schema: 'sales', name: 'orders' },
  fingerprint: 'f1',
  keyAttnums: [1],
  columns: [
    { columnId: 'c0', name: 'id', attnum: 1, type: 'integer', refusal: 'key' },
    { columnId: 'c1', name: 'note', attnum: 2, type: 'text', refusal: null }
  ],
  insert: {
    fields: [
      {
        fieldId: 'a2',
        name: 'note',
        attnum: 2,
        type: 'text',
        required: false,
        hasDefault: false,
        columnId: 'c1'
      }
    ],
    refusal: null
  },
  canDelete: true,
  rows: [{ key: ['1'], tableoid: '16400', xmin: '700', ctid: '(0,1)' }],
  attributes: [
    {
      attnum: 1,
      name: 'id',
      type: 'integer',
      typeOid: 23,
      typtype: 'b',
      typcategory: 'N',
      typnamespace: 11
    },
    {
      attnum: 2,
      name: 'note',
      type: 'text',
      typeOid: 25,
      typtype: 'b',
      typcategory: 'S',
      typnamespace: 11
    }
  ]
} as unknown as EditCapture;

const SNAPSHOT: EditSnapshot = {
  operationId: 'op1',
  connectionId: 'pg1',
  revision: 3,
  database: 'shop',
  snapshotId: 'snap',
  createdAt: 0,
  capture: CAPTURE,
  tokens: ['t0'],
  rowOf: new Map([['t0', 0]]),
  bytes: 1
};

function setup(
  options: {
    /** The profile is write-protected. */
    protected?: boolean;
    /** A profile save lands while the apply reads the profile. */
    saveDuringApply?: boolean;
    /** The receipt the route finds after a restart. */
    receipt?: { sourceTabId: string };
    /** Each profile read waits on what this gives, so the reads can end in any order. */
    profileGate?: () => Promise<void>;
    /** The protection lookup of the review fails. */
    protectionFails?: boolean;
    /** The tab's Manual-commit transaction is open or opening. */
    session?: { active: boolean };
  } = {}
) {
  const { saveDuringApply = true } = options;
  let live = true;
  let revision = 3;
  const mutations = new PostgresqlMutations({
    snapshots: { snapshot: (id) => (live && id === 'op1' ? SNAPSHOT : undefined) },
    fingerprint: async () => 'f1'
  });
  const runs: { configRevision: number; mutationId: string }[] = [];
  const router = createProviderMutationsRouter({
    workspaceModel: {
      getTab: async () =>
        ({
          type: 'provider-query',
          connectionId: 'pg1',
          result: { operationId: 'op1' }
        }) as never
    },
    providerOf: async () => 'postgresql',
    edits: { view: () => ({ editable: false, refusal: 'expired' }) },
    currentRevision: () => revision,
    ...(options.session ? { sessions: { active: () => options.session!.active } } : {}),
    mutations,
    apply: {
      protectionOf: async () => {
        if (options.protectionFails) throw new Error('the profile read failed');
        return { name: 'pg', writeProtected: options.protected === true };
      },
      profile: async () => {
        await options.profileGate?.();
        // A profile save lands while the apply reads the profile and its secrets.
        if (saveDuringApply) revision = 4;
        return {
          id: 'pg1',
          target: { revision, config: { queryTimeoutMs: 1000 } },
          ...(options.protected ? { writeProtection: { enabled: true } } : {})
        } as never;
      },
      run: async (input) => {
        runs.push({ configRevision: input.configRevision, mutationId: input.request.mutationId });
        mutations.release(input.request.mutationId);
        return {
          state: 'completed',
          operationId: input.operationId,
          status: 'success',
          result: {}
        } as never;
      },
      receiptOf: () =>
        options.receipt
          ? ({
              sourceTabId: options.receipt.sourceTabId,
              targetConnectionId: 'pg1',
              targetDatabase: 'shop',
              configRevision: 3
            } as never)
          : null
    }
  });
  const caller = createCallerFactory(router)({});
  return {
    caller,
    mutations,
    runs,
    endSnapshot: () => {
      live = false;
    },
    setRevision: (r: number) => {
      revision = r;
    }
  };
}

const insert = {
  kind: 'insert' as const,
  draftId: 'd1',
  values: { a2: { kind: 'value' as const, text: 'x' } }
};

const appCode = (error: unknown) => (error as { cause?: { code?: string } }).cause?.code ?? null;

describe("the tab's open transaction", () => {
  it('refuses a prepare and an apply while it is open, and runs nothing', async () => {
    const session = { active: false };
    const { caller, runs } = setup({ session });
    const p = await caller.prepare({
      tabId: 'tab1',
      operationId: 'op1',
      snapshotId: 'snap',
      changes: [insert]
    });
    session.active = true;
    const apply = await rejection(
      caller.applyBatch({
        tabId: 'tab1',
        previewId: p.previewId,
        expectedDigest: p.digest,
        operationId: 'A'
      })
    );
    expect(apply).toMatchObject({ code: 'CONFLICT', message: GRID_IN_SESSION_TEXT });
    const prepare = await rejection(
      caller.prepare({ tabId: 'tab1', operationId: 'op1', snapshotId: 'snap', changes: [insert] })
    );
    expect(prepare).toMatchObject({ code: 'CONFLICT', message: GRID_IN_SESSION_TEXT });
    expect(runs).toEqual([]);
  });
});

describe('the apply route claims a live snapshot once', () => {
  it('a profile saved during the apply stops the batch before it runs', async () => {
    const { caller, runs } = setup();
    const p = await caller.prepare({
      tabId: 'tab1',
      operationId: 'op1',
      snapshotId: 'snap',
      changes: [insert]
    });
    const error = await rejection(
      caller.applyBatch({
        tabId: 'tab1',
        previewId: p.previewId,
        expectedDigest: p.digest,
        operationId: 'A'
      })
    );
    expect(appCode(error)).toBe('EDIT_SNAPSHOT_EXPIRED');
    expect(runs).toEqual([]);
  });

  it('no prepare while an apply of the snapshot runs, and no claim after it ended', async () => {
    const { caller, runs, endSnapshot, mutations } = setup();
    const p1 = await caller.prepare({
      tabId: 'tab1',
      operationId: 'op1',
      snapshotId: 'snap',
      changes: [insert]
    });
    expect(mutations.claim('tab1', p1.previewId, 'A', p1.digest).kind).toBe('claimed');
    // A second window reviews the same draft while A runs: refused.
    const during = await rejection(
      caller.prepare({ tabId: 'tab1', operationId: 'op1', snapshotId: 'snap', changes: [insert] })
    );
    expect(appCode(during)).toBe('MUTATION_CONSUMED');
    mutations.release(p1.previewId);
    // A preview made before the snapshot ended cannot claim after it (a write, a commit, a rerun).
    const p2 = await caller.prepare({
      tabId: 'tab1',
      operationId: 'op1',
      snapshotId: 'snap',
      changes: [insert]
    });
    endSnapshot();
    const after = await rejection(
      caller.applyBatch({
        tabId: 'tab1',
        previewId: p2.previewId,
        expectedDigest: p2.digest,
        operationId: 'B'
      })
    );
    expect(appCode(after)).toBe('EDIT_SNAPSHOT_EXPIRED');
    expect(runs).toEqual([]);
  });
});

describe('the apply route: protected profiles, ended snapshots and restarts', () => {
  it('a protected connection says so at prepare, and refuses a batch with no confirm', async () => {
    const { caller, runs } = setup({ protected: true, saveDuringApply: false });
    const p = await caller.prepare({
      tabId: 'tab1',
      operationId: 'op1',
      snapshotId: 'snap',
      changes: [insert]
    });
    expect(p.writeProtected).toBe(true);
    const error = await rejection(
      caller.applyBatch({
        tabId: 'tab1',
        previewId: p.previewId,
        expectedDigest: p.digest,
        operationId: 'A'
      })
    );
    expect((error as { code?: string }).code).toBe('FORBIDDEN');
    expect(runs).toEqual([]);
    // The refused claim ended its preview: nothing runs on it, a new review must follow.
    const again = await rejection(
      caller.applyBatch({
        tabId: 'tab1',
        previewId: p.previewId,
        expectedDigest: p.digest,
        operationId: 'B',
        confirmedProtection: true
      })
    );
    expect(appCode(again)).toBe('PREVIEW_EXPIRED');
    expect(runs).toEqual([]);
  });

  it('a preview whose snapshot ended cannot claim, also when the route did not look first', async () => {
    const { caller, mutations, endSnapshot } = setup({ saveDuringApply: false });
    const p = await caller.prepare({
      tabId: 'tab1',
      operationId: 'op1',
      snapshotId: 'snap',
      changes: [insert]
    });
    endSnapshot();
    expect(() => mutations.claim('tab1', p.previewId, 'A', p.digest)).toThrow();
  });

  it("after a restart, only the same tab's receipt answers an unknown preview", async () => {
    const other = setup({ saveDuringApply: false, receipt: { sourceTabId: 'tab2' } });
    const refused = await rejection(
      other.caller.applyBatch({
        tabId: 'tab1',
        previewId: 'gone',
        expectedDigest: 'a'.repeat(64),
        operationId: 'A'
      })
    );
    expect(appCode(refused)).toBe('PREVIEW_EXPIRED');
    expect(other.runs).toEqual([]);
    const same = setup({ saveDuringApply: false, receipt: { sourceTabId: 'tab1' } });
    await same.caller.applyBatch({
      tabId: 'tab1',
      previewId: 'gone',
      expectedDigest: 'a'.repeat(64),
      operationId: 'A'
    });
    expect(same.runs).toHaveLength(1);
  });
});

describe('the apply route: a repeated operation ID on a protected profile', () => {
  it('a second request under the same operation ID on a protected profile is FORBIDDEN too, and runs nothing', async () => {
    // One gate a profile read: the second request's read ends first.
    const gates: (() => void)[] = [];
    const profileGate = () =>
      new Promise<void>((resolve) => {
        gates.push(resolve);
      });
    const { caller, runs } = setup({ protected: true, saveDuringApply: false, profileGate });
    const p = await caller.prepare({
      tabId: 'tab1',
      operationId: 'op1',
      snapshotId: 'snap',
      changes: [insert]
    });
    // Neither request confirms the write; the second is a retry of the first (a double-click).
    const ask = () =>
      rejection<{ code?: string }>(
        caller.applyBatch({
          tabId: 'tab1',
          previewId: p.previewId,
          expectedDigest: p.digest,
          operationId: 'A'
        })
      );
    const first = ask();
    while (gates.length < 1) await Bun.sleep(1);
    const second = ask();
    while (gates.length < 2) await Bun.sleep(1);
    gates[1]!();
    await Bun.sleep(10);
    gates[0]!();
    const [a, b] = await Promise.all([first, second]);
    expect(a.code).toBe('FORBIDDEN');
    expect(b.code).toBe('FORBIDDEN');
    expect(runs).toEqual([]);
  });
});

describe('the apply route: a retry on a changed profile revision', () => {
  it('a same-ID retry on a changed profile revision is refused too, and runs nothing', async () => {
    const gates: (() => void)[] = [];
    const profileGate = () =>
      new Promise<void>((resolve) => {
        gates.push(resolve);
      });
    const { caller, runs, setRevision } = setup({ saveDuringApply: false, profileGate });
    const p = await caller.prepare({
      tabId: 'tab1',
      operationId: 'op1',
      snapshotId: 'snap',
      changes: [insert]
    });
    const ask = () =>
      rejection(
        caller.applyBatch({
          tabId: 'tab1',
          previewId: p.previewId,
          expectedDigest: p.digest,
          operationId: 'A'
        })
      );
    const first = ask();
    while (gates.length < 1) await Bun.sleep(1);
    const second = ask();
    while (gates.length < 2) await Bun.sleep(1);
    // A profile save lands while both requests read the profile; the retry's read ends first.
    setRevision(4);
    gates[1]!();
    await Bun.sleep(10);
    gates[0]!();
    const [a, b] = await Promise.all([first, second]);
    expect(appCode(a)).toBe('EDIT_SNAPSHOT_EXPIRED');
    expect(appCode(b)).toBe('EDIT_SNAPSHOT_EXPIRED');
    expect(runs).toEqual([]);
  });
});

describe('the review routes', () => {
  it('a discard that names an older preview keeps the newer preview of the tab', async () => {
    const { caller } = setup({ saveDuringApply: false });
    const prepare = () =>
      caller.prepare({ tabId: 'tab1', operationId: 'op1', snapshotId: 'snap', changes: [insert] });
    const older = await prepare();
    const newer = await prepare();
    await caller.discard({ tabId: 'tab1', previewId: older.previewId });
    const outcome = await caller.applyBatch({
      tabId: 'tab1',
      previewId: newer.previewId,
      expectedDigest: newer.digest,
      operationId: 'A'
    });
    expect(outcome.status).toBe('success');
  });

  it('a discard with no preview ID ends the preview of the tab', async () => {
    const { caller, runs } = setup({ saveDuringApply: false });
    const p = await caller.prepare({
      tabId: 'tab1',
      operationId: 'op1',
      snapshotId: 'snap',
      changes: [insert]
    });
    await caller.discard({ tabId: 'tab1' });
    const gone = await rejection(
      caller.applyBatch({
        tabId: 'tab1',
        previewId: p.previewId,
        expectedDigest: p.digest,
        operationId: 'A'
      })
    );
    expect(appCode(gone)).toBe('PREVIEW_EXPIRED');
    expect(runs).toEqual([]);
  });

  it('a failed protection lookup asks the confirm (writeProtected true)', async () => {
    const { caller } = setup({ saveDuringApply: false, protectionFails: true });
    const p = await caller.prepare({
      tabId: 'tab1',
      operationId: 'op1',
      snapshotId: 'snap',
      changes: [insert]
    });
    expect(p.writeProtected).toBe(true);
    expect(p.connectionName).toBe('');
  });
});
