/** The connection a draft runs on, and a move to another one until the record shows it. */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { ProfileSummary } from '@shared/providers/mongodb/mongoProfileInput';
import type { ProviderQueryTab } from '@shared/providers/providerTab';

export function createDraftConnection(
  ctx: Ctx,
  {
    tabId,
    record,
    summaries
  }: {
    tabId: string;
    record: ReadSignal<ProviderQueryTab | undefined>;
    summaries: ReadSignal<readonly ProfileSummary[] | undefined>;
  }
) {
  const lanes = ctx.deps.commands.saveLanes();

  /** A move this window sent and the record does not show yet. */
  const movedTo = signal<string | undefined>(lanes.requestMove(tabId));
  const connectionId = computed(() => movedTo.value ?? record.value?.connectionId);
  const profile = computed(() => {
    const id = connectionId.value;
    return (summaries.value ?? []).find((row) => row.id === id);
  });
  // The move is over once the record names it, or the lane has saved past it.
  const laneStatus = lanes.requestStatus(tabId);
  ctx.effect(() => {
    const moved = movedTo.value;
    const tab = record.value;
    void laneStatus.value;
    if (moved === undefined || !tab) return;
    const base = lanes.requestBase(tabId);
    if (
      tab.connectionId === moved ||
      (lanes.requestMove(tabId) === undefined && base !== undefined && tab.requestRevision >= base)
    ) {
      movedTo.set(undefined);
    }
  });
  /** The connections a draft can move to: profiles of its engine this build runs. */
  const connections = computed(() =>
    (summaries.value ?? [])
      .filter(
        (row) => row.providerId === record.value?.providerId && row.availability !== 'unsupported'
      )
      .map((row) => ({ value: row.id, label: row.name, color: row.color ?? undefined }))
  );

  /** The profile was deleted: the draft stays editable and offers a move, but does not run. */
  const connectionGone = computed(
    () =>
      summaries.value !== undefined &&
      record.value !== undefined &&
      !(summaries.value ?? []).some((row) => row.id === record.value?.connectionId)
  );
  /** A connection's revision; undefined when it is not in the list. */
  const revisionOf = (id: string) =>
    (summaries.peek() ?? []).find((row) => row.id === id)?.configRevision;

  return { movedTo, connectionId, profile, connections, connectionGone, revisionOf };
}
