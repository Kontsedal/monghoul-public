/** The request a draft edits, saved through the window's request lane. */
import { type Ctx, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';

export function createDraftRequest(
  ctx: Ctx,
  { tabId, record }: { tabId: string; record: ReadSignal<ProviderQueryTab | undefined> }
) {
  const lanes = ctx.deps.commands.saveLanes();

  /** The request the user edits; the record's until the user changes it. */
  const local = signal<SqlRequest | null>(null);

  // A record replaces the local request only when the lane accepts it.
  ctx.effect(() => {
    const tab = record.value;
    if (!tab || tab.unavailable) return;
    if (!lanes.acceptsRequestRecord(tabId, tab.requestRevision)) return;
    lanes.observeRequest(tabId, tab.requestRevision, tab.request);
    const current = local.peek();
    local.set(tab.request);
    ctx.deps.editorBuffer.setCode(tabId, tab.request.text);
    if (current !== null && current.text !== tab.request.text) {
      ctx.deps.events.editorCodeSync.emit({ tabId, code: tab.request.text });
    }
  });

  /** Save a changed request through the lane. */
  function change(next: SqlRequest): void {
    local.set(next);
    lanes.submitRequest(tabId, next);
  }

  // A failed save says why; the request stays and the next change or a flush sends it again.
  ctx.effect(() => {
    const message = lanes.requestFailure(tabId).value;
    if (message !== null) ctx.deps.toast.error('Could not save the query', { detail: message });
  });

  return { local, change };
}
