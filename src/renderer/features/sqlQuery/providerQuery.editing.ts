/**
 * The grid edits of a SQL draft, wired as one block of the draft's controller: the draft
 * (`providerQuery.mutation.ts`), the review and the apply (`providerQuery.review.ts`), the direct
 * writes of a connection whose Stage edits setting is off (`providerQuery.direct.ts`), and the cell
 * editor with the Add row form (`providerQuery.edit.ts`).
 *
 * The setting comes from the profile's safe view (`sqlProfileViewQuery`), which a saved profile
 * invalidates. A view that is not read yet stages, so a tab never writes before it knows.
 */
import { type Ctx, computed, createQuery, type ReadSignal } from '@kontsedal/olas-core';
import { sqlProfileViewQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions.types';
import { stagesEdits } from '@renderer/workspace/providers/stageEdits';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { createProviderDirect } from './edit/providerQuery.direct';
import { createProviderEdit } from './edit/providerQuery.edit';
import { createProviderMutation } from './edit/providerQuery.mutation';
import { createProviderReview } from './edit/providerQuery.review';
import { windowRequest } from './grid/providerQuery.window';

export interface EditingInputs {
  tabId: string;
  connectionId: ReadSignal<string | undefined>;
  /** The draft's engine: ClickHouse's edits always stage, and its view is not read for it. */
  providerId: ReadSignal<string | undefined>;
  database: ReadSignal<string | undefined>;
  schema: ReadSignal<string | null | undefined>;
  revision: ReadSignal<number | undefined>;
  /** The read the grid edits: none for a script's summary. */
  result: ReadSignal<SqlResult | null>;
  /** The shown read, whose window the read after a commit asks for again. */
  readResult: ReadSignal<SqlResult | null>;
  previous: ReadSignal<boolean>;
  runs: RunSubmissions;
  /** The read after a commit runs under the shown grid. */
  quietRead: { set(value: boolean): void };
  grid: {
    displayColumns: ReadSignal<readonly { id: string }[]>;
    pageIndexes: ReadSignal<readonly number[]>;
  };
  outcomeShown: () => boolean;
}

export function createProviderEditing(ctx: Ctx, inputs: EditingInputs) {
  const { tabId, runs } = inputs;
  // The grid draft of the shown read: staged edits by row token or draft ID.
  const mutation = createProviderMutation(ctx, {
    tabId,
    connectionId: inputs.connectionId,
    database: inputs.database,
    revision: inputs.revision,
    result: inputs.result,
    previous: inputs.previous
  });

  // Review and apply of the draft.
  const review = createProviderReview(ctx, {
    tabId,
    mutation,
    result: inputs.result,
    database: inputs.database,
    schema: inputs.schema,
    outcomeShown: inputs.outcomeShown,
    // The draft's own read runs again after a commit, when this window sent it.
    refreshAfterCommit: (readOperationId, resultLimit) => {
      const place = runs.placed.peek().get(tabId);
      if (
        place === undefined ||
        place.operationId !== readOperationId ||
        place.prefixUtf16 !== 0 ||
        inputs.previous.peek()
      ) {
        return false;
      }
      inputs.quietRead.set(true);
      return runs
        .execute(tabId, {
          // The shown cap and window, as Refresh results.
          ...(resultLimit === undefined ? {} : { resultLimit }),
          ...windowRequest(inputs.readResult.peek()),
          statement: {
            startUtf16: place.sourceStartUtf16,
            endUtf16: place.sourceEndUtf16,
            requestRevision: place.requestRevision
          }
        })
        .then((answer) => {
          if (answer !== 'ran') inputs.quietRead.set(false);
          return answer === 'ran';
        });
    }
  });

  // The Stage edits setting: the profile's view, read for an engine that may turn it off.
  const view = createQuery(ctx, sqlProfileViewQuery, {
    key: (): [string] => [inputs.connectionId.value ?? ''],
    enabled: () =>
      inputs.connectionId.value !== undefined && inputs.providerId.value !== 'clickhouse'
  });
  const stages = computed(() =>
    inputs.providerId.value === 'clickhouse' ? true : stagesEdits(view.data.value)
  );
  const direct = createProviderDirect(ctx, { mutation, review, stages });

  // The cell editor and the Add row form over the draft.
  const edit = createProviderEdit(ctx, {
    mutation,
    result: inputs.result,
    displayColumns: inputs.grid.displayColumns,
    pageIndexes: inputs.grid.pageIndexes,
    direct
  });
  return { mutation, review, edit, direct, stages };
}
