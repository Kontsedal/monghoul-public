/**
 * The words the Logs modal prints for a connection row: the stage a connection
 * failed at, the phase of a step, who started the work and why, and the summary that Copy
 * summary puts on the clipboard.
 *
 * Two lists reach the screen. A failed connection row's `error.phase` is a stage of
 * `CONNECTION_STAGES`. A step's `phase` is a phase of the step list, which adds `identity`,
 * `queued`, `executing`, `cancelling`, `committing` and `cleanup`. One table holds both, since a
 * stage is also a step phase. A word that a newer sidecar sends and this table does not know
 * prints as the word with a capital letter. It never throws.
 */
import type { ActivityRow } from '@renderer/data/queries/operationLogs';
import { formatDuration } from '@renderer/utils/formatters';
import { CONNECTION_STAGES, type ConnectionStage } from '@shared/activity';
import {
  activityTarget,
  displayState,
  getActivityTypeLabel,
  STATE_LABEL
} from './logsModal.helpers';

/** A phase as a step title, and the words after "Failed while" for a stage. */
const PHASE_WORDS: Record<string, { title: string; failedWhile?: string }> = {
  resolving: { title: 'Finding the host', failedWhile: 'finding the host' },
  tunnel: { title: 'Opening the SSH tunnel', failedWhile: 'opening the SSH tunnel' },
  tcp: { title: 'Reaching the server', failedWhile: 'reaching the server' },
  tls: { title: 'Securing the connection', failedWhile: 'securing the connection' },
  auth: { title: 'Signing in', failedWhile: 'signing in' },
  'select-target': { title: 'Opening the database', failedWhile: 'opening the database' },
  connect: { title: 'Connecting', failedWhile: 'connecting' },
  identity: { title: 'Checking the server', failedWhile: 'checking the server' },
  unknown: { title: 'Unknown step' },
  queued: { title: 'Waiting for a free slot' },
  executing: { title: 'Running' },
  cancelling: { title: 'Stopping' },
  committing: { title: 'Committing' },
  cleanup: { title: 'Cleaning up' }
};

function capitalized(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** A step's phase as its title: "Signing in". */
export function phaseTitle(phase: string): string {
  return PHASE_WORDS[phase]?.title ?? capitalized(phase);
}

/** Whether a stored `error.phase` is a stage. An older row's phase is free text. */
export function isConnectionStage(phase: string | undefined): phase is ConnectionStage {
  return phase !== undefined && (CONNECTION_STAGES as readonly string[]).includes(phase);
}

/**
 * The first line of a failed connection row: "Failed while signing in". Undefined when the row
 * has no stage, so an older row's free text is never read as a stage.
 */
export function failedWhile(error: ActivityRow['error'] | undefined): string | undefined {
  if (!error || !isConnectionStage(error.phase)) return undefined;
  const words = PHASE_WORDS[error.phase]?.failedWhile;
  return words ? `Failed while ${words}` : 'Failed, step unknown';
}

/** The word for who started the work, when it is not the user. */
export const SYSTEM_ORIGIN_WORD = 'Automatic';
export const SYSTEM_ORIGIN_TITLE = 'Started by Monghoul, not by you';

/** Why the work started, when the row says: "Connection lost, so Monghoul reconnected". */
export function reasonWords(row: Pick<ActivityRow, 'reason'>): string | undefined {
  switch (row.reason) {
    case 'connection-lost':
      return 'Connection lost, so Monghoul reconnected';
    case 'retry':
      return 'A retry';
    case 'restart':
      return 'Ended by a restart of Monghoul';
    case 'superseded':
      return 'A newer run replaced it';
    default:
      return undefined;
  }
}

/** "attempt 3", for a reconnect. */
export function attemptWords(row: Pick<ActivityRow, 'attempt'>): string | undefined {
  return row.attempt === undefined ? undefined : `attempt ${row.attempt}`;
}

/** "3 attempts, 1 failed, 1 running", the children of a nested row. */
export function childrenWords(children: ActivityRow['children']): string | undefined {
  if (!children || children.total === 0) return undefined;
  const parts = [`${children.total} ${children.total === 1 ? 'attempt' : 'attempts'}`];
  if (children.failed > 0) parts.push(`${children.failed} failed`);
  if (children.running > 0) parts.push(`${children.running} running`);
  return parts.join(', ');
}

/**
 * What Copy summary copies: the type, the state, the duration, the connection, the stage and the
 * stored message. The message is the sidecar's stored text, which it already redacted and cut,
 * and this adds nothing to it.
 */
export function summaryText(row: ActivityRow): string {
  const { connectionName } = activityTarget(row);
  const lines = [
    [
      getActivityTypeLabel(row),
      STATE_LABEL[displayState(row.state)].toLowerCase(),
      row.durationMs === null ? undefined : formatDuration(row.durationMs)
    ]
      .filter(Boolean)
      .join(', ')
  ];
  if (connectionName) lines.push(`Connection: ${connectionName}`);
  lines.push(`Started: ${row.startedAt}`);
  const reason = reasonWords(row);
  if (reason) lines.push(reason);
  const stage = failedWhile(row.error);
  if (stage) lines.push(stage);
  if (row.error?.code) lines.push(`Code: ${row.error.code}`);
  if (row.error?.message) lines.push(row.error.message);
  return lines.join('\n');
}

/**
 * A row's clock time, "12:05:30", in the user's locale. The list's day label holds the
 * day, so the row says only the time. A relative age such as "68d ago" on every row would tell
 * rows of one day apart by nothing.
 */
export function clockTime(startedAt: string): string {
  const date = new Date(startedAt);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

/** The local day of a time, as a key. Rows of one day share it. */
export function dayKey(startedAt: string): string {
  const date = new Date(startedAt);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/**
 * The label over the first row of a day: "Today", "Yesterday", or the day as "Sun, 30
 * Aug", with the year when it is not this year's.
 */
export function dayWords(startedAt: string, now: number): string {
  const date = new Date(startedAt);
  if (Number.isNaN(date.getTime())) return '';
  const today = new Date(now);
  const yesterday = new Date(now);
  yesterday.setDate(today.getDate() - 1);
  if (dayKey(startedAt) === dayKey(today.toISOString())) return 'Today';
  if (dayKey(startedAt) === dayKey(yesterday.toISOString())) return 'Yesterday';
  return date.toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' })
  });
}

/**
 * The detail's headline: what ran and how it ended, as a sentence. "Import failed after
 * 8.41 s", "Query succeeded in 90 ms", "Query is running". A root whose attempt still runs says
 * so after its own outcome, "Query succeeded · 1 attempt still running", because a green tick
 * beside a running reconnect would read as one fact.
 */
export function outcomeSentence(
  row: Pick<ActivityRow, 'category' | 'action' | 'state' | 'durationMs' | 'children'>
): string {
  const type = getActivityTypeLabel(row);
  const took = row.durationMs === null ? '' : formatDuration(row.durationMs);
  const state = displayState(row.state);
  const sentence =
    state === 'running'
      ? `${type} is running`
      : state === 'success'
        ? took
          ? `${type} succeeded in ${took}`
          : `${type} succeeded`
        : state === 'error'
          ? took
            ? `${type} failed after ${took}`
            : `${type} failed`
          : state === 'cancelled'
            ? took
              ? `${type} was cancelled after ${took}`
              : `${type} was cancelled`
            : state === 'interrupted'
              ? took
                ? `${type} was interrupted after ${took}`
                : `${type} was interrupted`
              : `${type}: the outcome is not known`;
  const running = row.children?.running ?? 0;
  if (state === 'running' || running === 0) return sentence;
  return `${sentence} · ${running} ${running === 1 ? 'attempt' : 'attempts'} still running`;
}
