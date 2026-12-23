/**
 * The command the shown result came from, for what reads or repeats it: Retry and Run again, the
 * line a refusal names, and Check keys. This window knows the command's place only when it ran it.
 */
import { computed, type ReadSignal } from '@kontsedal/olas-core';
import type { AppDeps } from '@renderer/platform/deps';
import { openRedisCheck } from '@renderer/workspace/providers/redis/openRedisCheck';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import { redisWrittenKeys } from '@shared/providers/redis/redisCheckDraft';
import type { RedisOutcome } from './redisConsole.result';

export function createRanCommand(
  deps: AppDeps,
  inputs: {
    tabId: string;
    connectionId: ReadSignal<string | undefined>;
    text: ReadSignal<string>;
    outcome: ReadSignal<RedisOutcome>;
    /** The result is of an earlier text. */
    previous: ReadSignal<boolean>;
    placed: RunSubmissions['placed'];
    /** Runs a range of the text, or the command at the caret. */
    run(range?: { startUtf16: number; endUtf16: number; text?: string }): unknown;
  }
) {
  const { tabId, connectionId, text, outcome, previous, placed, run } = inputs;

  /**
   * Run the shown result's command again: the place this window ran it, while the result is
   * current and the text still holds the command; else the command at the caret.
   */
  function retry(): void {
    const o = outcome.peek();
    const place = placed.peek().get(tabId);
    if ('result' in o && place?.operationId === o.result.operationId && !previous.peek()) {
      void run({
        startUtf16: place.sourceStartUtf16,
        endUtf16: place.sourceEndUtf16,
        text: place.executedText
      });
      return;
    }
    void run();
  }

  /**
   * Whether Run again sends the stopped command itself: this window ran it and the result is
   * current. Else `retry` would run the command at the caret, which may be another one, such as
   * after a restart, so the view shows no Run again.
   */
  const canRunAgain = computed(() => {
    const o = outcome.value;
    const place = placed.value.get(tabId);
    return 'result' in o && place?.operationId === o.result.operationId && !previous.value;
  });

  /**
   * The line a refusal names ("Line 2: ..."), counted in the command that ran: known while this
   * window ran it and the result is current; null else, and the panel offers no button.
   */
  const refusedLine = computed<{ startUtf16: number; endUtf16: number } | null>(() => {
    const o = outcome.value;
    if (o.kind !== 'refused' || previous.value) return null;
    const line = /^Line ([0-9]+): /.exec(o.error.message)?.[1];
    const place = placed.value.get(tabId);
    if (line === undefined || place?.operationId !== o.result.operationId) return null;
    const lines = place.executedText.split('\n');
    const index = Number(line) - 1;
    const shown = lines[index];
    if (shown === undefined) return null;
    const start =
      place.sourceStartUtf16 +
      lines.slice(0, index).reduce((sum, each) => sum + each.length + 1, 0);
    return { startUtf16: start, endUtf16: start + shown.length };
  });

  /**
   * The text of the shown write, for Check keys: the command this window ran,
   * also after an edit of the console, else the console's text while the result
   * is current. A Previous result of another window's run has none: its text may be gone.
   */
  const checkText = computed<string | null>(() => {
    const o = outcome.value;
    if (!('result' in o)) return null;
    const place = placed.value.get(tabId);
    if (place?.operationId === o.result.operationId) return place.executedText;
    return previous.value ? null : text.value;
  });

  /** Open the read draft of the keys the write names, in a new console; it runs nothing. */
  function checkKeys(): void {
    const o = outcome.peek();
    const at = checkText.peek();
    const id = connectionId.peek();
    if (at === null || id === undefined || !('result' in o)) return;
    void openRedisCheck(deps, {
      connectionId: id,
      database: Number(o.result.database),
      keys: redisWrittenKeys(at)
    });
  }

  /** Select the refused line in the editor. */
  function showInEditor(): void {
    const at = refusedLine.peek();
    if (at) deps.editorBuffer.revealSqlRange(tabId, at.startUtf16, at.endUtf16);
  }

  return { retry, canRunAgain, refusedLine, showInEditor, checkText, checkKeys };
}
