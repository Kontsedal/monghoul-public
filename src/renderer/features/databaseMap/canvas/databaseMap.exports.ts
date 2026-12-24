/**
 * The Database Map's Export menu and Delete Map: the three text exports, the Mermaid copy, the
 * image dialog and the delete dialog. The text is built from the map's default relationships
 * (`mapExports.ts`); the image takes what the screen shows.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import type { DatabaseMap } from '@shared/databaseMap/databaseMap';
import { visibleRelationships } from '../mapModel';
import type { MapCanvas } from './databaseMap.canvas';
import { exportName, markdownDataDictionary, mermaidErDiagram, referencesJson } from './mapExports';

/** The file kinds of the Export menu's three text exports. */
const TEXT_EXPORTS = {
  mermaid: { type: 'mermaid', what: 'map', label: 'Mermaid diagram' },
  markdown: { type: 'markdown', what: 'data-dictionary', label: 'data dictionary' },
  json: { type: 'json', what: 'references', label: 'references' }
} as const;

type MapTextExport = keyof typeof TEXT_EXPORTS;

export function createMapExports(
  ctx: Ctx,
  args: {
    map: ReadSignal<DatabaseMap | undefined>;
    canvas: MapCanvas;
    connectionId: ReadSignal<string>;
    dbName: ReadSignal<string>;
    connectionName: ReadSignal<string>;
    hiddenFindingCount: ReadSignal<number>;
  }
) {
  const { map, canvas, connectionId, dbName, connectionName, hiddenFindingCount } = args;

  function exportText(kind: MapTextExport): string | null {
    const m = map.peek();
    if (!m) return null;
    const drawn = visibleRelationships(m.relationships, 'default');
    if (kind === 'mermaid') return mermaidErDiagram(m, drawn);
    if (kind === 'markdown') {
      return markdownDataDictionary(m, drawn, {
        connectionName: connectionName.peek(),
        now: new Date(ctx.deps.now())
      });
    }
    return referencesJson(m, drawn);
  }

  async function saveTextExport(kind: MapTextExport) {
    const content = exportText(kind);
    if (content === null) return;
    const { type, what, label } = TEXT_EXPORTS[kind];
    try {
      // The write takes the dialog's grant, not its path.
      const picked = await ctx.deps.dialog.saveFileGrant(
        type,
        exportName(dbName.peek(), what, new Date(ctx.deps.now()))
      );
      if (!picked) return;
      await ctx.deps.trpc.system.writeFile.mutate({ grant: picked.grant, content });
      ctx.deps.toast.success(`Saved the ${label}`);
    } catch (error) {
      ctx.deps.toast.error(`The ${label} was not saved`, {
        detail: errorMessage(error, 'Unknown error')
      });
    }
  }

  function copyMermaid(): void {
    const content = exportText('mermaid');
    if (content === null) return;
    void ctx.deps.clipboard
      .writeText(content)
      .then(() => ctx.deps.toast.success('Copied the Mermaid diagram'))
      .catch(() => ctx.deps.toast.error('Could not copy to the clipboard'));
  }

  function openExportImage(): void {
    const m = map.peek();
    if (!m) return;
    const focus = canvas.only.peek();
    const selected = canvas.selectedCollectionName.peek();
    ctx.deps.modals.openRegistry('export-map-image', {
      connectionName: connectionName.peek(),
      dbName: dbName.peek(),
      map: m,
      shown: visibleRelationships(m.relationships, 'default'),
      screen: {
        fieldsMode: canvas.fieldsMode.peek(),
        expanded: [...canvas.expanded.peek()],
        relationships: canvas.shown.peek(),
        ...(focus ? { only: [...focus] } : {}),
        ...(selected ? { selectedCollection: selected } : {})
      }
    });
  }

  function openDeleteMap(): void {
    const m = map.peek();
    if (!m) return;
    ctx.deps.modals.openRegistry('delete-map', {
      connectionId: connectionId.peek(),
      connectionName: connectionName.peek(),
      dbName: dbName.peek(),
      decisions: m.relationships.filter((r) => r.origin !== 'scan' || r.verdict !== null).length,
      hiddenFindings: hiddenFindingCount.peek()
    });
  }

  return { saveTextExport, copyMermaid, openExportImage, openDeleteMap };
}
