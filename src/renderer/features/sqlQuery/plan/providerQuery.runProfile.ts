/**
 * The profile of a ClickHouse read's run: what the server's
 * `system.query_log` says the run read, returned and used (`providerTabs.runProfile`). The sidecar
 * reads the log for the tab's own last result only, so the action lives on a read's result and
 * not on a plan: after Explain, the tab's result is the EXPLAIN, and the read it planned is gone.
 *
 * The section is off by default. It opens and loads by the user's choice, one result at a time:
 * a new result closes it and forgets the last answer, as the state is keyed by the operation.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import { formatBytes } from '@renderer/utils/formatters';
import type {
  ClickhouseQueryLogProfile,
  ClickhouseQueryLogProfileState
} from '@shared/providers/clickhouse/clickhouseQueryLog';
import { countText } from '@shared/providers/plan/planFindings';
import { isWriteResult, type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';

/** Where a profile read stands: not asked, on the wire, or the sidecar's answer. */
export type RunProfileState =
  { state: 'idle' } | { state: 'loading' } | ClickhouseQueryLogProfileState;

interface Stored {
  operationId: string;
  open: boolean;
  profile: RunProfileState;
}

const IDLE: RunProfileState = { state: 'idle' };

/** Whether a result is a finished ClickHouse read whose run the log can hold. */
export function profiledResult(result: SqlResult | null): boolean {
  return (
    result !== null &&
    result.providerId === 'clickhouse' &&
    result.status === 'success' &&
    result.explain === undefined &&
    result.script === undefined &&
    !isWriteResult(result) &&
    tabularOf(result) !== undefined
  );
}

/** A count of the log: above 2^53 the UInt64 lost its last digits, so it reads `about 9.0e15`. */
const count = countText;

/** One fact of a run's profile, as label and value words. */
export interface RunProfileItem {
  label: string;
  value: string;
}

/**
 * The facts of a run's profile, in the order a reader asks them: how long, how much it read
 * against what it returned, the memory and the threads, how much the indexes pruned, what it
 * spilled, and what it used. A fact the log has no column or event for is left out.
 */
export function runProfileItems(profile: ClickhouseQueryLogProfile): RunProfileItem[] {
  const out: RunProfileItem[] = [];
  const add = (label: string, value: string | undefined) => {
    if (value !== undefined) out.push({ label, value });
  };
  const e = profile.events;
  if (profile.outcome === 'exception') {
    add(
      'Error',
      profile.exception
        ? `Code ${profile.exception.code}: ${profile.exception.message}`
        : 'The run ended with an error.'
    );
  }
  add('Duration', `${count(profile.queryDurationMs)} ms`);
  add('Read', `${count(profile.readRows)} rows, ${formatBytes(profile.readBytes)}`);
  add('Result', `${count(profile.resultRows)} rows, ${formatBytes(profile.resultBytes)}`);
  add('Peak memory', formatBytes(profile.memoryUsage));
  add(
    'Threads',
    profile.peakThreadsUsage === undefined ? undefined : count(profile.peakThreadsUsage)
  );
  const of = (selected: number | undefined, total: number | undefined) =>
    selected === undefined ? undefined : `${count(selected)} / ${count(total ?? selected)}`;
  add('Parts', of(e.SelectedParts, e.SelectedPartsTotal));
  add('Marks', of(e.SelectedMarks, e.SelectedMarksTotal));
  const spills = [
    ['Sort', e.ExternalSortWritePart, e.ExternalSortUncompressedBytes],
    ['Aggregation', e.ExternalAggregationWritePart, e.ExternalAggregationUncompressedBytes],
    ['Join', e.ExternalJoinWritePart, e.ExternalJoinUncompressedBytes]
  ] as const;
  for (const [what, parts, bytes] of spills) {
    if (parts) add(`${what} spill`, `${count(parts)} parts, ${formatBytes(bytes ?? 0)}`);
  }
  const hits = e.QueryConditionCacheHits;
  const misses = e.QueryConditionCacheMisses;
  if (hits !== undefined || misses !== undefined) {
    add('Condition cache', `${count(hits ?? 0)} hits, ${count(misses ?? 0)} misses`);
  }
  const list = (names: string[] | undefined) =>
    names === undefined ? undefined : names.length > 0 ? names.join(', ') : 'none';
  add('Skip indexes', list(profile.usedDataSkippingIndices));
  add('Projections', list(profile.usedProjections));
  if (profile.usedJoinAlgorithms?.length) add('Joins', profile.usedJoinAlgorithms.join(', '));
  return out;
}

export function createRunProfile(
  ctx: Ctx,
  inputs: { result: ReadSignal<SqlResult | null>; isPlan: ReadSignal<boolean>; tabId: string }
) {
  const stored = signal<Stored | null>(null);
  const operationId = computed(() => inputs.result.value?.operationId);
  const current = computed<Stored | null>(() => {
    const s = stored.value;
    return s && s.operationId === operationId.value ? s : null;
  });
  const update = (patch: Partial<Omit<Stored, 'operationId'>>) => {
    const id = operationId.peek();
    if (id === undefined) return;
    stored.set({ operationId: id, open: false, profile: IDLE, ...current.peek(), ...patch });
  };

  async function load(): Promise<void> {
    const id = operationId.peek();
    if (id === undefined || current.peek()?.profile.state === 'loading') return;
    update({ open: true, profile: { state: 'loading' } });
    let profile: RunProfileState;
    try {
      profile = await ctx.deps.trpc.providerTabs.runProfile.query({
        tabId: inputs.tabId,
        operationId: id
      });
    } catch (error) {
      profile = { state: 'failed', text: (error as Error).message };
    }
    // A newer result took the tab while the read ran: its section does not take this answer.
    if (operationId.peek() === id) update({ profile });
  }

  return {
    /** The shown result is a ClickHouse read with a run to profile. */
    available: computed(() => !inputs.isPlan.value && profiledResult(inputs.result.value)),
    open: computed(() => current.value?.open ?? false),
    profile: computed<RunProfileState>(() => current.value?.profile ?? IDLE),
    toggle: () => update({ open: !(current.peek()?.open ?? false) }),
    close: () => update({ open: false }),
    /** Read the profile, or read it again after `pending` or `failed`. */
    load
  };
}

export type RunProfile = ReturnType<typeof createRunProfile>;
