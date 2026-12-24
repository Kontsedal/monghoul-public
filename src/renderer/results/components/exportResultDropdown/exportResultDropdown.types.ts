import type { SerializedMongoValue } from '@shared/types';

/** The menu's file formats. TSV is CSV with a tab between the fields. */
export type ExportFormat = 'json' | 'csv' | 'tsv' | 'excel';

export type ExportScope = 'loaded' | 'all';

/**
 * Where the menu sits: `top` when it opens below the trigger, `bottom` when it opens above, and
 * the most height the window has for it on that side.
 */
export type ExportMenuPlacement = ({ top: number } | { bottom: number }) & {
  right: number;
  maxHeight: number;
};

/**
 * What the export commands actually read off the view's option list: the format to write and the
 * label to name in the success toast. Nothing else.
 *
 * Deliberately narrower than the view's own `ExportOption`, which also carries `description`,
 * `extension`, `filterName` and an `icon: React.ComponentType`. A React type in a controller is the
 * visible half of the problem; the practical half is that every non-view caller would have to
 * fabricate an icon to call a command. The full option shape lives in
 * `exportResultDropdown.view.tsx`, where the list it describes is declared, and it structurally
 * satisfies this.
 */
export interface ExportTarget {
  format: ExportFormat;
  label: string;
}

/**
 * Public props of the `ExportResultDropdown` feature. The bridge pushes every one of these into
 * the controller as a signal input.
 */
export interface ExportResultDropdownProps {
  data: SerializedMongoValue;
  documentCount: number;
  disabled?: boolean;
  tabTitle?: string;
  /** Identity of the source tab — required to enable "all matching" streaming export. */
  tabId?: string;
  /** Tab's saved code. Used to detect mutations and confirm with the user. */
  tabCode?: string;
  /** True when more documents match than were loaded (resultLimit hit). */
  hasMore?: boolean;
  /** True when the result is iterable (cursor/array). False for write results, scalars, etc. */
  resultIsIterable?: boolean;
  /**
   * The operation that wrote the result shown, `null` for a result with none. The export of loaded
   * rows names it, and the sidecar refuses the export when a later run replaced the result.
   */
  resultOperationId?: string | null;
  /**
   * A SQL result: the export goes to the sidecar, which reads the result
   * itself by `tabId` and `resultOperationId`; `data` is not sent. `hasCut` asks for a
   * confirmation first, because the file then holds the start of a cut value.
   */
  sqlSource?: SqlExportSource;
}

/**
 * The view contract. Merged in the bridge from two owners: the DOM/dropdown concerns (`isOpen`,
 * `menuPos`, `onOpen`, `onClose`, `registerTriggerRef`, `registerMenuRef`) are bridge-owned; the
 * export state, gates and commands come from the controller.
 */
export type ExportResultDropdownController = {
  // Dropdown state (bridge-owned — DOM concerns, not controller state)
  isOpen: boolean;
  /** Below the trigger (`top`), or above it (`bottom`) when the window has no room below. */
  menuPos: ExportMenuPlacement;
  onOpen: (triggerRect: DOMRect) => void;
  onClose: () => void;

  // Export state
  isExporting: boolean;
  exportingFormat: ExportFormat | null;
  exportingScope: ExportScope | null;
  /** Which documents a format row will write. The menu's one decision. */
  scope: ExportScope;
  onScopeChange: (scope: ExportScope) => void;
  /** A format row's click — the controller dispatches on `scope`. */
  onExport: (target: ExportTarget) => void;

  // Derived
  isDisabled: boolean;
  documentCount: number;
  hasMore: boolean;
  /** When false, the "All matching" scope is greyed out with a tooltip. */
  canExportAll: boolean;
  /** Tooltip explaining why "All matching" is or isn't available. */
  allTooltip: string;
  /** One line under the scope toggle: what the chosen scope will write. */
  scopeHint: string;
  /** The result is a SQL draft's: the format rows describe its files. */
  isSql: boolean;
  /** The words of the Loaded scope: `This window` for a SQL result with a window bar. */
  loadedLabel: string;
  /** The result is a Redis console's reply: the rows describe its files. */
  isRedis: boolean;
  /** The formats the result offers; every format when null. */
  formats: readonly ExportFormat[] | null;

  // Refs for click-outside detection (bridge-owned)
  registerTriggerRef: (el: HTMLButtonElement | null) => void;
  registerMenuRef: (el: HTMLDivElement | null) => void;
};

/**
 * A SQL result's export: whether a value is cut, and how many cells are bytes
 * that are not UTF-8 text, which CSV and Excel write as `\x` and their hex.
 */
export interface SqlExportSource {
  hasCut: boolean;
  bytes?: number;
  /**
   * The result can run again for every row: a current read with its
   * statement's place, not a script's kept grid. `capped`: the result holds part of the rows,
   * so All rows asks first. Absent: All rows is off.
   */
  exportAll?: { capped: boolean };
  /** A Redis console's reply: its own route and words. */
  engine?: 'redis';
  /** The formats the result offers, in the menu's order; every format when absent. */
  formats?: readonly ExportFormat[];
  /** What the count counts; `row` and `rows` when absent. */
  unit?: { one: string; many: string };
  /** The reply holds part of what the server sent: an item, size or depth cut. */
  partial?: boolean;
  /**
   * A SQL result with a window bar, its first window too: the Loaded scope
   * and its hint say `This window`.
   */
  window?: true;
  /** How many the reply holds when `partial`: the header counts the server's total. */
  kept?: number;
}
