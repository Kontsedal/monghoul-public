/**
 * A Redis console's surface, attached by the tab controller to a readable `console` tab.
 *
 * - The text: the record's until the user types; the console lane saves it 250 ms after the last
 *   change with its base revision. Another window's record replaces it only while nothing is
 *   unsaved; a conflict keeps the local text until the user picks.
 * - The database: a change goes through the lane at once; the server clears the stored result and
 *   stops a run.
 * - Run and Stop go through the window's Run action, so a run outlives this controller. The phase
 *   is `running`, `stopping` while a Stop is on the wire, or `reviewing` while a write's review
 *   reads keys or waits on its confirm.
 * - The result: `redisOutcome` of the stored result, the view it offers, Raw text, the Tree's
 *   document and a flat reply's grid. Retry re-runs the shown command when this window ran it and
 *   the text still holds it.
 * - The text is analyzed 150 ms after the last change (`analyzeConsole`). The analysis and
 *   completion load with the first console, not at boot.
 */
import {
  type CtrlApi,
  computed,
  defineController,
  type ReadSignal,
  signal
} from '@kontsedal/olas-core';
import {
  blockRunUnderReview,
  readReviewedRequests,
  readReviewedTabs
} from '@renderer/features/aiActivity/reviewedTabs';
import type { RunOutcome } from '@renderer/workspace/providers/runSubmissions.types';
import type { RedisTab } from '@shared/providers/redis/redisTab';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import type { ConsoleSuggestion } from './redisConsole.completion';
import { createRanCommand } from './redisConsole.ranCommand';
import { createConsoleResultViews } from './redisConsole.resultViews';
import { createConsoleToolbar } from './redisConsole.toolbar';

export interface RedisConsoleProps {
  tabId: string;
  /** The tab's record, as the tab controller reads it. */
  record: ReadSignal<RedisTab | undefined>;
}

export type ConsolePhase = 'idle' | 'reviewing' | 'running' | 'stopping';

/** The most characters of a command a new favorite's name takes. */
const FAVORITE_NAME_CHARS = 60;

/**
 * The name a new favorite takes: the console's title when the user or a favorite gave
 * it one, else the first command of the text, cut at 60 characters, because `db0 console` names
 * no command, and a database change renames the console, not its favorite.
 */
export function favoriteNameOf(title: string, text: string): string {
  if (!/^db[0-9]+ console$/.test(title)) return title;
  const first = text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '');
  if (!first) return title;
  // Cut by code points, so an emoji at the cut is not split into a lone surrogate.
  const chars = Array.from(first);
  return chars.length > FAVORITE_NAME_CHARS
    ? `${chars.slice(0, FAVORITE_NAME_CHARS).join('')}…`
    : first;
}

/** How long the analysis waits after the last change. */
export const CONSOLE_ANALYSIS_MS = 150;

export const redisConsoleController = defineController((ctx, props: RedisConsoleProps) => {
  const { tabId, record } = props;
  const lane = ctx.deps.commands.consoleLane();
  const runs = ctx.deps.commands.runs();

  /** The text and database the user edits; the record's until the user changes them. */
  const localText = signal<string | null>(null);
  const localDatabase = signal<string | null>(null);

  // A record replaces the local text only when the lane accepts it.
  ctx.effect(() => {
    const tab = record.value;
    if (!tab || tab.unavailable || !tab.console) return;
    const revision = tab.console.requestRevision;
    if (!lane.accepts(tabId, revision)) return;
    lane.observe(tabId, revision, { text: tab.console.text, database: tab.database });
    const shown = localText.peek();
    localText.set(tab.console.text);
    localDatabase.set(tab.database);
    ctx.deps.editorBuffer.setCode(tabId, tab.console.text);
    if (shown !== null && shown !== tab.console.text) {
      ctx.deps.events.editorCodeSync.emit({ tabId, code: tab.console.text });
    }
  });

  const text = computed(() => localText.value ?? record.value?.console?.text ?? '');
  const database = computed(() => localDatabase.value ?? record.value?.database ?? '0');
  const connectionId = computed(() => record.value?.connectionId);

  /** Save the text the user typed. */
  function setText(next: string): void {
    if (next === text.peek()) return;
    localText.set(next);
    lane.submit(tabId, { text: next, database: database.peek() });
  }

  // An assistant's command waiting for review runs nothing, and its index stays as the assistant
  // asked; the hint says to approve it, as a SQL draft under review does.
  const underReview = computed(() => readReviewedTabs().value.has(tabId));
  ctx.onDispose(runs.guard(tabId, () => blockRunUnderReview(ctx.deps, tabId)));

  /**
   * Whether the text differs from what the assistant sent, for the banner's "You edited this".
   * The card's preview is redacted, so the console compares the confirmation
   * digest of its text with the review's, as the claim does for `modifiedByUser`.
   */
  const editedFromReview = signal(false);
  ctx.effect(() => {
    const asked = readReviewedRequests().value.get(tabId);
    const id = connectionId.value;
    const current = text.value;
    const at = database.value;
    if (asked === undefined || id === undefined) {
      editedFromReview.set(false);
      return;
    }
    let live = true;
    void writeConfirmationDigest({
      connectionId: id,
      configRevision: asked.configRevision,
      database: at,
      code: current
    })
      .then((digest) => {
        if (live) editedFromReview.set(digest !== asked.reviewDigest);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  });

  /** Change the database: the lane saves it at once. Not while a review waits. */
  function setDatabase(next: string): void {
    if (next === database.peek() || underReview.peek()) return;
    localDatabase.set(next);
    lane.submit(tabId, { text: text.peek(), database: next });
  }

  // A failed save says why; the text stays, and the next change or a flush sends it again.
  ctx.effect(() => {
    const message = lane.failure(tabId).value;
    if (message !== null) ctx.deps.toast.error('Could not save the console', { detail: message });
  });

  // The analysis and the completion load on demand: they hold the command table.
  const analysis = import('./redisConsole.analysis');
  const completion = signal<typeof import('./redisConsole.completion') | null>(null);
  let disposed = false;
  void import('./redisConsole.completion').then((module) => {
    if (!disposed) completion.set(module);
  });
  // Each change clears the waiting analysis, so an analysis always reads the latest text.
  let analysisTimer: ReturnType<typeof setTimeout> | undefined;
  ctx.effect(() => {
    const current = text.value;
    if (analysisTimer !== undefined) clearTimeout(analysisTimer);
    analysisTimer = setTimeout(() => {
      analysisTimer = undefined;
      void analysis.then(({ analyzeConsole }) => {
        const { statements, markers } = analyzeConsole(current);
        ctx.deps.editorBuffer.setSqlStatements(tabId, statements);
        ctx.deps.editorBuffer.setSqlMarkers(tabId, markers);
      });
    }, CONSOLE_ANALYSIS_MS);
  });
  ctx.onDispose(() => {
    disposed = true;
    if (analysisTimer !== undefined) clearTimeout(analysisTimer);
  });

  const phase = computed<ConsolePhase>(() => {
    if (runs.stopping.value.has(tabId)) return 'stopping';
    if (runs.running.value.has(tabId) || record.value?.execution) return 'running';
    return runs.reviewing.value.has(tabId) ? 'reviewing' : 'idle';
  });
  const unavailable = computed(() => record.value?.unavailable !== undefined);
  /** Run is on for a readable console with a command to run, while nothing runs. */
  const canRun = computed(
    () => !unavailable.value && phase.value === 'idle' && text.value.trim().length > 0
  );

  /** Run the command at the caret, or a margin button's range. */
  function run(range?: {
    startUtf16: number;
    endUtf16: number;
    text?: string;
  }): Promise<RunOutcome> {
    return runs.execute(tabId, range ? { range } : {});
  }

  /**
   * A margin button's Run: nothing while a command runs, and the range carries
   * its text, so a text changed during the save is not run in its place.
   */
  function runRange(startUtf16: number, endUtf16: number): void {
    if (phase.peek() !== 'idle') return;
    void run({ startUtf16, endUtf16, text: text.peek().slice(startUtf16, endUtf16) });
  }

  function stop(): void {
    runs.stop(tabId);
  }

  const saveStatus = lane.status(tabId);
  const result = createConsoleResultViews(ctx, { tabId, record, saveStatus });
  const { outcome, previous } = result;
  const ran = createRanCommand(ctx.deps, {
    tabId,
    connectionId,
    text,
    outcome,
    previous,
    placed: runs.placed,
    run
  });
  const toolbar = createConsoleToolbar(ctx, {
    tabId,
    connectionId,
    text,
    database,
    phase,
    unavailable,
    underReview,
    flush: (id) => lane.flush(id),
    favoriteId: computed(() => record.value?.favoriteId),
    // A new favorite takes the console's title, or its first command for a default title.
    title: computed(() => favoriteNameOf(record.value?.title ?? '', text.value))
  });

  return {
    tabId,
    text,
    database,
    setText,
    setDatabase,
    saveStatus,
    conflict: lane.conflict(tabId),
    /** End a conflict: `theirs` loads the stored console, `mine` saves over it. */
    resolveConflict(choice: 'mine' | 'theirs'): void {
      const stored = lane.resolveConflict(tabId, choice);
      if (stored === null) return;
      localText.set(stored.text);
      localDatabase.set(stored.database);
      ctx.deps.editorBuffer.setCode(tabId, stored.text);
      ctx.deps.events.editorCodeSync.emit({ tabId, code: stored.text });
    },
    phase,
    canRun,
    run,
    runRange,
    stop,
    ...result,
    ...ran,
    toolbar,
    connectionId,
    editedFromReview,
    /** The completion list for the line before the caret (the editor's provider reads it). */
    suggestions: (linePrefix: string): ConsoleSuggestion[] =>
      completion.peek()?.consoleSuggestions(linePrefix) ?? []
  };
});

export type RedisConsoleApi = CtrlApi<typeof redisConsoleController>;
