import type { SqlOffsets } from '@renderer/platform/services/platform';
import { createRedisConsoleLane } from '@renderer/workspace/providers/redis/redisConsoleLane';
import {
  REDIS_STILL_SAVING,
  REDIS_TEXT_CHANGED,
  type RedisExecuteVars
} from '@renderer/workspace/providers/redis/redisRunPrepare';
import { REVIEW_AGAIN_TEXT } from '@renderer/workspace/providers/redis/redisWriteConfirm';
import {
  createRunSubmissions,
  type ExecuteVars,
  type ProviderExecuteVars,
  type RunConnection,
  type RunEnv,
  type ScriptExecuteVars,
  UNAVAILABLE
} from '@renderer/workspace/providers/runSubmissions';
import { createSaveLanes } from '@renderer/workspace/providers/saveLanes';
import type { ProfileSummary } from '@shared/providers/mongodb/mongoProfileInput';
import {
  AUTO_RUN_SKIPPED_TEXT,
  type ProviderQueryTab,
  type ProviderRunAnswer
} from '@shared/providers/providerTab';
import type { RedisTab } from '@shared/providers/redis/redisTab';
import type { RedisWriteReview } from '@shared/providers/redis/redisWriteReview';
import type { SqlWriteReview } from '@shared/providers/sql/sqlWriteReview';
import {
  type EditorSelection,
  SELECTION_MISMATCH_TEXT,
  SEVERAL_SELECTIONS_TEXT
} from '@shared/query/querySelection';
import type { QueryTab } from '@shared/types';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The window's Run action. A fake sidecar answers `tab.execute`, `tab.stopOperation` and
 * `tab.setCode` when the test lets it.
 */
const TAB = {
  id: 't1',
  type: 'query',
  code: 'db.orders.find()',
  connectionId: 'c1',
  dbName: 'shop'
} as QueryTab;

const OPEN: RunConnection = { id: 'c1', name: 'Local' };
const PROTECTED: RunConnection = {
  id: 'c1',
  name: 'Prod',
  writeProtection: { enabled: true },
  configRevision: 3
};

function lostReply(): Error {
  // What the tRPC client throws when the request got no answer: no `data` from the sidecar.
  return Object.assign(new Error('Failed to fetch'), {
    name: 'TRPCClientError',
    cause: new TypeError('Failed to fetch')
  });
}

function refusal(message: string): Error {
  return Object.assign(new Error(message), {
    name: 'TRPCClientError',
    data: { code: 'FORBIDDEN' }
  });
}

/** A PostgreSQL draft. */
const DRAFT = {
  id: 'd1',
  type: 'provider-query',
  connectionId: 'p1',
  providerId: 'postgresql',
  request: {
    version: 1,
    providerId: 'postgresql',
    kind: 'sql',
    database: 'shop',
    schema: null,
    text: 'SELECT 1; SELECT 2',
    parameters: []
  },
  requestRevision: 4,
  resultLimit: 500,
  view: 'table',
  table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 100 }
} as unknown as ProviderQueryTab;

const SUMMARY: ProfileSummary = {
  id: 'p1',
  providerId: 'postgresql',
  name: 'Warehouse',
  color: null,
  sortOrder: 0,
  configRevision: 2,
  availability: 'available'
};

function setup(
  opts: {
    tab?: QueryTab | ProviderQueryTab | RedisTab | null;
    connection?: RunConnection | null;
    buffer?: string;
    lostReplyCheckMs?: number;
    /** The draft's profile summary; `null` for a deleted profile. */
    summary?: ProfileSummary | null;
    /** What the password prompt answers, in order. */
    passwords?: boolean[];
    offsets?: SqlOffsets;
    /** The operation of the tab's stored executing mark. */
    marked?: string;
    /** The pending grid edits' answer: false keeps them and runs nothing. */
    beforeRun?: (tabId: string) => Promise<boolean | (() => void)>;
    /** The MongoDB editor's selection. */
    selection?: EditorSelection;
  } = {}
) {
  /** The IDs the sidecar's operations list answers as running; `listFails` makes it reject. */
  const sidecarRunning = new Set<string>();
  const list = { fails: false };
  const executes: ExecuteVars[] = [];
  const answers: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];
  let holdExecute = false;
  const setCode = vi.fn(async (_vars: unknown) => ({ status: 'saved' as const, revision: 1 }));
  const stop = vi.fn(async (_vars: { operationId: string }) => ({ stopped: true }));
  const confirm = vi.fn(async (_o: unknown) => true);
  const toastError = vi.fn();
  const providerExecutes: ProviderExecuteVars[] = [];
  /** What the next draft sends answer: an error to throw, or the statement's place. */
  const providerAnswers: Array<
    Error | ProviderRunAnswer['statement'] | Promise<ProviderRunAnswer['statement']>
  > = [];
  const asks: ProfileSummary[] = [];
  /** What the review route answers next: a review, or an error to throw. */
  const reviews: Array<SqlWriteReview | Error> = [];
  const reviewAsks: unknown[] = [];
  /** The sends and the review asks of Run script. */
  const scriptExecutes: ScriptExecuteVars[] = [];
  const scriptReviewAsks: unknown[] = [];
  const caretRuns: string[] = [];
  const passwords = [...(opts.passwords ?? [])];
  /** The clock a review's token end is read against; a case moves it. */
  const clock = { now: NOW };
  let n = 0;
  vi.spyOn(crypto, 'randomUUID').mockImplementation(
    () =>
      `00000000-0000-4000-8000-00000000000${++n}` as `${string}-${string}-${string}-${string}-${string}`
  );
  /** A draft's save answers the next revision. */
  const setRequest = vi.fn(async (vars: { expectedRequestRevision: number }) => ({
    status: 'saved' as const,
    requestRevision: vars.expectedRequestRevision + 1
  }));
  /** The Redis console's saves and Run sends. */
  const consoleSaves: unknown[] = [];
  const redisExecutes: RedisExecuteVars[] = [];
  /** The range of the command each Redis answer names. */
  const redisStatement = { startUtf16: 0, endUtf16: 0 };
  /** While `on`, each Redis send waits for its release, in order. */
  const redisHold = { on: false, releases: [] as Array<() => void> };
  /** What the next Redis sends answer: an error to throw, else success. */
  const redisAnswers: Error[] = [];
  /** What the Redis review route answers next: a review, or an error to throw. */
  const redisReviews: Array<RedisWriteReview | Error> = [];
  const redisReviewAsks: unknown[] = [];
  /** While `wait` is set, the Redis review route answers after it. */
  const redisReviewGate: { wait: Promise<void> | null } = { wait: null };
  const consoleLane = createRedisConsoleLane(
    {
      saveConsole: async (vars) => {
        consoleSaves.push(vars);
        return { status: 'saved', requestRevision: vars.expectedRequestRevision + 1 };
      }
    },
    0
  );
  const lanes = createSaveLanes({
    setCode: (vars) => setCode(vars),
    setContent: async () => undefined,
    setRequest: (vars) => setRequest(vars),
    setBuilderState: async () => undefined
  });
  const env: RunEnv = {
    lanes,
    consoleLane,
    executeRedis: async (vars) => {
      redisExecutes.push(vars);
      const refused = redisAnswers.shift();
      if (refused) throw refused;
      const statement = { ...redisStatement };
      if (redisHold.on) await new Promise<void>((release) => redisHold.releases.push(release));
      return {
        operationId: vars.operationId,
        status: 'success',
        result: {} as never,
        statement
      };
    },
    ...(opts.beforeRun ? { beforeRun: opts.beforeRun } : {}),
    record: async () => (opts.tab === undefined ? TAB : opts.tab),
    connection: async () => (opts.connection === null ? undefined : (opts.connection ?? OPEN)),
    code: () => opts.buffer,
    confirm,
    toastError,
    execute: (vars) => {
      executes.push(vars);
      if (!holdExecute) return Promise.resolve({ success: true });
      return new Promise((resolve, reject) =>
        answers.push({ resolve: () => resolve({ success: true }), reject })
      );
    },
    stop,
    runningOperations: async () => {
      if (list.fails) throw new Error('the sidecar is restarting');
      return new Set(sidecarRunning);
    },
    providerProfile: async () => (opts.summary === null ? undefined : (opts.summary ?? SUMMARY)),
    askPassword: async (profile) => {
      asks.push(profile);
      return passwords.shift() ?? false;
    },
    sqlOffsets: () => opts.offsets,
    querySelection: () => opts.selection,
    markedRun: () => opts.marked,
    onCaretRun: (tabId) => {
      caretRuns.push(tabId);
    },
    prepareRedisReview: async (vars) => {
      redisReviewAsks.push(vars);
      if (redisReviewGate.wait) await redisReviewGate.wait;
      const next = redisReviews.shift();
      if (next instanceof Error) throw next;
      return next ?? REDIS_REVIEW;
    },
    prepareWriteReview: async (vars) => {
      reviewAsks.push(vars);
      const next = reviews.shift();
      if (next instanceof Error) throw next;
      return next ?? REVIEW;
    },
    prepareScriptReview: async (vars) => {
      scriptReviewAsks.push(vars);
      const next = reviews.shift();
      if (next instanceof Error) throw next;
      return next ?? REVIEW;
    },
    executeScript: async (vars) => {
      scriptExecutes.push(vars);
      const next = providerAnswers.shift();
      if (next instanceof Error) throw next;
      return {
        operationId: vars.operationId,
        status: 'success',
        result: {} as never,
        statement: (next as ProviderRunAnswer['statement'] | undefined) ?? {
          sourceStartUtf16: vars.selectionStart,
          sourceEndUtf16: vars.selectionEnd,
          prefixUtf16: 0
        }
      };
    },
    executeProvider: async (vars) => {
      providerExecutes.push(vars);
      const shifted = providerAnswers.shift();
      const next = shifted instanceof Promise ? await shifted : shifted;
      if (next instanceof Error) throw next;
      return {
        operationId: vars.operationId,
        status: 'success',
        result: {} as never,
        statement: next ?? { sourceStartUtf16: 0, sourceEndUtf16: 8, prefixUtf16: 0 }
      };
    }
  };
  const runs = createRunSubmissions(env, {
    lostReplyCheckMs: opts.lostReplyCheckMs ?? 60_000,
    now: () => clock.now
  });
  return {
    runs,
    lanes,
    consoleLane,
    consoleSaves,
    redisExecutes,
    redisStatement,
    redisHold,
    redisAnswers,
    redisReviews,
    redisReviewAsks,
    redisReviewGate,
    executes,
    providerExecutes,
    providerAnswers,
    reviews,
    reviewAsks,
    scriptExecutes,
    scriptReviewAsks,
    caretRuns,
    asks,
    answers,
    hold: () => {
      holdExecute = true;
    },
    setCode,
    setRequest,
    stop,
    confirm,
    toastError,
    sidecarRunning,
    list,
    clock
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the Run action', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('sends the run keyed by a new operation ID and keeps it in `running` until its answer', async () => {
    const s = setup();
    s.hold();
    const ran = s.runs.execute('t1');
    await tick();
    expect(s.executes).toEqual([{ id: 't1', operationId: '00000000-0000-4000-8000-000000000001' }]);
    expect(s.runs.running.value.get('t1')).toBe('00000000-0000-4000-8000-000000000001');
    s.answers[0]?.resolve();
    expect(await ran).toBe('ran');
    expect(s.runs.running.value.has('t1')).toBe(false);
  });

  it("a tab's guard stops every run but the run on open, until it unregisters", async () => {
    const s = setup();
    const check = vi.fn(() => true);
    const unregister = s.runs.guard('t1', check);
    expect(await s.runs.execute('t1')).toBe('notRun');
    expect(await s.runs.execute('t1', { explain: true })).toBe('notRun');
    expect(s.executes).toEqual([]);
    expect(check).toHaveBeenLastCalledWith({ explain: true });
    // The run on open does not ask: the sidecar skips a run it refuses.
    await s.runs.execute('t1', { origin: 'autoRun' });
    expect(check).toHaveBeenCalledTimes(2);
    unregister();
    expect(await s.runs.execute('t1')).toBe('ran');
    expect(s.executes).toHaveLength(2);
  });

  it('waits for the code on the wire and runs nothing when it does not save', async () => {
    const s = setup();
    let land: () => void = () => {};
    s.setCode.mockImplementationOnce(
      () => new Promise((resolve) => (land = () => resolve({ status: 'saved', revision: 1 })))
    );
    s.lanes.submitCode('t1', 'db.orders.find({ new: true })');
    const ran = s.runs.execute('t1');
    await tick();
    expect(s.executes).toEqual([]);
    land();
    expect(await ran).toBe('ran');
    expect(s.executes).toHaveLength(1);

    s.setCode.mockRejectedValue(new Error('disk full'));
    s.lanes.submitCode('t1', 'db.orders.find({ newer: true })');
    expect(await s.runs.execute('t1')).toBe('notRun');
    expect(s.toastError).toHaveBeenCalledWith(
      'The query was not run',
      'The query could not be saved'
    );
    expect(s.executes).toHaveLength(1);
  });

  it('a conflict on the code stops the Run too', async () => {
    const s = setup();
    s.setCode.mockResolvedValueOnce({ status: 'conflict', revision: 2, code: 'theirs' } as never);
    s.lanes.submitCode('t1', 'mine');
    expect(await s.runs.execute('t1')).toBe('notRun');
    expect(s.toastError).toHaveBeenCalledWith(
      'The query was not run',
      'The query was saved from elsewhere while you edited it'
    );
    expect(s.executes).toEqual([]);
  });

  it('does nothing for a tab with no target, or not a query tab', async () => {
    expect(await setup({ tab: { ...TAB, dbName: '' } }).runs.execute('t1')).toBe('notRun');
    const none = setup({ tab: null });
    expect(await none.runs.execute('t1')).toBe('notRun');
    expect(none.executes).toEqual([]);
  });

  it('runs nothing, and says why, for a tab whose profile is gone', async () => {
    const s = setup({ connection: null, buffer: 'db.orders.find({ a: 1 })' });
    expect(await s.runs.execute('t1')).toBe('notRun');
    expect(s.toastError).toHaveBeenCalledWith('The query was not run', UNAVAILABLE);
    expect(s.executes).toEqual([]);
    expect(s.setCode).not.toHaveBeenCalled();
  });

  it('runs nothing for an auto-run of a tab whose profile is gone either', async () => {
    const s = setup({ connection: null });
    expect(await s.runs.execute('t1', { origin: 'autoRun' })).toBe('notRun');
    expect(s.executes).toEqual([]);
  });

  it('asks the write confirm on a protected scope and sends the digest of the text it showed', async () => {
    const s = setup({ connection: PROTECTED, buffer: 'db.orders.deleteMany({})' });
    expect(await s.runs.execute('t1')).toBe('ran');
    expect(s.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Write-Protected Connection',
        protection: expect.objectContaining({
          connectionName: 'Prod',
          dbName: 'shop',
          collectionName: 'orders',
          operations: ['deleteMany']
        })
      })
    );
    const digest = await writeConfirmationDigest({
      connectionId: 'c1',
      configRevision: 3,
      database: 'shop',
      code: 'db.orders.deleteMany({})'
    });
    expect(s.executes[0]).toMatchObject({ confirmedWrite: { digest } });
  });

  it('the pending edits are asked last, after the confirm and the save', async () => {
    // A Cancel of the pending edits runs nothing.
    const kept = vi.fn(async () => false);
    const cancelled = setup({ beforeRun: kept });
    expect(await cancelled.runs.execute('t1')).toBe('notRun');
    expect(cancelled.executes).toEqual([]);
    expect(kept).toHaveBeenCalledWith('t1');
    // A No in the write confirm stops the run before the edits are asked: they stay.
    const asked = vi.fn(async () => true);
    const declined = setup({
      connection: PROTECTED,
      buffer: 'db.orders.deleteMany({})',
      beforeRun: asked
    });
    declined.confirm.mockResolvedValueOnce(false);
    expect(await declined.runs.execute('t1')).toBe('notRun');
    expect(asked).not.toHaveBeenCalled();
    // A save that fails stops it too, before the question.
    const unsaved = vi.fn(async () => true);
    const failing = setup({ beforeRun: unsaved });
    failing.setCode.mockRejectedValue(new Error('disk full'));
    failing.lanes.submitCode('t1', 'db.orders.find({ a: 1 })');
    expect(await failing.runs.execute('t1')).toBe('notRun');
    expect(unsaved).not.toHaveBeenCalled();
    // The answer yes runs once, after the confirm.
    const yes = vi.fn(async () => true);
    const ran = setup({
      connection: PROTECTED,
      buffer: 'db.orders.deleteMany({})',
      beforeRun: yes
    });
    expect(await ran.runs.execute('t1')).toBe('ran');
    expect(ran.confirm.mock.invocationCallOrder[0]!).toBeLessThan(yes.mock.invocationCallOrder[0]!);
  });

  it('Reload rows runs with the draft kept, so it asks nothing about the pending edits', async () => {
    const asked = vi.fn(async () => false);
    const s = setup({ beforeRun: asked });
    expect(await s.runs.execute('t1', { keepDraft: true })).toBe('ran');
    expect(asked).not.toHaveBeenCalled();
    expect(s.executes).toHaveLength(1);
  });

  it('a declined confirm sends nothing', async () => {
    const s = setup({ connection: PROTECTED, buffer: 'db.orders.deleteMany({})' });
    s.confirm.mockResolvedValueOnce(false);
    expect(await s.runs.execute('t1')).toBe('notRun');
    expect(s.executes).toEqual([]);
  });

  it('an auto-run asks no confirm and says it is one; Load more sends its limit', async () => {
    const s = setup({ connection: PROTECTED, buffer: 'db.orders.deleteMany({})' });
    await s.runs.execute('t1', { origin: 'autoRun' });
    await s.runs.execute('t1', { resultLimit: 500 });
    expect(s.confirm).toHaveBeenCalledTimes(1);
    expect(s.executes[0]).toEqual({
      id: 't1',
      operationId: expect.any(String),
      origin: 'autoRun'
    });
    expect(s.executes[1]).toMatchObject({ resultLimit: 500 });
    expect(s.executes[1]).not.toHaveProperty('origin');
  });

  it('a refused run toasts and hands `running` back to the run still going', async () => {
    const s = setup();
    s.hold();
    void s.runs.execute('t1');
    await tick();
    const ran = s.runs.execute('t1');
    await tick();
    expect(s.runs.running.value.get('t1')).toBe('00000000-0000-4000-8000-000000000002');
    s.answers[1]?.reject(refusal('Write protection blocked: deleteMany'));
    expect(await ran).toBe('refused');
    expect(s.toastError).toHaveBeenCalledWith(
      'Failed to execute query',
      'Write protection blocked: deleteMany'
    );
    expect(s.runs.running.value.get('t1')).toBe('00000000-0000-4000-8000-000000000001');
  });

  it('a lost reply keeps the run until its completion event names it, and sends nothing again', async () => {
    const s = setup();
    s.hold();
    const ran = s.runs.execute('t1');
    await tick();
    s.answers[0]?.reject(lostReply());
    expect(await ran).toBe('ran');
    expect(s.toastError).not.toHaveBeenCalled();
    expect(s.runs.running.value.get('t1')).toBe('00000000-0000-4000-8000-000000000001');
    s.runs.completed('t1', 'some-other-run');
    expect(s.runs.running.value.has('t1')).toBe(true);
    s.runs.completed('t1', '00000000-0000-4000-8000-000000000001');
    expect(s.runs.running.value.has('t1')).toBe(false);
    expect(s.executes).toHaveLength(1);
  });

  it('a rejection with no answer that is not a failed fetch is a refusal, not a lost reply', async () => {
    const s = setup();
    s.hold();
    const ran = s.runs.execute('t1');
    await tick();
    s.answers[0]?.reject(
      Object.assign(new Error('sidecar said no'), {
        name: 'TRPCClientError',
        cause: new Error('sidecar said no')
      })
    );
    expect(await ran).toBe('refused');
    expect(s.runs.running.value.has('t1')).toBe(false);
  });

  it('a lost reply ends once the operations list no longer runs its ID; a failed check tries again', async () => {
    const s = setup({ lostReplyCheckMs: 5 });
    s.hold();
    const ran = s.runs.execute('t1');
    await tick();
    const id = '00000000-0000-4000-8000-000000000001';
    s.sidecarRunning.add(id);
    s.answers[0]?.reject(lostReply());
    expect(await ran).toBe('ran');
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Still running on the sidecar: it stays.
    expect(s.runs.running.value.get('t1')).toBe(id);
    s.list.fails = true;
    s.sidecarRunning.delete(id);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.runs.running.value.has('t1')).toBe(true);
    s.list.fails = false;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.runs.running.value.has('t1')).toBe(false);
    expect(s.executes).toHaveLength(1);
  });

  it('a Stop of a lost run, or one the sidecar does not run, ends it at the answer', async () => {
    const s = setup();
    s.hold();
    void s.runs.execute('t1');
    await tick();
    s.answers[0]?.reject(lostReply());
    await tick();
    s.runs.stop('t1');
    await tick();
    expect([s.runs.running.value.has('t1'), s.runs.stopping.value.has('t1')]).toEqual([
      false,
      false
    ]);

    // An answered-later run of this window, whose Stop says nothing was stopped, ends too.
    void s.runs.execute('t2');
    await tick();
    s.stop.mockResolvedValueOnce({ stopped: false });
    s.runs.stop('t2');
    await tick();
    expect(s.runs.stopping.value.has('t2')).toBe(false);
  });

  it('a named start of a newer run ends the older runs seen on the tab', async () => {
    const s = setup();
    s.runs.started('t1', 'op-assistant');
    expect(s.runs.running.value.get('t1')).toBe('op-assistant');
    // The user's Run supersedes it on the sidecar, which sends no completion for it.
    await s.runs.execute('t1');
    s.runs.started('t1', '00000000-0000-4000-8000-000000000001');
    s.runs.completed('t1', '00000000-0000-4000-8000-000000000001');
    expect(s.runs.running.value.has('t1')).toBe(false);
    // A start on another tab ends nothing here.
    s.runs.started('t2', 'op-a');
    s.runs.started('t3', 'op-b');
    expect(s.runs.running.value.get('t2')).toBe('op-a');
  });

  it('a failure before the send toasts and answers notRun; it never rejects', async () => {
    const s = setup({ connection: PROTECTED, buffer: 'db.orders.deleteMany({})' });
    s.confirm.mockRejectedValueOnce(new Error('the dialog closed'));
    await expect(s.runs.execute('t1')).resolves.toBe('notRun');
    expect(s.toastError).toHaveBeenCalledWith('The query was not run', 'the dialog closed');
    expect(s.executes).toEqual([]);
  });

  it('a record read that fails is a Run that did not run', async () => {
    const s = setup();
    const runs = createRunSubmissions({
      ...({} as RunEnv),
      lanes: s.lanes,
      record: async () => {
        throw new Error('[olas] prefetch called before any root has subscribed');
      },
      toastError: s.toastError
    } as RunEnv);
    await expect(runs.execute('t1')).resolves.toBe('notRun');
    expect(s.toastError).toHaveBeenCalledWith(
      'The query was not run',
      '[olas] prefetch called before any root has subscribed'
    );
  });

  it('when the newest run is stopping, `running` shows no run, not an older one', async () => {
    const s = setup();
    s.hold();
    void s.runs.execute('t1');
    await tick();
    void s.runs.execute('t1');
    await tick();
    s.runs.stop('t1');
    expect(s.stop).toHaveBeenCalledWith({ operationId: '00000000-0000-4000-8000-000000000002' });
    expect(s.runs.running.value.has('t1')).toBe(false);
  });

  it('Stop sends the cancel of the newest run, and `stopping` shows until the answer', async () => {
    const s = setup();
    s.hold();
    void s.runs.execute('t1');
    await tick();
    let stopped: () => void = () => {};
    s.stop.mockImplementationOnce(
      () => new Promise((resolve) => (stopped = () => resolve({ stopped: true })))
    );
    s.runs.stop('t1');
    expect(s.stop).toHaveBeenCalledWith({ operationId: '00000000-0000-4000-8000-000000000001' });
    expect([s.runs.running.value.has('t1'), s.runs.stopping.value.has('t1')]).toEqual([
      false,
      true
    ]);
    stopped();
    await tick();
    // A run of this window ends with its own answer.
    expect(s.runs.stopping.value.has('t1')).toBe(true);
    s.answers[0]?.resolve();
    await tick();
    expect(s.runs.stopping.value.has('t1')).toBe(false);
  });

  it('a failed Stop toasts and shows the run again', async () => {
    const s = setup();
    s.hold();
    void s.runs.execute('t1');
    await tick();
    s.stop.mockRejectedValueOnce(new Error('gone'));
    s.runs.stop('t1');
    await tick();
    expect(s.toastError).toHaveBeenCalledWith('Failed to stop operation', 'gone');
    expect(s.runs.running.value.has('t1')).toBe(true);
  });

  it('a run seen through its events shows, stops by its ID and ends with its own completion', async () => {
    const s = setup();
    s.runs.started('t1', 'op-elsewhere');
    expect(s.runs.running.value.get('t1')).toBe('op-elsewhere');
    s.runs.completed('t1', 'op-other');
    expect(s.runs.running.value.get('t1')).toBe('op-elsewhere');
    s.runs.stop('t1');
    expect(s.stop).toHaveBeenCalledWith({ operationId: 'op-elsewhere' });
    await tick();
    // Its Stop answered, and nothing else will end it here.
    expect(s.runs.stopping.value.has('t1')).toBe(false);
  });

  it('a run seen with no ID shows until a completion with no ID, and cannot be stopped', () => {
    const s = setup();
    s.runs.started('t1');
    expect(s.runs.running.value.has('t1')).toBe(true);
    s.runs.stop('t1');
    expect(s.stop).not.toHaveBeenCalled();
    s.runs.completed('t1', 'op-named');
    expect(s.runs.running.value.has('t1')).toBe(true);
    s.runs.completed('t1');
    expect(s.runs.running.value.has('t1')).toBe(false);
  });

  it('a completion with no ID ends the runs seen on the tab, not the runs of this window', async () => {
    const s = setup();
    s.hold();
    void s.runs.execute('t1');
    await tick();
    s.runs.started('t2', 'op-assistant');
    s.runs.completed('t2');
    expect(s.runs.running.value.has('t2')).toBe(false);
    s.runs.completed('t1');
    expect(s.runs.running.value.get('t1')).toBe('00000000-0000-4000-8000-000000000001');
  });

  it('an adopted run shows, and ends when the operations list no longer runs it', async () => {
    const s = setup({ lostReplyCheckMs: 5 });
    s.sidecarRunning.add('op-before');
    s.runs.adopt('t1', 'op-before');
    expect(s.runs.running.value.get('t1')).toBe('op-before');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.runs.running.value.get('t1')).toBe('op-before');
    // Its completion event went before this window listened.
    s.sidecarRunning.delete('op-before');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.runs.running.value.has('t1')).toBe(false);
  });

  it('a run seen only by its start ends when the operations list no longer runs it', async () => {
    const s = setup({ lostReplyCheckMs: 5 });
    s.sidecarRunning.add('op-elsewhere');
    s.runs.started('t1', 'op-elsewhere');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.runs.running.value.get('t1')).toBe('op-elsewhere');
    // An SSE gap lost its completion event.
    s.sidecarRunning.delete('op-elsewhere');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.runs.running.value.has('t1')).toBe(false);
    // A start with no ID is not checked: the list cannot name it.
    s.runs.started('t2');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.runs.running.value.has('t2')).toBe(true);
  });

  it('a start event for its own run leaves it a run of this window', async () => {
    const s = setup();
    s.hold();
    void s.runs.execute('t1');
    await tick();
    s.runs.started('t1', '00000000-0000-4000-8000-000000000001');
    // A completion with no ID ends only runs seen elsewhere, so this run stays.
    s.runs.completed('t1');
    expect(s.runs.running.value.has('t1')).toBe(true);
    s.answers[0]?.resolve();
    await tick();
    expect(s.runs.running.value.has('t1')).toBe(false);
  });
});

/** What the sidecar answers for a draft whose profile needs its password typed. */
function passwordRequired(): Error {
  return Object.assign(new Error('PASSWORD_REQUIRED'), {
    name: 'TRPCClientError',
    data: { code: 'UNAUTHORIZED' }
  });
}

const OP1 = '00000000-0000-4000-8000-000000000001';
const OP2 = '00000000-0000-4000-8000-000000000002';

/** A tRPC refusal of a write that needs the user's review. */
function reviewRequired(): Error {
  return Object.assign(new Error('This write needs your confirmation before it runs.'), {
    data: { appCode: 'STATEMENT_NOT_SUPPORTED', reason: 'write-review-required' }
  });
}

/** The clock of the review cases: a token of `REVIEW` has 60 seconds left at the start. */
const NOW = 1_000_000;

const REVIEW: SqlWriteReview = {
  token: '11111111-1111-4111-8111-111111111111',
  expiresAt: NOW + 60_000,
  text: 'DELETE FROM orders',
  command: 'DELETE',
  statementClass: 'dml',
  reasons: ['no-where'],
  writeProtected: false,
  connectionName: 'Shop',
  database: 'shop',
  schema: 'public'
};

const REDIS_REVIEW: RedisWriteReview = {
  token: '22222222-2222-4222-8222-222222222222',
  expiresAt: NOW + 60_000,
  text: 'DEL a b',
  command: 'DEL',
  commands: 1,
  commandNames: ['DEL'],
  keyCount: 2,
  reasons: ['del-many'],
  reasonLabels: ['DEL or UNLINK of more than one key'],
  writeProtected: false,
  connectionName: 'Cache',
  database: '0'
};

describe('the review of a SQL write', () => {
  beforeEach(() => vi.restoreAllMocks());

  it("a refused write asks MongoDB's confirm with the review's facts, then sends once with the token", async () => {
    const s = setup({ tab: DRAFT, buffer: 'DELETE FROM orders' });
    s.providerAnswers.push(reviewRequired());
    expect(await s.runs.execute('d1')).toBe('ran');
    expect(s.reviewAsks).toEqual([
      {
        tabId: 'd1',
        expectedRequestRevision: 4,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0
      }
    ]);
    expect(s.confirm).toHaveBeenCalledWith({
      title: 'Destructive Write',
      message: 'This statement can drop data or change every row. Execute it anyway?',
      note: 'Result caps do not limit the rows a write changes.',
      confirmLabel: 'Execute Anyway',
      cancelLabel: 'Cancel',
      variant: 'danger',
      protection: {
        kind: 'destructive',
        connectionName: 'Shop',
        dbName: 'shop',
        schemaName: 'public',
        operations: ['every row (no WHERE)'],
        statement: 'DELETE FROM orders'
      }
    });
    expect(s.providerExecutes.map((v) => [v.operationId, v.writeReviewToken])).toEqual([
      [OP1, undefined],
      [OP2, REVIEW.token]
    ]);
  });

  it("a protected connection asks with MongoDB's own words; a plain write names its command", async () => {
    const s = setup({ tab: DRAFT });
    s.reviews.push({ ...REVIEW, reasons: [], command: 'INSERT', writeProtected: true });
    s.providerAnswers.push(reviewRequired());
    await s.runs.execute('d1');
    expect(s.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Write-Protected Connection',
        message: 'This query writes to protected scope. Execute it anyway?',
        protection: expect.objectContaining({ kind: 'protected', operations: ['INSERT'] })
      })
    );
  });

  it('the pending edits go only when the write runs; a declined confirm keeps them', async () => {
    // The user chose Discard Changes; the route then asks for the write's confirm.
    const discard = vi.fn();
    const declined = setup({ tab: DRAFT, beforeRun: async () => discard });
    declined.confirm.mockResolvedValueOnce(false);
    declined.providerAnswers.push(reviewRequired());
    expect(await declined.runs.execute('d1')).toBe('notRun');
    expect(discard).not.toHaveBeenCalled();
    // A refused send keeps them too.
    const refused = setup({ tab: DRAFT, beforeRun: async () => discard });
    refused.providerAnswers.push(reviewRequired(), reviewRequired());
    expect(await refused.runs.execute('d1')).toBe('refused');
    expect(discard).not.toHaveBeenCalled();
    // A confirmed write runs, and the edits go then.
    const ran = setup({ tab: DRAFT, beforeRun: async () => discard });
    ran.providerAnswers.push(reviewRequired());
    expect(await ran.runs.execute('d1')).toBe('ran');
    expect(discard).toHaveBeenCalledTimes(1);
  });

  it('a declined confirm sends nothing more; a second refusal is a failure, not another confirm', async () => {
    const s = setup({ tab: DRAFT });
    s.confirm.mockResolvedValueOnce(false);
    s.providerAnswers.push(reviewRequired());
    expect(await s.runs.execute('d1')).toBe('notRun');
    expect(s.providerExecutes).toHaveLength(1);
    expect(s.toastError).not.toHaveBeenCalled();

    const again = setup({ tab: DRAFT });
    again.providerAnswers.push(reviewRequired(), reviewRequired());
    expect(await again.runs.execute('d1')).toBe('refused');
    expect(again.confirm).toHaveBeenCalledTimes(1);
    expect(again.providerExecutes).toHaveLength(2);
  });

  it('a review the sidecar cannot make toasts and sends nothing more', async () => {
    const s = setup({ tab: DRAFT });
    s.reviews.push(new Error('This statement needs no review.'));
    s.providerAnswers.push(reviewRequired());
    expect(await s.runs.execute('d1')).toBe('notRun');
    expect(s.confirm).not.toHaveBeenCalled();
    expect(s.toastError).toHaveBeenCalledWith(
      'Failed to execute query',
      'This statement needs no review.'
    );
  });

  /** A second review of the same Run: a new token with a new end. */
  const FRESH = {
    ...REVIEW,
    token: '22222222-2222-4222-8222-222222222222',
    expiresAt: NOW + 115_000
  };

  it('a token near its end after a long read is asked again; the same facts send it with no second confirm', async () => {
    const s = setup({ tab: DRAFT });
    s.reviews.push(REVIEW, FRESH);
    s.providerAnswers.push(reviewRequired());
    // The user reads the confirm for 55 seconds: 5 seconds of the token are left.
    s.confirm.mockImplementationOnce(async () => {
      s.clock.now = NOW + 55_000;
      return true;
    });
    expect(await s.runs.execute('d1')).toBe('ran');
    expect(s.reviewAsks).toHaveLength(2);
    expect(s.confirm).toHaveBeenCalledTimes(1);
    expect(s.providerExecutes.map((v) => v.writeReviewToken)).toEqual([undefined, FRESH.token]);
  });

  it('a token with time left after the confirm is sent as it is', async () => {
    const s = setup({ tab: DRAFT });
    s.reviews.push(REVIEW, FRESH);
    s.providerAnswers.push(reviewRequired());
    s.confirm.mockImplementationOnce(async () => {
      s.clock.now = NOW + 49_999;
      return true;
    });
    expect(await s.runs.execute('d1')).toBe('ran');
    expect(s.reviewAsks).toHaveLength(1);
    expect(s.providerExecutes.map((v) => v.writeReviewToken)).toEqual([undefined, REVIEW.token]);
  });

  it('a new review with other facts shows the confirm again; a decline sends nothing', async () => {
    const changed = { ...FRESH, writeProtected: true };
    const s = setup({ tab: DRAFT });
    s.reviews.push(REVIEW, changed);
    s.providerAnswers.push(reviewRequired());
    s.confirm.mockImplementationOnce(async () => {
      s.clock.now = NOW + 55_000;
      return true;
    });
    expect(await s.runs.execute('d1')).toBe('ran');
    expect(s.confirm).toHaveBeenCalledTimes(2);
    expect(s.confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: 'Write-Protected Connection' })
    );
    expect(s.providerExecutes.map((v) => v.writeReviewToken)).toEqual([undefined, changed.token]);

    const declined = setup({ tab: DRAFT });
    declined.reviews.push(REVIEW, changed);
    declined.providerAnswers.push(reviewRequired());
    declined.confirm
      .mockImplementationOnce(async () => {
        declined.clock.now = NOW + 55_000;
        return true;
      })
      .mockResolvedValueOnce(false);
    expect(await declined.runs.execute('d1')).toBe('notRun');
    expect(declined.providerExecutes).toHaveLength(1);
  });

  it('a second review the sidecar refuses toasts and sends nothing', async () => {
    const s = setup({ tab: DRAFT });
    s.reviews.push(REVIEW, new Error('A write still runs on this tab. Wait until it ends.'));
    s.providerAnswers.push(reviewRequired());
    s.confirm.mockImplementationOnce(async () => {
      s.clock.now = NOW + 55_000;
      return true;
    });
    expect(await s.runs.execute('d1')).toBe('notRun');
    expect(s.providerExecutes).toHaveLength(1);
    expect(s.toastError).toHaveBeenCalledWith(
      'Failed to execute query',
      'A write still runs on this tab. Wait until it ends.'
    );
  });
});

describe('the Run action of a PostgreSQL draft', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('sends the saved revision, the offsets inside the text and the tab cap, with no confirm', async () => {
    const s = setup({
      tab: DRAFT,
      buffer: 'SELECT 1; SELECT 2',
      offsets: { selectionStart: 10, selectionEnd: 40, cursorOffset: 12 }
    });
    s.providerAnswers.push({ sourceStartUtf16: 10, sourceEndUtf16: 18, prefixUtf16: 0 });
    expect(await s.runs.execute('d1')).toBe('ran');
    expect(s.providerExecutes).toEqual([
      {
        tabId: 'd1',
        expectedRequestRevision: 4,
        selectionStart: 10,
        selectionEnd: 18,
        cursorOffset: 12,
        resultLimit: 500,
        operationId: OP1
      }
    ]);
    expect(s.confirm).not.toHaveBeenCalled();
    expect(s.executes).toEqual([]);
    expect(s.runs.placed.value.get('d1')).toEqual({
      operationId: OP1,
      executedText: 'SELECT 2',
      sourceStartUtf16: 10,
      sourceEndUtf16: 18,
      prefixUtf16: 0,
      requestRevision: 4
    });
  });

  it('a Run that names its statement sends that place, not the editor selection', async () => {
    const s = setup({
      tab: DRAFT,
      buffer: 'SELECT 1; SELECT 2',
      offsets: { selectionStart: 0, selectionEnd: 0, cursorOffset: 0 }
    });
    await s.runs.execute('d1', {
      statement: { startUtf16: 10, endUtf16: 18, requestRevision: 4 },
      resultLimit: 2000
    });
    expect(s.providerExecutes[0]).toMatchObject({
      selectionStart: 10,
      selectionEnd: 18,
      cursorOffset: 10,
      resultLimit: 2000
    });
  });

  it('a margin button sends its range as a selection, whatever the editor selects', async () => {
    const s = setup({
      tab: DRAFT,
      buffer: 'SELECT 1; SELECT 2',
      offsets: { selectionStart: 0, selectionEnd: 3, cursorOffset: 3 }
    });
    await s.runs.execute('d1', { range: { startUtf16: 10, endUtf16: 18 } });
    expect(s.providerExecutes[0]).toMatchObject({
      selectionStart: 10,
      selectionEnd: 18,
      cursorOffset: 10
    });
  });

  it('several ranges with text run nothing in a SQL draft; a margin range still runs', async () => {
    const several = { selectionStart: 0, selectionEnd: 3, cursorOffset: 3, several: true as const };
    const s = setup({ tab: DRAFT, buffer: 'SELECT 1; SELECT 2', offsets: several });
    expect(await s.runs.execute('d1')).toBe('notRun');
    expect(s.providerExecutes).toHaveLength(0);
    expect(s.toastError).toHaveBeenCalledWith('The query was not run', SEVERAL_SELECTIONS_TEXT);
    expect(await s.runs.execute('d1', { range: { startUtf16: 10, endUtf16: 18 } })).toBe('ran');
  });

  it('a margin range runs only while the saved text holds what the button stood for', async () => {
    const same = setup({ tab: DRAFT, buffer: 'SELECT 1; SELECT 2' });
    await same.runs.execute('d1', { range: { startUtf16: 10, endUtf16: 18, text: 'SELECT 2' } });
    expect(same.providerExecutes).toHaveLength(1);
    // Text typed during the save moved the statement: nothing runs.
    const moved = setup({
      tab: {
        ...DRAFT,
        request: { ...DRAFT.request, text: 'SELECT 1;  SELECT 2' }
      } as ProviderQueryTab,
      buffer: 'SELECT 1;  SELECT 2'
    });
    expect(
      await moved.runs.execute('d1', { range: { startUtf16: 10, endUtf16: 18, text: 'SELECT 2' } })
    ).toBe('notRun');
    expect(moved.providerExecutes).toEqual([]);
    expect(moved.toastError).toHaveBeenCalledWith(
      'The query was not run',
      'The query changed since that run; run it again'
    );
  });

  it('only a Run from the caret reports itself for the tip', async () => {
    const s = setup({
      tab: DRAFT,
      buffer: 'SELECT 1; SELECT 2',
      offsets: { selectionStart: 3, selectionEnd: 3, cursorOffset: 3 }
    });
    await s.runs.execute('d1', {});
    expect(s.caretRuns).toEqual(['d1']);
    await s.runs.execute('d1', { range: { startUtf16: 10, endUtf16: 18 } });
    await s.runs.execute('d1', { explain: true });
    await s.runs.execute('d1', {
      statement: { startUtf16: 10, endUtf16: 18, requestRevision: 4 }
    });
    expect(s.caretRuns).toEqual(['d1']);
    const selected = setup({
      tab: DRAFT,
      buffer: 'SELECT 1; SELECT 2',
      offsets: { selectionStart: 0, selectionEnd: 8, cursorOffset: 8 }
    });
    await selected.runs.execute('d1', {});
    expect(selected.caretRuns).toEqual([]);
  });

  it('Explain sends `explain`, and the executed text has its prefix', async () => {
    const s = setup({ tab: DRAFT, buffer: 'SELECT 1; SELECT 2' });
    s.providerAnswers.push({
      sourceStartUtf16: 0,
      sourceEndUtf16: 8,
      prefixUtf16: 22,
      explain: { mode: 'estimate', options: [] }
    });
    await s.runs.execute('d1', { explain: true, resultLimit: 2000 });
    expect(s.providerExecutes[0]).toMatchObject({ explain: true, resultLimit: 2000 });
    expect(s.runs.placed.value.get('d1')?.executedText).toBe('EXPLAIN (FORMAT JSON) SELECT 1');
  });

  it('a read comes back with its ANALYZE request, and the place keeps it', async () => {
    const s = setup({ tab: DRAFT, buffer: 'SELECT 1; SELECT 2' });
    const explain = { mode: 'analyze' as const, options: ['ANALYZE', 'BUFFERS'] };
    s.providerAnswers.push({ sourceStartUtf16: 0, sourceEndUtf16: 8, prefixUtf16: 40, explain });
    await s.runs.execute('d1', { explain: true });
    expect(s.runs.placed.value.get('d1')).toMatchObject({
      executedText: 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT 1',
      sourceStartUtf16: 0,
      prefixUtf16: 40,
      explain
    });
  });

  it('a run on open sends autoRun, asks no password, and ends a refusal with nothing shown', async () => {
    const s = setup({ tab: DRAFT });
    s.providerAnswers.push({ sourceStartUtf16: 0, sourceEndUtf16: 8, prefixUtf16: 0 });
    expect(await s.runs.execute('d1', { origin: 'autoRun' })).toBe('ran');
    expect(s.providerExecutes[0]).toMatchObject({ autoRun: true });
    // A profile that needs its password: nothing is asked and nothing is sent on open.
    const locked = setup({
      tab: DRAFT,
      summary: { ...SUMMARY, availability: 'credentials-required' },
      passwords: [true]
    });
    expect(await locked.runs.execute('d1', { origin: 'autoRun' })).toBe('notRun');
    expect(locked.asks).toEqual([]);
    expect(locked.providerExecutes).toEqual([]);
    // The sidecar's refusals (a write, a profile with run on open off, a password) show nothing.
    const refused = setup({ tab: DRAFT, passwords: [true] });
    refused.providerAnswers.push(passwordRequired());
    expect(await refused.runs.execute('d1', { origin: 'autoRun' })).toBe('notRun');
    expect(refused.asks).toEqual([]);
    expect(refused.toastError).not.toHaveBeenCalled();
  });

  it('a run on open hides only its fixed refusal; another refusal shows', async () => {
    const skipped = setup({ tab: DRAFT });
    skipped.providerAnswers.push(refusal(AUTO_RUN_SKIPPED_TEXT));
    expect(await skipped.runs.execute('d1', { origin: 'autoRun' })).toBe('notRun');
    expect(skipped.toastError).not.toHaveBeenCalled();
    const other = setup({ tab: DRAFT });
    other.providerAnswers.push(refusal('This query is under review'));
    expect(await other.runs.execute('d1', { origin: 'autoRun' })).toBe('refused');
    expect(other.toastError).toHaveBeenCalledWith(
      'Failed to execute query',
      'This query is under review'
    );
  });

  it('a profile that needs its password asks first; Cancel sends nothing', async () => {
    const s = setup({
      tab: DRAFT,
      summary: { ...SUMMARY, availability: 'credentials-required' },
      passwords: [false]
    });
    expect(await s.runs.execute('d1')).toBe('notRun');
    expect(s.asks).toEqual([{ ...SUMMARY, availability: 'credentials-required' }]);
    expect(s.providerExecutes).toEqual([]);
    expect(s.toastError).not.toHaveBeenCalled();
  });

  it('a PASSWORD_REQUIRED refusal asks once and sends once more with a new ID', async () => {
    const s = setup({ tab: DRAFT, passwords: [true] });
    s.providerAnswers.push(passwordRequired());
    expect(await s.runs.execute('d1')).toBe('ran');
    expect(s.asks).toHaveLength(1);
    expect(s.providerExecutes.map((v) => v.operationId)).toEqual([OP1, OP2]);
    expect(s.runs.running.value.has('d1')).toBe(false);

    // A second refusal after the password is a failure, not another prompt.
    const again = setup({ tab: DRAFT, passwords: [true, true] });
    again.providerAnswers.push(passwordRequired(), passwordRequired());
    expect(await again.runs.execute('d1')).toBe('refused');
    expect(again.asks).toHaveLength(1);
    expect(again.providerExecutes).toHaveLength(2);
    expect(again.toastError).toHaveBeenCalledWith('Failed to execute query', 'PASSWORD_REQUIRED');
  });

  it('a refusal the user cancels the prompt for runs nothing more', async () => {
    const s = setup({ tab: DRAFT, passwords: [false] });
    s.providerAnswers.push(passwordRequired());
    expect(await s.runs.execute('d1')).toBe('notRun');
    expect(s.providerExecutes).toHaveLength(1);
    expect(s.toastError).not.toHaveBeenCalled();
  });

  it('a deleted profile stops the Run with the reason', async () => {
    const s = setup({ tab: DRAFT, summary: null });
    expect(await s.runs.execute('d1')).toBe('notRun');
    expect(s.toastError).toHaveBeenCalledWith('The query was not run', UNAVAILABLE);
    expect(s.providerExecutes).toEqual([]);
  });

  it('an unavailable draft does not run', async () => {
    const s = setup({ tab: { ...DRAFT, unavailable: 'version' } });
    expect(await s.runs.execute('d1')).toBe('notRun');
    expect(s.providerExecutes).toEqual([]);
    expect(s.toastError).not.toHaveBeenCalled();
  });

  it('a failed save blocks the Run and keeps the request', async () => {
    const s = setup({ tab: DRAFT });
    s.setRequest.mockRejectedValueOnce(new Error('disk full'));
    s.lanes.observeRequest('d1', 4);
    s.lanes.submitRequest('d1', { ...DRAFT.request, text: 'SELECT 3' });
    expect(await s.runs.execute('d1')).toBe('notRun');
    expect(s.toastError).toHaveBeenCalledWith(
      'The query was not run',
      'The query could not be saved'
    );
    expect(s.providerExecutes).toEqual([]);
  });

  it('a change typed while the save is on the wire is saved before the send, with its revision', async () => {
    const s = setup({ tab: DRAFT });
    s.lanes.observeRequest('d1', 4);
    s.lanes.submitRequest('d1', { ...DRAFT.request, text: 'SELECT 3' });
    s.setRequest.mockImplementationOnce(async (vars) => {
      // The user types again while the first save is in flight.
      s.lanes.submitRequest('d1', { ...DRAFT.request, text: 'SELECT 34' });
      return { status: 'saved', requestRevision: vars.expectedRequestRevision + 1 };
    });
    expect(await s.runs.execute('d1')).toBe('ran');
    expect(s.setRequest).toHaveBeenCalledTimes(2);
    expect(s.providerExecutes[0]?.expectedRequestRevision).toBe(6);
  });

  it('a draft whose reply was lost stays running and is never sent again', async () => {
    const s = setup({ tab: DRAFT, lostReplyCheckMs: 5 });
    s.providerAnswers.push(lostReply());
    s.sidecarRunning.add(OP1);
    expect(await s.runs.execute('d1')).toBe('ran');
    expect(s.runs.running.value.get('d1')).toBe(OP1);
    s.sidecarRunning.delete(OP1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.runs.running.value.has('d1')).toBe(false);
    expect(s.providerExecutes).toHaveLength(1);
    expect(s.runs.placed.value.has('d1')).toBe(false);
  });
});

describe('the Run action: late answers, caret clamp and Stop', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('a late answer of an older run does not replace the newer run placement', async () => {
    const s = setup({ tab: DRAFT, buffer: 'SELECT 1; SELECT 2' });
    let releaseOld: () => void = () => {};
    s.providerAnswers.push(
      new Promise((resolve) => {
        releaseOld = () => resolve({ sourceStartUtf16: 0, sourceEndUtf16: 8, prefixUtf16: 0 });
      })
    );
    const older = s.runs.execute('d1');
    await new Promise((resolve) => setTimeout(resolve, 0));
    s.providerAnswers.push({ sourceStartUtf16: 10, sourceEndUtf16: 18, prefixUtf16: 0 });
    await s.runs.execute('d1');
    releaseOld();
    await older;
    expect(s.runs.placed.value.get('d1')?.executedText).toBe('SELECT 2');
  });

  it('with no saved base in this window, the record text goes with the record revision', async () => {
    const s = setup({
      tab: DRAFT,
      buffer: 'SELECT 1; SELECT 2 -- an older visit',
      offsets: { selectionStart: 30, selectionEnd: 30, cursorOffset: 30 }
    });
    s.providerAnswers.push({ sourceStartUtf16: 10, sourceEndUtf16: 18, prefixUtf16: 0 });
    await s.runs.execute('d1');
    // The record's text is 18 units long: the offsets are clamped to it, not to the buffer.
    expect(s.providerExecutes[0]).toMatchObject({
      expectedRequestRevision: 4,
      selectionStart: 18,
      cursorOffset: 18
    });
    expect(s.runs.placed.value.get('d1')?.executedText).toBe('SELECT 2');
  });

  it('a caret past the text is clamped to it', async () => {
    const s = setup({
      tab: DRAFT,
      buffer: 'SELECT 1; SELECT 2',
      offsets: { selectionStart: 3, selectionEnd: 3, cursorOffset: 99 }
    });
    s.lanes.observeRequest('d1', 4);
    await s.runs.execute('d1');
    expect(s.providerExecutes[0]?.cursorOffset).toBe(18);
  });

  it('Stop of a run known only by its stored mark adopts it and stops it', async () => {
    const s = setup({ tab: DRAFT, marked: 'op-marked' });
    s.runs.stop('d1');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(s.stop).toHaveBeenCalledWith({ operationId: 'op-marked' });
  });

  it('a user who types through every flush stops the Run with the reason', async () => {
    const s = setup({ tab: DRAFT });
    s.lanes.observeRequest('d1', 4);
    let typed = 0;
    s.setRequest.mockImplementation(async (vars) => {
      if (typed++ < 5) s.lanes.submitRequest('d1', { ...DRAFT.request, text: `SELECT ${typed}` });
      return { status: 'saved', requestRevision: vars.expectedRequestRevision + 1 };
    });
    s.lanes.submitRequest('d1', { ...DRAFT.request, text: 'SELECT 0' });
    expect(await s.runs.execute('d1')).toBe('notRun');
    expect(s.toastError).toHaveBeenCalledWith(
      'The query was not run',
      'The query is still being saved'
    );
    expect(s.providerExecutes).toEqual([]);
  });
});

describe('a selection Run of a MongoDB query tab', () => {
  const SCRIPT = 'db.orders.find();\ndb.orders.deleteMany({})';
  const FIND = { startUtf16: 0, endUtf16: 16, text: 'db.orders.find()' };

  it('sends the selected text and its place; the confirm reads that text only', async () => {
    const s = setup({ connection: PROTECTED, buffer: SCRIPT, selection: FIND });
    expect(await s.runs.execute('t1')).toBe('ran');
    expect(s.confirm).not.toHaveBeenCalled();
    expect(s.executes[0]).toMatchObject({
      selection: { startUtf16: 0, endUtf16: 16, text: 'db.orders.find()' }
    });
    expect(s.executes[0]?.confirmedWrite).toBeUndefined();
  });

  it('the confirm of a selected write sends the digest of the selected text', async () => {
    const s = setup({
      connection: PROTECTED,
      buffer: SCRIPT,
      selection: { startUtf16: 18, endUtf16: SCRIPT.length, text: 'db.orders.deleteMany({})' }
    });
    expect(await s.runs.execute('t1')).toBe('ran');
    expect(s.confirm).toHaveBeenCalledTimes(1);
    const digest = await writeConfirmationDigest({
      connectionId: 'c1',
      configRevision: 3,
      database: 'shop',
      code: 'db.orders.deleteMany({})'
    });
    expect(s.executes[0]).toMatchObject({ confirmedWrite: { digest } });
  });

  it('no selection, an auto-run and the builder run the whole code', async () => {
    const none = setup({ buffer: SCRIPT });
    await none.runs.execute('t1');
    const auto = setup({ buffer: SCRIPT, selection: FIND });
    await auto.runs.execute('t1', { origin: 'autoRun' });
    const builder = setup({
      tab: { ...TAB, editorMode: 'builder' } as QueryTab,
      buffer: SCRIPT,
      selection: FIND
    });
    await builder.runs.execute('t1');
    for (const s of [none, auto, builder]) {
      expect(s.executes).toHaveLength(1);
      expect(s.executes[0]?.selection).toBeUndefined();
    }
  });

  it('a selection of only blanks and comments runs nothing and says why (SD-V)', async () => {
    const s = setup({
      buffer: '// orders\n  db.orders.find()',
      selection: { startUtf16: 0, endUtf16: 11, text: '// orders\n ' }
    });
    expect(await s.runs.execute('t1')).toBe('notRun');
    expect(s.executes).toEqual([]);
    expect(s.toastError).toHaveBeenCalledWith(
      'The query was not run',
      'The selection holds no code'
    );
  });

  it('Load more of a selection result runs that part in the builder too', async () => {
    const ran = { startUtf16: 0, endUtf16: 16, text: 'db.orders.find()' };
    const tab = {
      ...TAB,
      code: SCRIPT,
      editorMode: 'builder',
      result: { selection: ran }
    } as QueryTab;
    const s = setup({ tab, buffer: SCRIPT });
    await s.runs.execute('t1', { resultLimit: 2000, repeat: true });
    expect(s.executes[0]).toMatchObject({ resultLimit: 2000, selection: ran });
  });

  it('a selection the saved code does not hold at its place runs nothing', async () => {
    // Mixed line ends: the editor's model has one CR more before line 4, so its offsets point
    // one place later in the saved code. Past the end, or at another text, the run refuses.
    const stored = 'db.a.find({})\r\ndb.b.find({})\ndb.items.deleteMany({})\r\ndb.c.find({})';
    for (const selection of [
      { startUtf16: 55, endUtf16: 68, text: 'db.c.find({})' },
      { startUtf16: 30, endUtf16: 53, text: 'db.items.deleteMany({})' }
    ]) {
      const s = setup({ tab: { ...TAB, code: stored } as QueryTab, buffer: stored, selection });
      expect(await s.runs.execute('t1')).toBe('notRun');
      expect(s.executes).toEqual([]);
      expect(s.toastError).toHaveBeenCalledWith('The query was not run', SELECTION_MISMATCH_TEXT);
    }
  });

  // A multi-cursor or column selection must not run its primary range alone.
  it('runs nothing for several selections, and says why', async () => {
    const selection = { startUtf16: 0, endUtf16: 16, text: 'db.orders.find()', several: true };
    const s = setup({ tab: { ...TAB, code: SCRIPT } as QueryTab, buffer: SCRIPT, selection });
    expect(await s.runs.execute('t1')).toBe('notRun');
    expect(s.executes).toEqual([]);
    expect(s.toastError).toHaveBeenCalledWith('The query was not run', SEVERAL_SELECTIONS_TEXT);
  });

  it('Load more runs what the result ran, while the code still holds it', async () => {
    const ran = { startUtf16: 0, endUtf16: 16, text: 'db.orders.find()' };
    const tab = { ...TAB, code: SCRIPT, result: { selection: ran } } as QueryTab;
    // The editor's selection now does not count: the result's place does.
    const s = setup({
      tab,
      buffer: SCRIPT,
      selection: { startUtf16: 18, endUtf16: 30, text: SCRIPT.slice(18, 30) }
    });
    await s.runs.execute('t1', { resultLimit: 2000, repeat: true });
    expect(s.executes[0]).toMatchObject({ resultLimit: 2000, selection: ran });
    // A result of the whole code runs the whole code again.
    const whole = setup({ tab: { ...tab, result: {} }, buffer: SCRIPT, selection: FIND });
    await whole.runs.execute('t1', { resultLimit: 2000, repeat: true });
    expect(whole.executes[0]?.selection).toBeUndefined();
    // An edit that moved the part refuses: never the whole script in its place.
    const moved = setup({ tab, buffer: `// top\n${SCRIPT}` });
    expect(await moved.runs.execute('t1', { resultLimit: 2000, repeat: true })).toBe('notRun');
    expect(moved.executes).toEqual([]);
    expect(moved.toastError).toHaveBeenCalledWith(
      'The query was not run',
      'The query changed since that run; run it again'
    );
  });
});

describe('Run script of a SQL draft', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('runs the whole text with no selection, stops on error by default, and places the script', async () => {
    const s = setup({
      tab: DRAFT,
      offsets: { selectionStart: 3, selectionEnd: 3, cursorOffset: 3 }
    });
    expect(await s.runs.execute('d1', { script: true })).toBe('ran');
    expect(s.scriptExecutes).toEqual([
      {
        tabId: 'd1',
        expectedRequestRevision: 4,
        selectionStart: 0,
        selectionEnd: 18,
        cursorOffset: 0,
        resultLimit: 500,
        onError: 'stop',
        operationId: OP1
      }
    ]);
    expect(s.providerExecutes).toEqual([]);
    // A script is no caret Run: the one-time tip stays for a Run of one statement.
    expect(s.caretRuns).toEqual([]);
    expect(s.runs.placed.value.get('d1')).toMatchObject({
      operationId: OP1,
      executedText: 'SELECT 1; SELECT 2',
      sourceStartUtf16: 0,
      sourceEndUtf16: 18
    });
  });

  it("runs the selection, and the tab's On error choice goes along for that tab only", async () => {
    const s = setup({
      tab: DRAFT,
      offsets: { selectionStart: 10, selectionEnd: 18, cursorOffset: 18 }
    });
    s.runs.setScriptOnError('d1', 'continue');
    s.runs.setScriptOnError('other', 'stop');
    expect(s.runs.scriptOnError.value.get('d1')).toBe('continue');
    await s.runs.execute('d1', { script: true });
    expect(s.scriptExecutes[0]).toMatchObject({
      selectionStart: 10,
      selectionEnd: 18,
      onError: 'continue'
    });
  });

  it('Retry runs the place of the summary, at its revision', async () => {
    const s = setup({ tab: DRAFT });
    await s.runs.execute('d1', {
      script: true,
      statement: { startUtf16: 10, endUtf16: 18, requestRevision: 4 }
    });
    expect(s.scriptExecutes[0]).toMatchObject({ selectionStart: 10, selectionEnd: 18 });
  });

  it("a script that needs a review asks the script's review and confirm, then sends its token", async () => {
    const s = setup({ tab: DRAFT });
    s.reviews.push({ ...REVIEW, command: 'SCRIPT', script: { statements: 12, writes: 3 } });
    s.providerAnswers.push(reviewRequired());
    expect(await s.runs.execute('d1', { script: true })).toBe('ran');
    expect(s.scriptReviewAsks).toHaveLength(1);
    expect(s.reviewAsks).toEqual([]);
    expect(s.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Destructive Write',
        message:
          'This script runs 12 statements, and 3 of them write. At least one can drop data or change every row. Run it anyway?',
        confirmLabel: 'Run All Anyway'
      })
    );
    expect(s.scriptExecutes.map((v) => [v.operationId, v.writeReviewToken])).toEqual([
      [OP1, undefined],
      [OP2, REVIEW.token]
    ]);
  });

  it("Manual commit runs a script in the tab's transaction for that tab only, with Stop on error, also to the review", async () => {
    const s = setup({ tab: DRAFT });
    s.runs.setScriptOnError('d1', 'continue');
    s.runs.setManualCommit('d1', true);
    s.runs.setManualCommit('other', true);
    s.runs.setManualCommit('other', false);
    expect([...s.runs.manualCommit.value]).toEqual(['d1']);
    s.reviews.push({
      ...REVIEW,
      command: 'SCRIPT',
      script: { statements: 2, writes: 1, session: true }
    });
    s.providerAnswers.push(reviewRequired());
    expect(await s.runs.execute('d1', { script: true })).toBe('ran');
    expect(s.scriptExecutes.map((v) => [v.onError, v.session])).toEqual([
      ['stop', true],
      ['stop', true]
    ]);
    expect(s.scriptReviewAsks[0]).toMatchObject({ tabId: 'd1', session: true });
    expect(s.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          'This script runs 2 statements, and 1 of them write. At least one can drop data or change every row. They run in the open transaction: nothing is saved until you commit, and their locks hold until then. Run it anyway?'
      })
    );
  });

  it('an engine with no transactions runs the script in Auto-commit', async () => {
    const s = setup({ tab: { ...DRAFT, providerId: 'clickhouse' } as never });
    s.runs.setScriptOnError('d1', 'continue');
    s.runs.setManualCommit('d1', true);
    await s.runs.execute('d1', { script: true });
    expect(s.scriptExecutes[0]).toMatchObject({ onError: 'continue' });
    expect(s.scriptExecutes[0]?.session).toBeUndefined();
  });

  it("a statement's Run in Manual commit says so, also to its review; Explain and other tabs do not", async () => {
    const s = setup({ tab: DRAFT, buffer: 'DELETE FROM orders' });
    s.runs.setManualCommit('d1', true);
    s.providerAnswers.push(reviewRequired());
    expect(await s.runs.execute('d1')).toBe('ran');
    expect(s.providerExecutes.map((v) => v.manualCommit)).toEqual([true, true]);
    expect(s.reviewAsks[0]).toMatchObject({ tabId: 'd1', manualCommit: true });
    await s.runs.execute('d1', { explain: true });
    expect(s.providerExecutes.at(-1)?.explain).toBe(true);
    s.runs.setManualCommit('d1', false);
    await s.runs.execute('d1');
    expect(s.providerExecutes.at(-1)?.manualCommit).toBeUndefined();
  });

  it('an engine with no transactions sends no Manual commit', async () => {
    const s = setup({ tab: { ...DRAFT, providerId: 'clickhouse' } as never });
    s.runs.setManualCommit('d1', true);
    await s.runs.execute('d1');
    expect(s.providerExecutes[0]?.manualCommit).toBeUndefined();
  });

  it('a refused script toasts that it was not run, with the reason', async () => {
    const s = setup({ tab: DRAFT });
    s.providerAnswers.push(new Error('Statement 2 of the script: SET is not supported'));
    expect(await s.runs.execute('d1', { script: true })).toBe('refused');
    expect(s.toastError).toHaveBeenCalledWith(
      'The script was not run',
      'Statement 2 of the script: SET is not supported'
    );
  });
});

describe('a Redis console', () => {
  beforeEach(() => vi.restoreAllMocks());
  const CONSOLE: RedisTab = {
    id: 'rc1',
    type: 'redis',
    title: 'db0 console',
    panelId: 'p1',
    order: 0,
    connectionId: 'r1',
    providerId: 'redis',
    database: '0',
    view: 'console',
    console: { text: 'GET a\nHGETALL h', requestRevision: 4 }
  } as RedisTab;

  it('sends the saved revision and the editor offsets to redisTabs.execute', async () => {
    const t = setup({
      tab: CONSOLE,
      summary: { ...SUMMARY, providerId: 'redis' as never },
      offsets: { selectionStart: 7, selectionEnd: 7, cursorOffset: 7 } as SqlOffsets
    });
    expect(await t.runs.execute('rc1')).toBe('ran');
    expect(t.redisExecutes).toEqual([
      {
        tabId: 'rc1',
        expectedRequestRevision: 4,
        selectionStart: 7,
        selectionEnd: 7,
        cursorOffset: 7,
        operationId: expect.any(String)
      }
    ]);
    expect(t.providerExecutes).toEqual([]);
    expect(t.executes).toEqual([]);
  });

  it('saves a waiting text first and sends the new revision; a range must still hold its text', async () => {
    const t = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    t.consoleLane.observe('rc1', 4, { text: 'GET a\nHGETALL h', database: '0' });
    t.consoleLane.submit('rc1', { text: 'GET b', database: '0' });
    await t.runs.execute('rc1', { range: { startUtf16: 0, endUtf16: 5, text: 'GET b' } });
    expect(t.consoleSaves).toEqual([
      { tabId: 'rc1', expectedRequestRevision: 4, text: 'GET b', database: '0' }
    ]);
    expect(t.redisExecutes[0]).toMatchObject({
      expectedRequestRevision: 5,
      selectionStart: 0,
      selectionEnd: 5,
      cursorOffset: 0
    });
    expect(
      await t.runs.execute('rc1', { range: { startUtf16: 0, endUtf16: 5, text: 'GET a' } })
    ).toBe('notRun');
    // A console's toasts say "command".
    expect(t.toastError).toHaveBeenLastCalledWith('The command was not run', REDIS_TEXT_CHANGED);
  });

  it('asks a password only after the route says it needs one, and runs nothing for a gone profile', async () => {
    // The route plans first: a text it refuses needs no password, so the window sends before it
    // asks. A text it will run answers PASSWORD_REQUIRED, and the window asks once.
    const t = setup({
      tab: CONSOLE,
      summary: { ...SUMMARY, providerId: 'redis' as never, availability: 'credentials-required' },
      passwords: [false]
    });
    t.redisAnswers.push(new Error('PASSWORD_REQUIRED'));
    expect(await t.runs.execute('rc1')).toBe('notRun');
    expect(t.redisExecutes).toHaveLength(1);
    expect(t.asks).toHaveLength(1);
    // A refused text answers with its stored refusal and asks nothing.
    const refused = setup({
      tab: CONSOLE,
      summary: { ...SUMMARY, providerId: 'redis' as never, availability: 'credentials-required' }
    });
    expect(await refused.runs.execute('rc1')).toBe('ran');
    expect(refused.asks).toHaveLength(0);
    const gone = setup({ tab: CONSOLE, summary: null });
    expect(await gone.runs.execute('rc1')).toBe('notRun');
    expect(gone.toastError).toHaveBeenCalled();
  });

  it("keeps the answer's command and its place, so Retry runs it again", async () => {
    const t = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    Object.assign(t.redisStatement, { startUtf16: 6, endUtf16: 15 });
    await t.runs.execute('rc1');
    expect(t.runs.placed.peek().get('rc1')).toEqual({
      operationId: t.redisExecutes[0]?.operationId,
      executedText: 'HGETALL h',
      sourceStartUtf16: 6,
      sourceEndUtf16: 15,
      prefixUtf16: 0,
      requestRevision: 4
    });
  });

  it("an older run's late answer does not move the place of the newer run", async () => {
    const t = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    t.redisHold.on = true;
    Object.assign(t.redisStatement, { startUtf16: 0, endUtf16: 5 });
    const first = t.runs.execute('rc1');
    await vi.waitFor(() => expect(t.redisHold.releases).toHaveLength(1));
    t.redisHold.on = false;
    Object.assign(t.redisStatement, { startUtf16: 6, endUtf16: 15 });
    await t.runs.execute('rc1');
    expect(t.runs.placed.peek().get('rc1')?.executedText).toBe('HGETALL h');
    t.redisHold.releases[0]?.();
    await first;
    expect(t.runs.placed.peek().get('rc1')?.executedText).toBe('HGETALL h');
  });

  it('a write that needs the review asks the confirm, then sends once with the token', async () => {
    const t = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    t.redisAnswers.push(reviewRequired());
    expect(await t.runs.execute('rc1')).toBe('ran');
    expect(t.redisReviewAsks).toEqual([
      {
        tabId: 'rc1',
        expectedRequestRevision: 4,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0
      }
    ]);
    expect(t.confirm).toHaveBeenCalledTimes(1);
    expect(t.confirm.mock.calls[0]?.[0]).toMatchObject({
      title: 'Destructive Write',
      protection: { kind: 'destructive', statement: 'DEL a b', dbName: 'db0' }
    });
    expect(t.redisExecutes).toHaveLength(2);
    expect(t.redisExecutes[0]?.writeReviewToken).toBeUndefined();
    expect(t.redisExecutes[1]).toMatchObject({ writeReviewToken: REDIS_REVIEW.token });
  });

  it('Cancel sends nothing more and keeps the text', async () => {
    const t = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    t.redisAnswers.push(reviewRequired());
    t.confirm.mockResolvedValueOnce(false);
    expect(await t.runs.execute('rc1')).toBe('notRun');
    expect(t.redisExecutes).toHaveLength(1);
    expect(t.consoleSaves).toEqual([]);
    expect(t.toastError).not.toHaveBeenCalled();
  });

  it('a review no longer needed sends the Run once more with no token', async () => {
    const t = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    t.redisAnswers.push(reviewRequired());
    t.redisReviews.push(
      Object.assign(new Error('This command needs no confirmation now. Run it again.'), {
        data: { reason: 'write-review-not-needed' }
      })
    );
    expect(await t.runs.execute('rc1')).toBe('ran');
    expect(t.confirm).not.toHaveBeenCalled();
    expect(t.toastError).not.toHaveBeenCalled();
    expect(t.redisExecutes).toHaveLength(2);
    expect(t.redisExecutes[1]?.writeReviewToken).toBeUndefined();
    // A second refusal of that send is not asked again: it toasts.
    const twice = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    twice.redisAnswers.push(reviewRequired(), reviewRequired());
    twice.redisReviews.push(
      Object.assign(new Error('no'), { data: { reason: 'write-review-not-needed' } })
    );
    expect(await twice.runs.execute('rc1')).toBe('refused');
    expect(twice.redisExecutes).toHaveLength(2);
  });

  it('several ranges with text run no command', async () => {
    const t = setup({
      tab: CONSOLE,
      summary: { ...SUMMARY, providerId: 'redis' as never },
      offsets: { selectionStart: 0, selectionEnd: 3, cursorOffset: 3, several: true }
    });
    expect(await t.runs.execute('rc1')).toBe('notRun');
    expect(t.redisExecutes).toHaveLength(0);
    expect(t.toastError).toHaveBeenCalledWith('The command was not run', SEVERAL_SELECTIONS_TEXT);
  });

  it('a reviewed send refused for new reasons asks the review once more, not twice', async () => {
    const invalid = () =>
      Object.assign(new Error('The confirmation no longer holds.'), {
        data: { reason: 'write-review-invalid' }
      });
    const t = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    t.redisAnswers.push(reviewRequired(), invalid());
    expect(await t.runs.execute('rc1')).toBe('ran');
    // The confirm shows again with the new review, and the third send carries its token.
    expect(t.confirm).toHaveBeenCalledTimes(2);
    // The second confirm says why it shows again.
    const messageAt = (call: number) =>
      String((t.confirm.mock.calls[call]?.[0] as { message?: unknown } | undefined)?.message);
    expect(messageAt(0)).not.toContain(REVIEW_AGAIN_TEXT);
    expect(messageAt(1)).toMatch(new RegExp(`^${REVIEW_AGAIN_TEXT.replace(/[.]/g, '[.]')} `));
    expect(t.redisReviewAsks).toHaveLength(2);
    expect(t.redisExecutes).toHaveLength(3);
    expect(t.toastError).not.toHaveBeenCalled();
    // A second refusal for new reasons toasts: the review is asked again once only.
    const twice = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    twice.redisAnswers.push(reviewRequired(), invalid(), invalid());
    expect(await twice.runs.execute('rc1')).toBe('refused');
    expect(twice.confirm).toHaveBeenCalledTimes(2);
    expect(twice.redisExecutes).toHaveLength(3);
    expect(twice.toastError).toHaveBeenCalledWith(
      'Failed to execute command',
      'The confirmation no longer holds.'
    );
  });

  it('the tab shows its Run as busy while the review reads, and a second Run starts nothing', async () => {
    const t = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    t.redisAnswers.push(reviewRequired());
    let answer: (yes: boolean) => void = () => {};
    t.confirm.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        })
    );
    const first = t.runs.execute('rc1');
    await vi.waitFor(() => expect(t.confirm).toHaveBeenCalledTimes(1));
    // The console reviews: no run shows, and a second Run starts nothing.
    expect(t.runs.reviewing.value.has('rc1')).toBe(true);
    expect(t.runs.running.value.has('rc1')).toBe(false);
    expect(await t.runs.execute('rc1')).toBe('notRun');
    expect(t.redisExecutes).toHaveLength(1);
    // Stop sends no cancel for a review.
    t.runs.stop('rc1');
    expect(t.stop).not.toHaveBeenCalled();
    answer(true);
    // A Yes after the Stop sends nothing.
    expect(await first).toBe('notRun');
    expect(t.redisExecutes).toHaveLength(1);
    expect(t.runs.reviewing.value.has('rc1')).toBe(false);
  });

  it('a Stop while the review reads the keys opens no confirm and sends nothing', async () => {
    const t = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    t.redisAnswers.push(reviewRequired());
    let release: () => void = () => {};
    t.redisReviewGate.wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = t.runs.execute('rc1');
    await vi.waitFor(() => expect(t.redisReviewAsks).toHaveLength(1));
    expect(t.runs.reviewing.value.has('rc1')).toBe(true);
    t.runs.stop('rc1');
    release();
    expect(await first).toBe('notRun');
    expect(t.confirm).not.toHaveBeenCalled();
    expect(t.redisExecutes).toHaveLength(1);
    expect(t.runs.reviewing.value.has('rc1')).toBe(false);
    // The console runs again after it.
    t.redisReviewGate.wait = null;
    expect(await t.runs.execute('rc1')).toBe('ran');
  });

  it('two flows of one console each hold the review until each ends', async () => {
    const t = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    t.redisAnswers.push(reviewRequired(), reviewRequired());
    const answers: Array<(yes: boolean) => void> = [];
    t.confirm.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          answers.push(resolve);
        })
    );
    // Both Runs start before either refusal comes back.
    const one = t.runs.execute('rc1');
    const two = t.runs.execute('rc1');
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[0]?.(false);
    expect(await one).toBe('notRun');
    // The other review is still open: a third Run starts nothing.
    expect(t.runs.reviewing.value.has('rc1')).toBe(true);
    expect(await t.runs.execute('rc1')).toBe('notRun');
    answers[1]?.(false);
    expect(await two).toBe('notRun');
    expect(t.runs.reviewing.value.has('rc1')).toBe(false);
  });

  it("a SQL draft's review takes no reviewing state", async () => {
    const s = setup({ tab: DRAFT, buffer: 'DELETE FROM orders' });
    s.providerAnswers.push(reviewRequired());
    let answer: (yes: boolean) => void = () => {};
    s.confirm.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        })
    );
    const first = s.runs.execute('d1');
    await vi.waitFor(() => expect(s.confirm).toHaveBeenCalledTimes(1));
    expect(s.runs.reviewing.value.size).toBe(0);
    expect(s.runs.running.value.has('d1')).toBe(false);
    answer(false);
    expect(await first).toBe('notRun');
  });

  it("a command with a log's hidden marks asks, then sends once with sendHiddenParts", async () => {
    const hidden = () =>
      Object.assign(new Error('Values in this command were hidden when it was logged.'), {
        data: { reason: 'hidden-parts' }
      });
    const t = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    t.redisAnswers.push(hidden());
    expect(await t.runs.execute('rc1')).toBe('ran');
    expect(t.confirm).toHaveBeenCalledTimes(1);
    expect(t.confirm.mock.calls[0]?.[0]).toMatchObject({ confirmLabel: 'Send As It Is' });
    expect(t.redisExecutes).toHaveLength(2);
    expect(t.redisExecutes[0]?.sendHiddenParts).toBeUndefined();
    expect(t.redisExecutes[1]?.sendHiddenParts).toBe(true);
    // Cancel sends nothing more and says nothing.
    const no = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    no.redisAnswers.push(hidden());
    no.confirm.mockResolvedValueOnce(false);
    expect(await no.runs.execute('rc1')).toBe('notRun');
    expect(no.redisExecutes).toHaveLength(1);
    expect(no.toastError).not.toHaveBeenCalled();
  });

  it('a review that fails toasts and sends nothing', async () => {
    const t = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    t.redisAnswers.push(reviewRequired());
    t.redisReviews.push(new Error('This command needs no review.'));
    expect(await t.runs.execute('rc1')).toBe('notRun');
    expect(t.toastError).toHaveBeenCalledWith(
      'Failed to execute command',
      'This command needs no review.'
    );
    expect(t.confirm).not.toHaveBeenCalled();
    expect(t.redisExecutes).toHaveLength(1);
  });

  it('a send the route refuses toasts with "command", as the review does', async () => {
    const t = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    t.redisAnswers.push(new Error('A write still runs on this tab. Wait until it ends.'));
    expect(await t.runs.execute('rc1')).toBe('refused');
    expect(t.toastError).toHaveBeenCalledWith(
      'Failed to execute command',
      'A write still runs on this tab. Wait until it ends.'
    );
    // The reviewed send keeps the word too.
    const reviewed = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    reviewed.redisAnswers.push(reviewRequired(), new Error('The token expired.'));
    reviewed.redisReviews.push(REDIS_REVIEW);
    expect(await reviewed.runs.execute('rc1')).toBe('refused');
    expect(reviewed.toastError).toHaveBeenCalledWith(
      'Failed to execute command',
      'The token expired.'
    );
  });

  it('a token near its end is asked again; the confirm shows again only for new facts', async () => {
    const t = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    t.redisAnswers.push(reviewRequired());
    const late = { ...REDIS_REVIEW, expiresAt: NOW + 5_000 };
    const fresh = { ...REDIS_REVIEW, token: '33333333-3333-4333-8333-333333333333' };
    t.redisReviews.push(late, fresh);
    expect(await t.runs.execute('rc1')).toBe('ran');
    expect(t.redisReviewAsks).toHaveLength(2);
    expect(t.confirm).toHaveBeenCalledTimes(1);
    expect(t.redisExecutes[1]?.writeReviewToken).toBe(fresh.token);
    const changed = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    changed.redisAnswers.push(reviewRequired());
    changed.redisReviews.push(late, { ...fresh, keyCount: 3 });
    expect(await changed.runs.execute('rc1')).toBe('ran');
    expect(changed.confirm).toHaveBeenCalledTimes(2);
  });

  it('a keys tab and an unreadable tab run nothing', async () => {
    const keys = setup({ tab: { ...CONSOLE, view: 'keys' } });
    expect(await keys.runs.execute('rc1')).toBe('notRun');
    const unreadable = setup({ tab: { ...CONSOLE, unavailable: { reason: 'version' } as never } });
    expect(await unreadable.runs.execute('rc1')).toBe('notRun');
    expect([...keys.redisExecutes, ...unreadable.redisExecutes]).toEqual([]);
  });

  it('a text that keeps changing during the flushes is still saving', async () => {
    const t = setup({ tab: CONSOLE, summary: { ...SUMMARY, providerId: 'redis' as never } });
    t.consoleLane.observe('rc1', 4, { text: 'GET a', database: '0' });
    let n = 0;
    const flush = t.consoleLane.flush.bind(t.consoleLane);
    vi.spyOn(t.consoleLane, 'flush').mockImplementation(async (tabId) => {
      await flush(tabId);
      t.consoleLane.submit('rc1', { text: `GET ${++n}`, database: '0' });
    });
    expect(await t.runs.execute('rc1')).toBe('notRun');
    expect(t.toastError).toHaveBeenLastCalledWith('The command was not run', REDIS_STILL_SAVING);
  });
});
