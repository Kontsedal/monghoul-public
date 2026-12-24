/**
 * What the sidecar is doing now, from `operation:*` pushes and the poll, in a module store. A row
 * is `displayed` only after {@link DISPLAY_DELAY_MS}, so fast operations never flicker. Tests call
 * {@link resetOperationsFeed} in `afterEach` and pass `now`.
 */
import { type ReadSignal, signal } from '@kontsedal/olas-core';
import type { OperationInfo } from '@shared/operations';
import type { AtomicEvent } from '@shared/types';

/** How long an operation must have been running before it is worth showing. */
const DISPLAY_DELAY_MS = 500;

/** A never-polled row survives absence this long, since the poll can beat the enqueue. */
const ENQUEUE_GRACE_MS = 5000;

/** The four pushes `OperationsModel` emits, narrowed out of the atomic-event union. */
export type OperationLifecycleEvent = Extract<
  AtomicEvent,
  { type: 'operation:started' | 'operation:updated' | 'operation:settled' | 'operation:removed' }
>;

export interface TrackedOperation {
  info: OperationInfo;
  /** Passed the 500ms gate — or was already old when we first heard about it. */
  displayed: boolean;
  /** Client receipt time (`deps.now()`), which is what the sweep's grace is measured from. */
  firstSeenAt: number;
  /** Ever present in a poll snapshot. Absent-from-a-poll only means "gone" once this is true. */
  seenInPoll: boolean;
}

const tracked = signal<ReadonlyMap<string, TrackedOperation>>(new Map());

/** Every operation the client is tracking, displayed or still inside its gate. */
export const operationsMap: ReadSignal<ReadonlyMap<string, TrackedOperation>> = tracked;

/** `longTask()` runs, kept through their settle so a progress modal learns the verdict. */
const watched = new Set<string>();

/** Keep {@link id}'s verdict even if it settles inside the display gate. Idempotent. */
export function watchOperation(id: string): void {
  watched.add(id);
}

/** Release {@link id} — its verdict has been consumed, or the run was abandoned. Idempotent. */
export function unwatchOperation(id: string): void {
  watched.delete(id);
}

const displayTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearDisplayTimer(id: string): void {
  const timer = displayTimers.get(id);
  if (timer === undefined) return;
  clearTimeout(timer);
  displayTimers.delete(id);
}

/** An unparseable stamp reads as old, so the row shows late rather than never. */
function ageOf(info: OperationInfo, now: number): number {
  const created = Date.parse(info.createdAt);
  return Number.isNaN(created) ? DISPLAY_DELAY_MS : now - created;
}

function armDisplayTimer(id: string, delay: number): void {
  clearDisplayTimer(id);
  const timer = setTimeout(() => {
    displayTimers.delete(id);
    const current = tracked.peek().get(id);
    // Only a row still here and running; otherwise this fire would resurrect it.
    if (current === undefined || current.displayed || current.info.status !== 'running') return;
    const next = new Map(tracked.peek());
    next.set(id, { ...current, displayed: true });
    tracked.set(next);
  }, delay);
  displayTimers.set(id, timer);
}

function remove(id: string): void {
  clearDisplayTimer(id);
  if (!tracked.peek().has(id)) return;
  const next = new Map(tracked.peek());
  next.delete(id);
  tracked.set(next);
}

/** An order-insensitive upsert; a settled row never displayed is dropped unless watched. */
export function applyOperationEvent(event: OperationLifecycleEvent, now: number): void {
  if (event.type === 'operation:removed') {
    remove(event.payload.operationId);
    return;
  }

  const info = event.payload.operation;
  const existing = tracked.peek().get(info.id);
  const running = info.status === 'running';

  if (!running && !existing?.displayed && !watched.has(info.id)) {
    remove(info.id);
    return;
  }

  const next = new Map(tracked.peek());
  if (existing?.displayed) {
    // Already on screen: carry the verdict, and let the row's own status hide its Cancel.
    next.set(info.id, { ...existing, info });
    tracked.set(next);
    return;
  }

  const age = ageOf(info, now);
  // A settled row is kept only when watched, never displayed.
  const displayed = running && age >= DISPLAY_DELAY_MS;
  next.set(info.id, {
    info,
    displayed,
    firstSeenAt: existing?.firstSeenAt ?? now,
    seenInPoll: existing?.seenInPoll ?? false
  });
  tracked.set(next);

  if (displayed || !running) clearDisplayTimer(info.id);
  else armDisplayTimer(info.id, Math.max(0, Math.min(DISPLAY_DELAY_MS, DISPLAY_DELAY_MS - age)));
}

/**
 * Reconcile against a poll snapshot through the same gate. A missing row goes if it settled or was
 * polled before; a never-polled one gets {@link ENQUEUE_GRACE_MS}.
 */
export function reconcileOperations(list: OperationInfo[], now: number): void {
  const next = new Map(tracked.peek());
  const listed = new Set<string>();
  let changed = false;

  for (const info of list) {
    listed.add(info.id);
    const existing = next.get(info.id);
    const running = info.status === 'running';

    if (existing === undefined) {
      // A settled row nobody watches lived between two polls.
      if (!running && !watched.has(info.id)) continue;
      const age = ageOf(info, now);
      // The same gate as the push path.
      const displayed = running && age >= DISPLAY_DELAY_MS;
      next.set(info.id, { info, displayed, firstSeenAt: now, seenInPoll: true });
      changed = true;
      if (!displayed && running) {
        armDisplayTimer(info.id, Math.max(0, Math.min(DISPLAY_DELAY_MS, DISPLAY_DELAY_MS - age)));
      }
      continue;
    }

    if (!running && !existing.displayed && !watched.has(info.id)) {
      clearDisplayTimer(info.id);
      next.delete(info.id);
      changed = true;
      continue;
    }

    // A stale poll would resurrect a settled row; `createdAt` tells a reused id's new run apart.
    const startedAt = Date.parse(info.createdAt);
    const knownStartedAt = Date.parse(existing.info.createdAt);
    const stale =
      running &&
      existing.info.status !== 'running' &&
      !Number.isNaN(startedAt) &&
      !Number.isNaN(knownStartedAt) &&
      startedAt <= knownStartedAt;

    // A row inside its gate keeps it.
    next.set(info.id, { ...existing, info: stale ? existing.info : info, seenInPoll: true });
    changed = true;
  }

  for (const [id, row] of tracked.peek()) {
    if (listed.has(id)) continue;
    const settled = row.info.status !== 'running';
    const pastGrace = now - row.firstSeenAt > ENQUEUE_GRACE_MS;
    if (!settled && !row.seenInPoll && !pastGrace) continue;
    clearDisplayTimer(id);
    next.delete(id);
    changed = true;
  }

  if (changed) tracked.set(next);
}

/** Test-only: drops every row and gate timer. */
export function resetOperationsFeed(): void {
  for (const timer of displayTimers.values()) clearTimeout(timer);
  displayTimers.clear();
  watched.clear();
  tracked.set(new Map());
}
