/** The new rows of a grid draft as the pending changes strip lists them. */
import { type GridDraft, valueText } from '../providerMutationDraft';
import type { DraftBase } from './providerQuery.rebase';

export function newRowLines(
  draft: GridDraft,
  base: DraftBase | null
): { draftId: string; text: string }[] {
  const fields = new Map((base?.edit.insert.fields ?? []).map((f) => [f.fieldId, f]));
  return [...draft.inserts].map(([draftId, cells]) => ({
    draftId,
    text:
      [...cells]
        .map(([id, value]) => {
          const f = fields.get(id);
          return `${f?.name ?? id} = ${valueText(value, f?.type ?? '', base?.providerId)}`;
        })
        .join(', ') || 'all defaults'
  }));
}
