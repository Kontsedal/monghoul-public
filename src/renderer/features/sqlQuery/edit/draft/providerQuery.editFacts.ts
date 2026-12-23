/** What may be edited in the shown read: the sidecar's edit facts of that run. */
import { type Ctx, computed, createQuery, type ReadSignal } from '@kontsedal/olas-core';
import { providerEditStateQuery } from '@renderer/data/queries/providerMutations';
import type { PgResultEdit } from '@shared/providers/postgresql/postgresqlEdit';
import { type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';

export function createEditFacts(
  ctx: Ctx,
  inputs: {
    tabId: string;
    /** The result the grid shows: a successful read, or null. */
    result: ReadSignal<SqlResult | null>;
    /** The profile's configuration revision now. */
    revision: ReadSignal<number | undefined>;
  }
) {
  const { tabId } = inputs;
  /** The editable read; RETURNING rows and engines without grid editing never are. */
  const readOperation = computed<string | null>(() => {
    const result = inputs.result.value;
    if (result?.statementClass !== 'read' || !tabularOf(result)) return null;
    return result.operationId;
  });
  // The revision is in the key: a profile edit reads the facts again, which then say `expired`.
  const editState = createQuery(ctx, providerEditStateQuery, {
    key: (): [string, string, number] => [
      tabId,
      readOperation.value ?? '',
      inputs.revision.value ?? 0
    ],
    enabled: () => readOperation.value !== null
  });
  /** The edit facts of the shown read, or null while there is none or it loads. */
  const facts = computed<PgResultEdit | null>(() =>
    readOperation.value === null ? null : (editState.data.value ?? null)
  );

  return { readOperation, facts };
}
