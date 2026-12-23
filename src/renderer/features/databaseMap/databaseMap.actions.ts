/**
 * The Database Map tab's actions: Scan, Resume, Stop, Delete Map
 * and the five exports, as registered actions. The scan button, the Delete Map button and the
 * Export menu dispatch them through the tab controller's `runAction`, so each checks its rule at
 * the click. Delete Map opens the registered `delete-map` modal.
 *
 * The in-tab actions carry no feature ID, because the debloater's `ctx.sidebar.databaseMap`
 * hides the sidebar's rows only (`databaseMap.open`, `mongodb.databaseMap.showCollection`).
 */
import type { ActionMenu, ActionMenuSection } from '@renderer/workspace/providers/actionMenu';
import {
  type ActionAvailability,
  type ActionDescriptor,
  createActionRegistry
} from '@renderer/workspace/providers/providerActions';

/** The map's state the rules read, captured at the click. */
export interface MapActionTarget {
  scanning: boolean;
  /** A stopped scan with collections left to read. */
  resumable: boolean;
  /**
   * The tab holds the last scan's options, or the map read failed and nothing is known, so
   * the defaults are right. Until then Scan and Resume would send the defaults.
   */
  optionsReady: boolean;
}

type Descriptor = ActionDescriptor<'map', MapActionTarget>;

const OK: ActionAvailability = { ok: true };
/** Why Scan and Resume are off while the tab reads the last scan's options. */
export const SCAN_NOT_READY_REASON = "Reading the last scan's settings";
const NOT_READY: ActionAvailability = { ok: false, reason: SCAN_NOT_READY_REASON };

const DATABASE_MAP_ACTIONS: readonly Descriptor[] = [
  {
    id: 'mongodb.databaseMap.scan',
    label: 'Scan',
    icon: 'scan',
    targets: ['map'],
    availability: (t) =>
      t.scanning ? { ok: false, reason: 'A scan is running' } : t.optionsReady ? OK : NOT_READY
  },
  {
    id: 'mongodb.databaseMap.resume',
    label: 'Resume scan',
    icon: 'resume',
    targets: ['map'],
    availability: (t) =>
      !t.scanning && t.resumable
        ? t.optionsReady
          ? OK
          : NOT_READY
        : { ok: false, reason: 'No stopped scan to resume' }
  },
  {
    id: 'mongodb.databaseMap.stop',
    label: 'Stop',
    icon: 'stop',
    targets: ['map'],
    availability: (t) => (t.scanning ? OK : { ok: false, reason: 'No scan is running' })
  },
  {
    id: 'mongodb.databaseMap.delete',
    label: 'Delete map…',
    icon: 'delete',
    targets: ['map'],
    danger: true,
    // The server refuses a delete while a scan runs; the button says so first.
    availability: (t) => (t.scanning ? { ok: false, reason: 'A scan is running' } : OK)
  },
  { id: 'mongodb.databaseMap.exportImage', label: 'Image…', icon: 'image', targets: ['map'] },
  {
    id: 'mongodb.databaseMap.exportMermaid',
    label: 'Mermaid diagram…',
    icon: 'export',
    targets: ['map']
  },
  {
    id: 'mongodb.databaseMap.copyMermaid',
    label: 'Copy as Mermaid',
    icon: 'copy',
    targets: ['map']
  },
  {
    id: 'mongodb.databaseMap.exportMarkdown',
    label: 'Markdown data dictionary…',
    icon: 'markdown',
    targets: ['map']
  },
  {
    id: 'mongodb.databaseMap.exportReferences',
    label: 'References as JSON…',
    icon: 'json',
    targets: ['map']
  }
];

export const DATABASE_MAP_ACTION_REGISTRY = createActionRegistry(DATABASE_MAP_ACTIONS);

/** The Export menu: Image… opens the dialog, the three text exports write a file. */
export function exportMenuSections(
  menu: ActionMenu<'map', MapActionTarget>,
  target: MapActionTarget
): ActionMenuSection[] {
  return [
    {
      id: 'image',
      items: [menu.row('mongodb.databaseMap.exportImage', target, { rowId: 'image' })]
    },
    {
      id: 'text',
      items: [
        menu.row('mongodb.databaseMap.exportMermaid', target, { rowId: 'mermaid' }),
        menu.row('mongodb.databaseMap.copyMermaid', target, { rowId: 'copy-mermaid' }),
        menu.row('mongodb.databaseMap.exportMarkdown', target, { rowId: 'markdown' }),
        menu.row('mongodb.databaseMap.exportReferences', target, { rowId: 'json' })
      ]
    }
  ];
}
