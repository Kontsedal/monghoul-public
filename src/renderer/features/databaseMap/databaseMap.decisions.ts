/**
 * The user's decisions about the map's relationships: Confirm, Dismiss with its Undo, Clear,
 * Remove and Add. Each is a write; the sidecar's push reads the map again, so nothing here
 * changes the map itself.
 *
 * Dismiss, its Undo and Remove change the selection and the Undo before the save, so the map
 * answers the click at once. A failed save puts both back and offers no Undo for it.
 */
import { type Ctx, type ReadSignal, signal } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import type { DatabaseMap, DatabaseMapRelationship } from '@shared/databaseMap/databaseMap';
import { targetLabel } from '@shared/databaseMap/databaseMapText';
import type { MapCanvas } from './canvas/databaseMap.canvas';
import { isCatalogMap } from './databaseMap.sql';
import type { UndoDismiss } from './databaseMap.types';

export function createMapDecisions(
  ctx: Ctx,
  args: {
    map: ReadSignal<DatabaseMap | undefined>;
    moveSelection: MapCanvas['moveSelection'];
    target: () => { connectionId: string; dbName: string };
  }
) {
  const { map, moveSelection, target } = args;
  const undo = signal<UndoDismiss | null>(null);

  function relationshipById(id: string): DatabaseMapRelationship | undefined {
    return map.peek()?.relationships.find((r) => r.id === id);
  }

  /** False when the save failed, after the toast says so. */
  async function verdict(id: string, value: 'confirmed' | 'dismissed' | null): Promise<boolean> {
    try {
      await ctx.deps.trpc.databaseMap.setVerdict.mutate({
        ...target(),
        relationshipId: id,
        verdict: value
      });
      return true;
    } catch (error) {
      ctx.deps.toast.error('The verdict was not saved', {
        detail: errorMessage(error, 'Unknown error')
      });
      return false;
    }
  }

  return {
    undo,
    relationshipById,
    confirm: (id: string) => void verdict(id, 'confirmed'),
    clearVerdict: (id: string) => void verdict(id, null),
    dismiss(id: string) {
      const relationship = relationshipById(id);
      let restore = () => {};
      let offered: UndoDismiss | null = null;
      if (relationship) {
        offered = {
          id,
          label: `${relationship.source.collection}.${relationship.source.path} → ${targetLabel(relationship.target)}`,
          source: relationship.source.collection
        };
        undo.set(offered);
        restore = moveSelection({ kind: 'collection', name: relationship.source.collection });
      }
      void verdict(id, 'dismissed').then((saved) => {
        if (saved) return;
        if (offered && undo.peek() === offered) undo.set(null);
        restore();
      });
    },
    undoDismiss() {
      const last = undo.peek();
      if (!last) return;
      undo.set(null);
      const restore = moveSelection({ kind: 'relationship', id: last.id });
      void verdict(last.id, null).then((saved) => {
        if (saved) return;
        if (undo.peek() === null) undo.set(last);
        restore();
      });
    },
    removeRelationship(id: string) {
      const relationship = relationshipById(id);
      const restore = relationship
        ? moveSelection({ kind: 'collection', name: relationship.source.collection })
        : () => {};
      void ctx.deps.trpc.databaseMap.removeRelationship
        .mutate({ ...target(), relationshipId: id })
        .catch((error) => {
          restore();
          ctx.deps.toast.error('The relationship was not removed', {
            detail: errorMessage(error, 'Unknown error')
          });
        });
    },
    openAddRelationship(source?: { collection: string; path: string }) {
      const m = map.peek();
      if (!m) return;
      ctx.deps.modals.openRegistry('add-relationship', {
        ...target(),
        collections: m.collections.map((c) => ({
          name: c.name,
          fields: c.fields.map((f) => f.path)
        })),
        ...(source ? { source } : {}),
        // A PostgreSQL map: tables and columns.
        ...(isCatalogMap(m) ? { catalog: true } : {})
      });
    }
  };
}
