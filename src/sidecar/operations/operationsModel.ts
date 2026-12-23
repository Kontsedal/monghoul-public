import type { AtomicEvent } from '../../shared/events';
import {
  type OperationInfo,
  type OperationKind,
  WAITING_FOR_SLOT_TEXT
} from '../../shared/operations';
import type { RunOwner } from '../../shared/providers/queryRun';
import { unattendedTransportGeneration } from '../mcp/activity/mcpActivityContext';
import { hasTransportGenerationEnded } from '../mcp/transport/transportGeneration';
import { broadcastEvent } from '../platform/eventBus';
import { logger, serializeError } from '../platform/logger';

/** Stops an operation's work; `cause` says why, and absent means a user stop. */
export type StopFunction = (cause?: StopCause) => void;

/** Operations that run the user's code, which a stricter write protection stops. */
export const USER_CODE_KINDS: ReadonlySet<OperationKind> = new Set<OperationKind>([
  'query',
  'explain',
  'preview',
  'generatedWrite'
]);

/** Why an operation was cancelled. `superseded`: a newer run of the same tab stopped it. */
export type StopReason =
  'user' | 'superseded' | 'mcp-stopped' | 'profile-changed' | 'protection-changed';

/** A stop reason, or the shutdown that `stopAll` is. */
export type StopCause = StopReason | 'shutdown';

const STOP_REASON_TEXT: Record<StopReason, string> = {
  user: 'Cancelled by user',
  superseded: 'Replaced by a newer run',
  'mcp-stopped': 'Cancelled because AI access stopped',
  'profile-changed': 'Cancelled because the connection settings changed',
  'protection-changed': 'Cancelled because write protection changed'
};

/** What to do after a write with no answer, as `WRITE_OUTCOME_UNKNOWN_TEXT` says it. */
const CHECK_BEFORE_RERUN = 'Check the database before you run it again.';

/** How long a settled row stays in the registry so the UI can show its verdict. */
const LINGER_MS = 5000;

/**
 * Minimum gap between two `operation:updated` broadcasts of one operation: workers post per batch
 * and the SSE queue is unbounded. The trailing broadcast carries the latest state, and settling is
 * never throttled.
 */
const UPDATE_THROTTLE_MS = 200;

/** What a producer describes when it registers an operation. */
export interface RegisterOptions {
  kind: OperationKind;
  title: string;
  connectionId?: string;
  /** The copy target, when it is not `connectionId`. Deleting either profile stops the copy. */
  targetConnectionId?: string;
  /** The configuration revision read. User code read under the protection floor stops at once. */
  configRevision?: number;
  /** Defaults to `'Running…'`. */
  progressDescription?: string;
  /** `true` reports 0-100; the default reports nothing and renders as a spinner. */
  determinate?: boolean;
  /** `false` hides the Cancel affordance. Defaults to `true`. */
  cancellable?: boolean;
  /** No cancel or fail toasts: the awaited request already rejects with the error. */
  quiet?: boolean;
  /** Atomic events to broadcast on successful completion */
  onSuccess?: AtomicEvent[];
  /** Atomic events to broadcast on failure (in addition to the auto-generated error toast) */
  onError?: AtomicEvent[];
  /**
   * The owning tab: closing it stops the operation. The client reads it too, to show a suspended
   * Database Map tab as busy.
   */
  tabId?: string;
  /** Serves every caller that joins it, such as the pool's connect, so no MCP stop cancels it. */
  shared?: boolean;
  /** Who owns the run's resources; it decides the transport generation. Absent: the ambient one. */
  owner?: RunOwner;
}

/** The registry's own copy of an operation: what the client sees, plus server-only wiring. */
interface OperationRecord extends OperationInfo {
  /**
   * The MCP transport generation that started it unattended; stopping that generation cancels it.
   */
  transportGeneration?: number;
  /** The run's owner, when the registrant named one. Server-side; not in `OperationInfo`. */
  owner?: RunOwner;
  onSuccess?: AtomicEvent[];
  onError?: AtomicEvent[];
  quiet: boolean;
}

interface OperationData {
  stopFn: StopFunction;
  /** The display record. Every registered operation has one — there is no invisible class. */
  taskInfo: OperationRecord;
  /** `Date.now()` of the last `operation:updated` broadcast — see `UPDATE_THROTTLE_MS`. */
  lastProgressBroadcastAt: number;
  /** The broadcast at the end of the window, for an update the throttle held back. */
  trailingBroadcast?: ReturnType<typeof setTimeout>;
  /** Only a requested stop ends it (`setStopOnRequestOnly`). */
  stopOnRequestOnly?: boolean;
  /** The row text from before the wait for a slot; it comes back when the wait ends. */
  textBeforeWait?: string;
  /** The run has its verdict and is storing it: a stop no longer changes how it ends. */
  settling?: true;
}

export class OperationsModel {
  public operations: Map<string, OperationData> = new Map();
  /** Connections deleted in this process (`closeConnection`). IDs are never used again. */
  private readonly closedConnections = new Set<string>();
  /** Per profile, the lowest configuration revision user code may still run at. */
  private readonly protectionFloors = new Map<string, number>();

  /** Every registration describes itself, so all sidecar work is visible. */
  register(id: string, stopFn: StopFunction, options: RegisterOptions): void {
    const record = toRecord(id, options);
    const generation = options.owner
      ? options.owner.kind === 'mcp'
        ? options.owner.transportGeneration
        : undefined
      : options.shared
        ? undefined
        : unattendedTransportGeneration();
    if (generation !== undefined) record.transportGeneration = generation;
    if (options.owner) record.owner = options.owner;
    this.operations.set(id, { stopFn, taskInfo: record, lastProgressBroadcastAt: 0 });
    this.emit({ type: 'operation:started', payload: { operation: toInfo(record) } });
    // A request that read a profile before its delete can register after it, and a tool call
    // that started before an MCP stop can register after the stop: either stops at once.
    const endedGeneration = generation !== undefined && hasTransportGenerationEnded(generation);
    if (this.touchesClosed(record)) this.stopSafely(id);
    else if (endedGeneration) this.stopSafely(id, 'mcp-stopped');
    else if (this.readOldProtection(record.kind, record.connectionId, options.configRevision)) {
      // It read the profile before a stricter protection and registered after its stop.
      this.stopSafely(id, 'protection-changed');
    }
  }

  /** A stricter write protection at `revision`: user code that read an older one is stale. */
  raiseProtectionFloor(connectionId: string, revision: number): void {
    if (revision > (this.protectionFloors.get(connectionId) ?? 0)) {
      this.protectionFloors.set(connectionId, revision);
    }
  }

  private readOldProtection(
    kind: OperationKind,
    connectionId: string | undefined,
    revision: number | undefined
  ): boolean {
    if (!USER_CODE_KINDS.has(kind) || connectionId === undefined || revision === undefined) {
      return false;
    }
    return revision < (this.protectionFloors.get(connectionId) ?? 0);
  }

  /**
   * Swap in the real stop function once the worker exists. If a cancel landed in between, it runs
   * at once.
   */
  setStopFn(id: string, stopFn: StopFunction): void {
    const operation = this.operations.get(id);
    if (!operation) return;
    operation.stopFn = stopFn;
    if (operation.taskInfo.status === 'cancelled') stopFn();
  }

  /** A requested Cancel. A row registered `cancellable: false` refuses it; `stop` still applies. */
  requestCancel(id: string): { stopped: boolean; notCancellable?: true } {
    const info = this.operations.get(id)?.taskInfo;
    if (info?.status === 'running' && info.cancellable === false) {
      return { stopped: false, notCancellable: true };
    }
    return { stopped: this.stop(id) };
  }

  /**
   * Only a requested stop ends the operation from here on; sweeps leave it to finish. A ClickHouse
   * write calls it once sent, since a KILL would leave part of it saved.
   */
  setStopOnRequestOnly(id: string): void {
    const operation = this.operations.get(id);
    if (operation?.taskInfo.status !== 'running') return;
    operation.stopOnRequestOnly = true;
  }

  /** Its work passed a point a stop cannot undo. */
  setNotCancellable(id: string): void {
    const operation = this.operations.get(id);
    if (operation?.taskInfo.status !== 'running') return;
    operation.taskInfo.cancellable = false;
    this.emit({ type: 'operation:updated', payload: { operation: toInfo(operation.taskInfo) } });
  }

  /**
   * The run has its verdict: a stop from here is refused, so a Stop pressed while the result is
   * stored does not mark a finished run cancelled. The row shows nothing new.
   */
  setSettling(id: string): void {
    const operation = this.operations.get(id);
    if (operation?.taskInfo.status === 'running') operation.settling = true;
  }

  /** The run waits for an admission slot, or stopped waiting; sent at once, past the throttle. */
  setWaitingForSlot(id: string, waiting: boolean): void {
    const operation = this.operations.get(id);
    if (operation?.taskInfo.status !== 'running') return;
    const info = operation.taskInfo;
    if ((info.waitingForSlot === true) === waiting) return;
    if (waiting) {
      operation.textBeforeWait = info.progressDescription;
      info.waitingForSlot = true;
      info.progressDescription = WAITING_FOR_SLOT_TEXT;
    } else {
      delete info.waitingForSlot;
      info.progressDescription = operation.textBeforeWait ?? info.progressDescription;
      operation.textBeforeWait = undefined;
    }
    operation.lastProgressBroadcastAt = Date.now();
    this.emit({ type: 'operation:updated', payload: { operation: toInfo(info) } });
  }

  /** False for an unknown or settled id: cancelling a lingering finished task would mislabel it. */
  stop(id: string, reason: StopReason = 'user'): boolean {
    const operation = this.operations.get(id);
    if (!operation) return false;

    const info = operation.taskInfo;
    if (info.status !== 'running') return false;
    // A query past its point of no return (a SQL write whose COMMIT went out) is not stopped and
    // keeps its row: it ends as its outcome says, and the caller hears that nothing stopped.
    if (info.kind === 'query' && info.cancellable === false) return false;
    if (operation.settling) return false;
    operation.stopFn(reason);

    // Keep the row in the map so the frontend can see the cancelled status.
    info.status = 'cancelled';
    info.progressDescription = STOP_REASON_TEXT[reason];

    if (!info.quiet) {
      this.emit({
        type: 'toast:show',
        payload: { message: `${info.title} cancelled`, level: 'info' }
      });
    }
    this.emit({ type: 'operation:settled', payload: { operation: toInfo(info) } });
    this.scheduleRemoval(id, operation);
    return true;
  }

  /**
   * Cancel every operation of a tab, so a closed tab leaves no cursor or row behind. Every close
   * path reaches it through `WorkspaceModel.removeTab`. Returns how many were running.
   */
  stopByTabId(tabId: string): number {
    let stopped = 0;
    for (const [id, operation] of this.operations) {
      if (operation.taskInfo.tabId === tabId && this.stopSafely(id)) stopped++;
    }
    return stopped;
  }

  /**
   * Cancel every operation of a connection and every copy into it. Returns how many were running.
   */
  stopByConnectionId(connectionId: string): number {
    let stopped = 0;
    for (const [id, operation] of this.operations) {
      const { taskInfo } = operation;
      const touches =
        taskInfo.connectionId === connectionId || taskInfo.targetConnectionId === connectionId;
      if (touches && this.stopSafely(id)) stopped++;
    }
    return stopped;
  }

  /**
   * Cancel a profile's work when a disconnect or an edit ends its client; pool connects are
   * cancelled by the pool. Returns how many were running.
   */
  stopProfileWork(
    connectionId: string,
    reason: StopReason,
    only?: ReadonlySet<OperationKind>
  ): number {
    let stopped = 0;
    for (const [id, operation] of this.operations) {
      const { taskInfo } = operation;
      if (taskInfo.kind === 'connect') continue;
      // A stricter protection stops the user's code only.
      if (only !== undefined && !only.has(taskInfo.kind)) continue;
      const touches =
        taskInfo.connectionId === connectionId || taskInfo.targetConnectionId === connectionId;
      if (touches && this.stopSafely(id, reason)) stopped++;
    }
    return stopped;
  }

  /** Mark a connection deleted: cancel its operations now, and any that register later. */
  closeConnection(connectionId: string): number {
    this.closedConnections.add(connectionId);
    return this.stopByConnectionId(connectionId);
  }

  /**
   * Cancel what an assistant started unattended under `generation`. Returns how many were running.
   */
  stopByTransportGeneration(generation: number): number {
    let stopped = 0;
    for (const [id, operation] of this.operations) {
      const owned = operation.taskInfo.transportGeneration === generation;
      if (owned && this.stopSafely(id, 'mcp-stopped')) stopped++;
    }
    return stopped;
  }

  /** Undoes `closeConnection` when the delete fails; what it cancelled stays cancelled. */
  reopenConnection(connectionId: string): void {
    this.closedConnections.delete(connectionId);
  }

  private touchesClosed(record: OperationRecord): boolean {
    return [record.connectionId, record.targetConnectionId].some(
      (connectionId) => connectionId !== undefined && this.closedConnections.has(connectionId)
    );
  }

  /** `stop` for a sweep: a throwing stop is logged, and stop-on-request rows are skipped. */
  private stopSafely(id: string, reason: StopReason = 'user'): boolean {
    if (this.operations.get(id)?.stopOnRequestOnly) return false;
    try {
      return this.stop(id, reason);
    } catch (error) {
      logger.warn({ operationId: id, error: serializeError(error) }, 'An operation did not stop');
      return false;
    }
  }

  /**
   * One trailing `operation:updated` if it still runs; the timer does not keep the process alive.
   */
  private trailing(id: string, operation: OperationData, delayMs: number) {
    const timer = setTimeout(() => {
      operation.trailingBroadcast = undefined;
      if (this.operations.get(id) !== operation || operation.taskInfo.status !== 'running') return;
      operation.lastProgressBroadcastAt = Date.now();
      this.emit({ type: 'operation:updated', payload: { operation: toInfo(operation.taskInfo) } });
    }, delayMs);
    (timer as { unref?: () => void }).unref?.();
    return timer;
  }

  remove(id: string): void {
    const operation = this.operations.get(id);
    if (operation?.trailingBroadcast !== undefined) clearTimeout(operation.trailingBroadcast);
    if (!this.operations.delete(id)) return;
    this.emit({ type: 'operation:removed', payload: { operationId: id } });
  }

  has(id: string): boolean {
    return this.operations.has(id);
  }

  /** A null percentage keeps the spinner, as for an export with no row limit. */
  updateProgress(id: string, progress: number | null, progressDescription: string): void {
    const operation = this.operations.get(id);
    if (!operation) return;
    const info = operation.taskInfo;

    // Ignore updates for tasks that are already cancelled or failed
    if (info.status !== 'running' && info.status !== 'completed') return;

    const prevProgress = info.progress;
    const prevStatus = info.status;
    info.progress = progress;
    // A run that waits for a slot keeps its wait text; the new text shows when the wait ends.
    if (info.waitingForSlot) operation.textBeforeWait = progressDescription;
    else info.progressDescription = progressDescription;

    // Auto-update status to completed when reaching 100%
    if (progress === 100 && (prevProgress === null || prevProgress < 100)) {
      info.status = 'completed';
    }

    if (info.status === 'completed' && prevStatus !== 'completed') {
      // Broadcast onSuccess events when the task transitions to completed
      if (info.onSuccess) for (const event of info.onSuccess) this.emit(event);
      this.emit({ type: 'operation:settled', payload: { operation: toInfo(info) } });
      return;
    }

    if (info.status !== 'running') return;
    const now = Date.now();
    const waited = now - operation.lastProgressBroadcastAt;
    if (waited < UPDATE_THROTTLE_MS) {
      operation.trailingBroadcast ??= this.trailing(id, operation, UPDATE_THROTTLE_MS - waited);
      return;
    }
    operation.lastProgressBroadcastAt = now;
    this.emit({ type: 'operation:updated', payload: { operation: toInfo(info) } });
  }

  /** Settle successfully, for an indeterminate operation too. The row lingers `LINGER_MS`. */
  complete(id: string): void {
    const operation = this.operations.get(id);
    if (!operation) return;
    const info = operation.taskInfo;
    if (info.status !== 'running') return;

    info.status = 'completed';
    // A determinate bar ends full; an indeterminate one never had a number to show.
    if (info.progress !== null) info.progress = 100;

    if (info.onSuccess) for (const event of info.onSuccess) this.emit(event);
    this.emit({ type: 'operation:settled', payload: { operation: toInfo(info) } });
    this.scheduleRemoval(id, operation);
  }

  /** Call before `updateProgress(100)` for messages that carry result data. */
  setOnSuccess(id: string, events: AtomicEvent[]): void {
    const operation = this.operations.get(id);
    if (operation && operation.taskInfo.status === 'running') {
      operation.taskInfo.onSuccess = events;
    }
  }

  /** Every registered operation — there is no displayable/cancel-only split to filter on. */
  getAll(): OperationInfo[] {
    return Array.from(this.operations.values(), (operation) => toInfo(operation.taskInfo));
  }

  markAsFailed(id: string, errorMessage: string, options: { toast?: boolean } = {}): void {
    const info = this.operations.get(id)?.taskInfo;
    // A cancelled task stays cancelled: a terminated worker settles on the error path.
    if (!info || info.status === 'cancelled') return;

    info.status = 'failed';
    // Progress stays where the work stopped, as a cancelled task's does.
    info.progressDescription = `Failed: ${errorMessage}`;

    // Auto-broadcast error toast from task title, unless the caller shows the failure itself.
    if (!info.quiet && options.toast !== false) {
      this.emit({
        type: 'toast:show',
        payload: { message: `${info.title} failed: ${errorMessage}`, level: 'error' }
      });
    }

    // Broadcast additional onError events. These are the producer's own, not a generated
    // notification, so `quiet` does not touch them.
    if (info.onError) for (const event of info.onError) this.emit(event);

    this.emit({ type: 'operation:settled', payload: { operation: toInfo(info) } });
  }

  /**
   * A run whose write went out with no answer of how it ended. It is not failed: a failed row
   * reads as nothing saved, and invites a second run.
   */
  markAsUnknown(id: string, message: string): void {
    const info = this.operations.get(id)?.taskInfo;
    if (info?.status !== 'running') return;
    info.status = 'unknown';
    info.progressDescription = message;
    if (!info.quiet) {
      // A warning, not news: the database may or may not hold the write, and a second run could
      // apply it twice.
      const advice = message.includes(CHECK_BEFORE_RERUN) ? '' : ` ${CHECK_BEFORE_RERUN}`;
      this.emit({
        type: 'toast:show',
        payload: { message: `${info.title}: ${message}${advice}`, level: 'warning' }
      });
    }
    this.emit({ type: 'operation:settled', payload: { operation: toInfo(info) } });
  }

  /** Extra failure events, such as a toast only windows see. */
  setOnError(id: string, events: AtomicEvent[]): void {
    const info = this.operations.get(id)?.taskInfo;
    if (info) info.onError = events;
  }

  /** Terminate all running operations. Called during graceful shutdown. */
  stopAll(): void {
    for (const [id, operation] of this.operations) {
      try {
        operation.stopFn('shutdown');
      } catch {}
      this.operations.delete(id);
    }
  }

  /**
   * Drop a settled row after its verdict window, if it is still the same row: an id such as
   * `connect:<id>` is reused by the next attempt.
   */
  private scheduleRemoval(id: string, operation: OperationData): void {
    setTimeout(() => {
      if (this.operations.get(id) !== operation) return;
      this.operations.delete(id);
      this.emit({ type: 'operation:removed', payload: { operationId: id } });
    }, LINGER_MS);
  }

  private emit(event: AtomicEvent): void {
    broadcastEvent(event);
  }
}

/** Strip the server-only fields — `onSuccess`/`onError`/`quiet` never leave the sidecar. */
function toInfo(record: OperationRecord): OperationInfo {
  return {
    id: record.id,
    kind: record.kind,
    status: record.status,
    progress: record.progress,
    title: record.title,
    progressDescription: record.progressDescription,
    createdAt: record.createdAt,
    connectionId: record.connectionId,
    ...(record.targetConnectionId ? { targetConnectionId: record.targetConnectionId } : {}),
    ...(record.tabId ? { tabId: record.tabId } : {}),
    // A settled row waits for nothing.
    ...(record.waitingForSlot && record.status === 'running' ? { waitingForSlot: true } : {}),
    cancellable: record.cancellable
  };
}

function toRecord(id: string, info: RegisterOptions): OperationRecord {
  return {
    id,
    kind: info.kind,
    status: 'running',
    progress: info.determinate ? 0 : null,
    title: info.title,
    progressDescription: info.progressDescription ?? 'Running…',
    createdAt: new Date().toISOString(),
    connectionId: info.connectionId,
    ...(info.targetConnectionId ? { targetConnectionId: info.targetConnectionId } : {}),
    ...(info.tabId ? { tabId: info.tabId } : {}),
    cancellable: info.cancellable ?? true,
    quiet: info.quiet ?? false,
    onSuccess: info.onSuccess,
    onError: info.onError
  };
}
