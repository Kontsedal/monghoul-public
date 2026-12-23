/** Types of a window's Run action (`runSubmissions.ts`). */

import type { ReadSignal } from '@kontsedal/olas-core';
import type { ConfirmOptions } from '@renderer/platform/services';
import type { SqlOffsets } from '@renderer/platform/services/platform';
import type { ProfileSummary } from '@shared/providers/mongodb/mongoProfileInput';
import type { ProviderQueryTab, ProviderRunAnswer } from '@shared/providers/providerTab';
import type { RedisRunAnswer, RedisTab } from '@shared/providers/redis/redisTab';
import type { RedisWriteReview } from '@shared/providers/redis/redisWriteReview';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import type { SqlScriptOnError } from '@shared/providers/sql/sqlScript';
import type { SqlWriteReview } from '@shared/providers/sql/sqlWriteReview';
import type { EditorSelection, SelectedCode } from '@shared/query/querySelection';
import type { QueryTab } from '@shared/types';
import type { WriteProtectionInput } from '@shared/writeProtection';
import type { RedisConsoleLane } from './redis/redisConsoleLane';
import type { SaveLanes } from './saveLanes';

/** The connection fields a Run reads. */
export interface RunConnection {
  id: string;
  name: string;
  writeProtection?: WriteProtectionInput;
  configRevision?: number;
}

/** What `tab.execute` takes. */
export interface ExecuteVars {
  id: string;
  operationId: string;
  resultLimit?: number;
  confirmedWrite?: { digest: string };
  origin?: 'autoRun';
  /** Run this part of the code: its place and the text the user saw there. */
  selection?: SelectedCode;
}

/** What `providerTabs.execute` takes. */
export interface ProviderExecuteVars {
  tabId: string;
  expectedRequestRevision: number;
  selectionStart: number;
  selectionEnd: number;
  cursorOffset: number;
  resultLimit?: number;
  /** The window's first row; absent for the first window. */
  rowOffset?: number;
  explain?: boolean;
  /** With `explain`: the Explain request the window wants. */
  explainRequest?: SqlExplainRequest;
  operationId: string;
  /** The user's review of this write, from `prepareWriteReview`. */
  writeReviewToken?: string;
  /** A run on open: the sidecar runs a read only, and refuses anything else quietly. */
  autoRun?: boolean;
  /** The tab is in Manual commit: a write opens the tab's transaction first. */
  manualCommit?: boolean;
}

/** What `providerTabs.executeScript` takes: a Run's input, with no Explain. */
export interface ScriptExecuteVars
  extends Omit<ProviderExecuteVars, 'explain' | 'explainRequest' | 'autoRun' | 'manualCommit'> {
  /** After a statement fails: stop, or run the next ones. */
  onError: SqlScriptOnError;
  /** The tab is in Manual commit: the statements run in the tab's transaction. */
  session?: boolean;
}

/** What `providerTabs.prepareWriteReview` takes: the Run's tab, revision and place. */
export interface WriteReviewVars {
  tabId: string;
  expectedRequestRevision: number;
  selectionStart: number;
  selectionEnd: number;
  cursorOffset: number;
  /** The Run's Manual commit, so the review plans the statement as the Run does. */
  manualCommit?: boolean;
}

/** What `redisTabs.prepareWriteReview` takes: the Run's tab, revision and place. */
export interface RedisReviewVars {
  tabId: string;
  expectedRequestRevision: number;
  selectionStart: number;
  selectionEnd: number;
  cursorOffset: number;
  /** Send a command that holds a log's hidden-part marks as it is. */
  sendHiddenParts?: boolean;
}

/** What `redisTabs.execute` takes, with the review's token of a write. */
export interface RedisExecuteVars extends RedisReviewVars {
  operationId: string;
  writeReviewToken?: string;
}

/** A token needs this long left after the confirm, since the send replans first. */
export const REVIEW_MARGIN_MS = 10_000;

/** What the module reads and sends through. The command owner wires it to `ctx.deps`. */
export interface RunEnv {
  /** The Redis consoles' save lane. */
  consoleLane: RedisConsoleLane;
  /** A Redis console's Run: `redisTabs.execute`. */
  executeRedis(vars: RedisExecuteVars): Promise<RedisRunAnswer>;
  /** A single-use review token of a Redis write, and what its confirm shows. */
  prepareRedisReview(vars: RedisReviewVars): Promise<RedisWriteReview>;
  lanes: SaveLanes;
  /** `true`, `false` for Cancel, or a discard to run once the send starts the run. */
  beforeRun?: (tabId: string) => Promise<boolean | (() => void)>;
  /** The tab's record, or `null` when it is no query tab, SQL draft or Redis tab. */
  record(tabId: string): Promise<QueryTab | ProviderQueryTab | RedisTab | null>;
  connection(connectionId: string): Promise<RunConnection | undefined>;
  /** The editor buffer's text, when the tab has one. */
  code(tabId: string): string | undefined;
  confirm(options: ConfirmOptions): Promise<boolean>;
  toastError(message: string, detail?: string): void;
  execute(vars: ExecuteVars): Promise<unknown>;
  stop(vars: { operationId: string }): Promise<unknown>;
  /** The IDs of the sidecar's operations that still run. */
  runningOperations(): Promise<ReadonlySet<string>>;
  /** The summary of a draft's or a console's profile; `undefined` when the profile is gone. */
  providerProfile(connectionId: string): Promise<ProfileSummary | undefined>;
  /** The Explain request the user chose in a connection's Explain menu, or null. */
  explainChoice?(connectionId: string): Promise<SqlExplainRequest | null>;
  /**
   * Ask for a profile's password; true when the sidecar holds it. `refused` is the last refusal.
   */
  askPassword(profile: ProfileSummary, refused?: string): Promise<boolean>;
  /** The selection and caret of the draft's SQL editor in this window. */
  sqlOffsets(tabId: string): SqlOffsets | undefined;
  /** The selection of a query tab's MongoDB editor in this window. */
  querySelection?(tabId: string): EditorSelection | undefined;
  executeProvider(vars: ProviderExecuteVars): Promise<ProviderRunAnswer>;
  /** A single-use review token of a SQL write, and what its confirm shows. */
  prepareWriteReview(vars: WriteReviewVars): Promise<SqlWriteReview>;
  /** Run every statement of the place in order: `providerTabs.executeScript`. */
  executeScript(vars: ScriptExecuteVars): Promise<ProviderRunAnswer>;
  /** The review of a script that needs one: `providerTabs.prepareScriptReview`. */
  prepareScriptReview(vars: WriteReviewVars & { session?: boolean }): Promise<SqlWriteReview>;
  /** The stored executing mark's operation, which a Stop adopts first. */
  markedRun(tabId: string): string | undefined;
  /** A plain Run took the statement at the caret, so the owner shows the one-time tip. */
  onCaretRun?(tabId: string): void;
}

export interface RunOptions {
  /** How long a run whose reply was lost waits between checks of the operations list. */
  lostReplyCheckMs?: number;
  /** The clock a write review's token end is read against; `Date.now` when absent. */
  now?: () => number;
}

export interface RunRequest {
  origin?: 'autoRun';
  resultLimit?: number;
  /** Next rows and Previous rows: the window's first row, with `statement`. */
  rowOffset?: number;
  /** Load more: the result's selection while the code holds it, else all. */
  repeat?: boolean;
  /** Run `EXPLAIN` of the statement (a SQL draft only). */
  explain?: boolean;
  /** Absent: the connection's Explain menu choice. */
  explainRequest?: SqlExplainRequest;
  /** Rerun the result's own statement at this saved place. */
  statement?: { startUtf16: number; endUtf16: number; requestRevision: number };
  /** A margin button's range; the server refuses it if no longer one statement. */
  range?: {
    startUtf16: number;
    endUtf16: number;
    /** The text at the range when the button was clicked. */
    text?: string;
  };
  /** Reload rows: the grid draft follows, with no discard question. */
  keepDraft?: boolean;
  /** Every statement of the selection or text, with the tab's On error choice. */
  script?: boolean;
}

/** Executed-text position `p` maps to `sourceStartUtf16 + p - prefixUtf16`. */
export interface RunPlacement {
  operationId: string;
  executedText: string;
  sourceStartUtf16: number;
  sourceEndUtf16: number;
  prefixUtf16: number;
  /** What the run's Explain asked for; a rerun asks the same. Absent for a Run. */
  explain?: SqlExplainRequest;
  /** The saved revision the run read: a rerun of the place needs the same. */
  requestRevision: number;
}

/** One send of a prepared Run, and what the module does around it. */
export interface Prepared {
  send(operationId: string): Promise<unknown>;
  /** Ask for the password after `PASSWORD_REQUIRED`; `refused` is the last refusal. */
  askPassword?: (refused?: string) => Promise<boolean>;
  /** The sidecar answered the run. */
  answered?: (operationId: string, answer: unknown) => void;
  /** The confirm after `write-review-required`: the send with the token, or `null`. */
  review?: (signal: AbortSignal) => Promise<Prepared | null>;
  /** Asks again after `write-review-invalid`, with the new reasons. */
  reviewAgain?: (signal: AbortSignal) => Promise<Prepared | null>;
  /** A Redis command with hidden-part marks: confirm, then send, or `null` on Cancel. */
  sendHidden?: () => Promise<Prepared | null>;
  /** A SQL draft's run on open: a refusal before the run ends with nothing shown. */
  quiet?: boolean;
  /** Run script: a refusal toasts "The script was not run". */
  script?: boolean;
  /** What the toasts call the text: a Redis console runs a `command`. */
  unit?: RunUnit;
}

/** What a Run's toasts call the text it runs. */
export type RunUnit = 'query' | 'command';

/** `ran`: the sidecar took the run. `notRun`: nothing was sent. `refused`: the sidecar said no. */
export type RunOutcome = 'ran' | 'notRun' | 'refused';

export interface RunSubmissions {
  /** Each tab's newest live run that no Stop was sent for, by operation ID. */
  running: ReadSignal<ReadonlyMap<string, string>>;
  /** The tabs whose Stop is on the wire. */
  stopping: ReadSignal<ReadonlySet<string>>;
  /** Consoles in a write review; nothing is sent and Stop ends it. */
  reviewing: ReadSignal<ReadonlySet<string>>;
  /** Each draft's and console's last answered run of this window, by tab. */
  placed: ReadSignal<ReadonlyMap<string, RunPlacement>>;
  /** Per-window On error choices; none stops at the first failure. */
  scriptOnError: ReadSignal<ReadonlyMap<string, SqlScriptOnError>>;
  setScriptOnError(tabId: string, onError: SqlScriptOnError): void;
  /** Per-window Manual commit tabs; Run all then stops at its first error. */
  manualCommit: ReadSignal<ReadonlySet<string>>;
  setManualCommit(tabId: string, on: boolean): void;
  execute(tabId: string, request?: RunRequest): Promise<RunOutcome>;
  /**
   * A per-tab pre-run check on every path but run on open; true stops it. Returns the unregister.
   */
  guard(tabId: string, check: (request: RunRequest) => boolean): () => void;
  /** Send the cancel of the tab's newest run. */
  stop(tabId: string): void;
  /** `tab:execute-start`: a run of the tab started, here or elsewhere. */
  started(tabId: string, operationId?: string): void;
  /** `tab:execute-complete`: the named run ended, or with no ID, the runs seen on the tab. */
  completed(tabId: string, operationId?: string): void;
  /** A run already running at window start, checked again as a lost reply. */
  adopt(tabId: string, operationId: string): void;
}
