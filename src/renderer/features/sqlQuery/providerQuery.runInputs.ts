/**
 * What a run of the draft takes: the selection or the statement at the caret, the parameters'
 * values, and the guard that holds a run back while a value is missing or a review waits.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import { blockRunUnderReview, readReviewedTabs } from '@renderer/features/aiActivity/reviewedTabs';
import { sqlClientAdapterOf } from '@renderer/workspace/providers/sql/sqlClientAdapters';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { parametersMissingText } from '@shared/providers/sql/sqlParameterTexts';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import {
  createProviderParameters,
  VALUES_MISSING_TITLE
} from './parameters/providerQuery.parameters';
import { runTargetOf, selectionRange, writesIn } from './providerQuery.runTarget';

export function createRunInputs(
  ctx: Ctx,
  {
    tabId,
    record,
    request: local,
    change,
    place
  }: {
    tabId: string;
    record: ReadSignal<ProviderQueryTab | undefined>;
    /** The request the user edits. */
    request: ReadSignal<SqlRequest | null>;
    /** Saves a changed request. */
    change: (next: SqlRequest) => void;
    /** The connection the draft runs on, and its revision. */
    place: () => { connectionId: string | undefined; revision: number | undefined };
  }
) {
  const lanes = ctx.deps.commands.saveLanes();
  const runs = ctx.deps.commands.runs();

  // The Run button names what runs: the selection, or the statement at the caret.
  const editorBuffer = ctx.deps.editorBuffer;
  const offsets = signal(editorBuffer.sqlOffsets(tabId));
  const statements = signal(editorBuffer.sqlStatements(tabId));
  ctx.onDispose(editorBuffer.onSqlOffsets(tabId, (next) => offsets.set(next)));
  // An empty list is a parse error while the user types: the words keep the last list.
  ctx.onDispose(
    editorBuffer.onSqlStatements(tabId, (next) => {
      if (next === null || next.length > 0) statements.set(next);
    })
  );
  const runTarget = computed(() => runTargetOf(offsets.value, statements.value));
  const hasSelection = computed(() => runTarget.value.kind === 'selection');

  // The query parameters: the strip's fields, and the values a run still needs.
  const parameters = createProviderParameters(ctx, {
    request: local,
    offsets,
    runTarget,
    change,
    focusEditor: () => ctx.deps.editorBuffer.requestFocus(tabId),
    // The waiting save goes first, so the sidecar reads the target the window shows.
    describe: async (text) => {
      await lanes.flush(tabId);
      return ctx.deps.trpc.providerTabs.describeParameters.mutate({ tabId, text });
    },
    target: computed(place)
  });
  /** Whether a run waits for a value: it says which, and the strip focuses the first. */
  const valuesMissing = (range?: { startUtf16: number; endUtf16: number }): boolean => {
    // Such an engine refuses the write at once, so no value is asked for.
    if (sqlClientAdapterOf(record.peek()?.providerId)?.writesTakeNoValues) {
      const target = runTarget.peek();
      const scope =
        range ?? (target.kind === 'statement' ? target : selectionRange(offsets.peek()));
      if (writesIn(statements.peek(), scope)) return false;
    }
    const missing = parameters.missingFor(range);
    const first = missing[0];
    if (first === undefined) return false;
    ctx.deps.toast.warning(VALUES_MISSING_TITLE, {
      detail: parametersMissingText(missing.map((field) => field.label))
    });
    parameters.requestFocus(first.name);
    return true;
  };
  // Every editor run asks the guard; result reruns name their own offsets and do not. A query under
  // review runs nothing.
  const underReview = computed(() => readReviewedTabs().value.has(tabId));
  ctx.onDispose(
    runs.guard(tabId, (request) => {
      if (blockRunUnderReview(ctx.deps, tabId)) return true;
      if (request.repeat || request.statement) return false;
      // A script takes the selection, else the whole text.
      if (request.script) {
        const whole = { startUtf16: 0, endUtf16: local.peek()?.text.length ?? 0 };
        return valuesMissing(selectionRange(offsets.peek()) ?? whole);
      }
      return valuesMissing(
        request.range
          ? { startUtf16: request.range.startUtf16, endUtf16: request.range.endUtf16 }
          : undefined
      );
    })
  );

  return { offsets, runTarget, hasSelection, parameters, underReview };
}
