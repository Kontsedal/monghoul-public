/**
 * The command catalog — single source of truth for both the dispatcher and the
 * Hotkeys modal. Every user-facing keyboard shortcut lives here exactly once.
 *
 * `defaultKeys` are canonical chord strings (`mod` = platform-primary modifier).
 * A command with several entries fires on any of them (e.g. Execute = ⌘↵ or ⌘R).
 */
import { TAB_TYPES } from '@shared/tabTypes';
import { chordsEqual, parseChord } from './chord';
import type {
  Chord,
  Command,
  CommandCategory,
  CommandId,
  KbContext,
  KeybindingOverrides
} from './types';

export const COMMAND_CATEGORIES: CommandCategory[] = [
  'Navigation',
  'Tabs & Panels',
  'Editor',
  'View',
  'Result Viewer',
  'Command Palette'
];

/** Higher = more specific; wins when several commands match the same chord. */
export const CONTEXT_PRIORITY: Record<KbContext, number> = {
  global: 0,
  editor: 2,
  sidebar: 3,
  table: 3,
  themeEditor: 3,
  stageEditor: 4,
  // The palette is an overlay: while the focus is in it, its keys win.
  palette: 5
};

export const COMMANDS: Command[] = [
  {
    id: 'app.toggleCommandPalette',
    title: 'Global search',
    category: 'Navigation',
    description: 'Open the command palette / global search',
    defaultKeys: ['mod+KeyK'],
    allowInInput: true
  },
  {
    id: 'connection.new',
    title: 'New connection',
    category: 'Navigation',
    description: 'Open the add-connection dialog',
    defaultKeys: ['mod+KeyN']
  },
  {
    id: 'sidebar.toggle',
    title: 'Toggle sidebar',
    category: 'Navigation',
    description: 'Show or hide the sidebar',
    defaultKeys: ['mod+KeyB']
  },
  {
    id: 'sidebar.focusSearch',
    title: 'Search sidebar',
    category: 'Navigation',
    description: 'Focus the sidebar search field',
    defaultKeys: ['mod+KeyF'],
    when: 'sidebar',
    allowInInput: true
  },
  // Refresh All of every open connection. No chord: Shift+F5 does one connection from the
  // tree, and a user who wants a key for this binds one.
  {
    id: 'sidebar.refreshAll',
    title: 'Refresh all open connections',
    category: 'Navigation',
    description: 'List every open level of each open connection again, from the server',
    defaultKeys: []
  },
  {
    id: 'databaseMap.open',
    title: 'Open Database Map',
    category: 'Navigation',
    description:
      "Open the map of the active tab's database: its collections or tables and their references",
    defaultKeys: ['mod+shift+KeyM'],
    // A SQL draft's database has a map too.
    tabTypes: ['query', 'provider-query', 'database-map']
  },
  // The Operation Logs window with a closed filter. No chord: a user who
  // wants one binds it. Each opens the window and nothing else (`platform/logCommands.ts`).
  {
    id: 'logs.open',
    title: 'Open Operation Logs',
    category: 'Navigation',
    description: 'Open the Operation Logs window on All',
    defaultKeys: []
  },
  {
    id: 'logs.forConnection',
    title: 'Logs for current connection',
    category: 'Navigation',
    description: "Open the Operation Logs window on the active tab's connection",
    defaultKeys: []
  },
  {
    id: 'logs.attemptsForConnection',
    title: 'Connection attempts for current connection',
    category: 'Navigation',
    description: "Open the Connections view of the Operation Logs on the active tab's connection",
    defaultKeys: []
  },
  {
    id: 'logs.failedAttempts',
    title: 'Failed connection attempts',
    category: 'Navigation',
    description: 'Open the Failed connections view of the Operation Logs, for every connection',
    defaultKeys: []
  },
  {
    id: 'tab.close',
    title: 'Close tab',
    category: 'Tabs & Panels',
    description: 'Close the active tab',
    defaultKeys: ['mod+KeyW'],
    allowInInput: true,
    tabTypes: TAB_TYPES
  },
  {
    id: 'tab.restore',
    title: 'Restore closed tab',
    category: 'Tabs & Panels',
    description: 'Reopen the most recently closed tab',
    defaultKeys: ['mod+shift+KeyT'],
    allowInInput: true
  },
  {
    id: 'tab.clone',
    title: 'Clone tab',
    category: 'Tabs & Panels',
    description: 'Duplicate the active tab',
    defaultKeys: ['mod+KeyD'],
    tabTypes: ['query', 'markdown', 'provider-query']
  },
  {
    id: 'tab.next',
    title: 'Next tab',
    category: 'Tabs & Panels',
    description: 'Switch to the next tab in the panel',
    defaultKeys: ['ctrl+Tab']
  },
  {
    id: 'tab.previous',
    title: 'Previous tab',
    category: 'Tabs & Panels',
    description: 'Switch to the previous tab in the panel',
    defaultKeys: ['ctrl+shift+Tab']
  },
  {
    id: 'tab.goToNumber',
    title: 'Go to tab 1–9',
    category: 'Tabs & Panels',
    description: 'Jump to the tab at the pressed position',
    defaultKeys: [
      'mod+Digit1',
      'mod+Digit2',
      'mod+Digit3',
      'mod+Digit4',
      'mod+Digit5',
      'mod+Digit6',
      'mod+Digit7',
      'mod+Digit8',
      'mod+Digit9'
    ],
    editable: false
  },
  {
    id: 'panel.next',
    title: 'Next panel',
    category: 'Tabs & Panels',
    description: 'Focus the next split panel',
    defaultKeys: ['mod+alt+ArrowRight']
  },
  {
    id: 'panel.previous',
    title: 'Previous panel',
    category: 'Tabs & Panels',
    description: 'Focus the previous split panel',
    defaultKeys: ['mod+alt+ArrowLeft']
  },
  {
    id: 'query.execute',
    // The Run button's word, so `>run` finds it.
    title: 'Run query',
    category: 'Editor',
    description: 'Run the active query',
    defaultKeys: ['mod+Enter', 'mod+KeyR'],
    notWhen: ['stageEditor'],
    // A PostgreSQL draft runs through the same command.
    tabTypes: ['query', 'provider-query']
  },
  {
    // Not Mod+Period: that is Monaco's Quick Fix in the editor. The app's key takes Monaco's
    // Replace with Next Value (Mod+Shift+Period), which a query editor does not need.
    id: 'query.stop',
    title: 'Stop query',
    category: 'Editor',
    description: 'Stop the running query of the active tab',
    defaultKeys: ['mod+shift+Period'],
    tabTypes: ['query', 'provider-query']
  },
  {
    // PostgreSQL's Explain runs a read to measure it.
    id: 'query.explain',
    title: 'Explain query',
    category: 'Editor',
    description: 'Show the plan of the active query',
    defaultKeys: ['mod+shift+KeyE'],
    tabTypes: ['query', 'provider-query']
  },
  {
    // Run all of a SQL draft. Alt+X, because Mod+Shift+Enter is Monaco's Insert Line Above.
    id: 'query.runScript',
    title: 'Run all statements',
    category: 'Editor',
    description: 'Run every statement of the selection, else of the whole SQL draft, in order',
    defaultKeys: ['alt+KeyX'],
    tabTypes: ['provider-query']
  },
  {
    // The review of a draft's pending grid changes: a SQL draft's, and a
    // MongoDB result's staged edits. No chord.
    id: 'query.reviewChanges',
    title: 'Review pending changes',
    category: 'Editor',
    description: 'Review and apply the pending changes of the active result',
    defaultKeys: [],
    tabTypes: ['query', 'provider-query']
  },
  {
    id: 'query.refreshCollection',
    title: 'Refresh collection',
    category: 'Editor',
    description: "Refresh the active MongoDB collection's stats & indexes",
    defaultKeys: ['mod+shift+KeyR'],
    // From the palette it refreshes the current query tab's collection.
    tabTypes: ['query']
  },
  {
    id: 'editor.format',
    title: 'Format code',
    category: 'Editor',
    description: 'Format the active editor',
    defaultKeys: ['mod+KeyS'],
    // The theme editor saves on the same key (`themeEditorPanel.bridge.ts`). While the focus is
    // in it, or nowhere with it open, the key is the theme editor's and not the query tab's.
    notWhen: ['themeEditor'],
    // A SQL draft formats too.
    tabTypes: ['query', 'provider-query']
  },
  {
    id: 'favorite.save',
    title: 'Save / update favorite',
    category: 'Editor',
    description: 'Save the active query as a favorite',
    defaultKeys: ['mod+shift+KeyS'],
    // A SQL draft saves as a favorite too.
    tabTypes: ['query', 'markdown', 'provider-query']
  },
  {
    id: 'view.zoomIn',
    title: 'Zoom in',
    category: 'View',
    description: 'Increase the interface zoom',
    defaultKeys: ['mod+Equal', 'mod+shift+Equal', 'mod+NumpadAdd'],
    allowInInput: true
  },
  {
    id: 'view.zoomOut',
    title: 'Zoom out',
    category: 'View',
    description: 'Decrease the interface zoom',
    defaultKeys: ['mod+Minus', 'mod+NumpadSubtract'],
    allowInInput: true
  },
  {
    id: 'view.zoomReset',
    title: 'Reset zoom',
    category: 'View',
    description: 'Reset the interface zoom to 100%',
    defaultKeys: ['mod+Digit0', 'mod+Numpad0'],
    allowInInput: true
  },
  {
    id: 'mcp.focusApprovals',
    title: 'Focus approval requests',
    category: 'View',
    description: 'Open the AI panel on the first request waiting for you',
    defaultKeys: ['mod+shift+KeyA'],
    // Declines the chord when nothing is waiting (`features/aiActivity/index.tsx`), so it is not a
    // key swallowed by a surface with nothing in it.
    allowInInput: true
  },
  {
    // The keyboard's route to a toast's action, such as the Undo of "Theme applied". The
    // stack sits at the end of the document, far in Tab order from what the user just did.
    // Alt+Z, which no other command takes. It declines the chord when no toast has an action
    // (`components/toast/toastActionShortcut.tsx`), and it does not fire in a text field, where
    // Option+Z types a character on macOS.
    id: 'toast.runAction',
    title: "Run the toast's action",
    category: 'View',
    description:
      'Run the action of the newest toast that has one, such as Undo after a theme is applied',
    defaultKeys: ['alt+KeyZ']
  },
  {
    id: 'app.closeDialog',
    title: 'Close dialog',
    category: 'View',
    description: 'Close open dialogs / cancel the current action',
    defaultKeys: ['Escape'],
    allowInInput: true,
    editable: false,
    // Escape is shared with local handlers (exit fullscreen, clear selection), so it keeps
    // bubbling after the fallback closes the modals. The handler stops it itself when an open
    // surface claimed it (`escapeClaims.ts`).
    stopsPropagation: false
  },
  {
    id: 'result.search',
    title: 'Search results',
    category: 'Result Viewer',
    description: 'Filter rows in the table or tree view',
    defaultKeys: ['mod+KeyF'],
    when: 'table',
    tabTypes: ['query']
  },
  {
    id: 'result.copy',
    title: 'Copy cell / rows',
    category: 'Result Viewer',
    description: 'Copy the focused cell or selected rows',
    defaultKeys: ['mod+KeyC'],
    when: 'table',
    tabTypes: ['query']
  },
  {
    id: 'result.selectAll',
    title: 'Select all rows',
    category: 'Result Viewer',
    description: 'Select every row in the table or tree view',
    defaultKeys: ['mod+KeyA'],
    when: 'table',
    tabTypes: ['query']
  },
  {
    id: 'result.editDocument',
    title: 'Edit focused document',
    category: 'Result Viewer',
    description: 'Open the focused MongoDB document in a new tab',
    defaultKeys: ['mod+KeyE'],
    when: 'table',
    tabTypes: ['query']
  },
  {
    id: 'result.togglePreview',
    title: 'Toggle preview drawer',
    category: 'Result Viewer',
    description: 'Show or hide the preview drawer of the focused document or row',
    defaultKeys: ['mod+KeyI'],
    when: 'table',
    tabTypes: ['query']
  },
  {
    // The export menu of the active tab's result, in both engines. No chord.
    id: 'result.export',
    title: 'Export results',
    category: 'Result Viewer',
    description: "Open the export menu of the active tab's result",
    defaultKeys: [],
    tabTypes: ['query', 'provider-query']
  },
  // The palette's own keys. Escape stays `app.closeDialog`.
  {
    id: 'palette.category.next',
    title: 'Next category',
    category: 'Command Palette',
    description: 'Show only the next category of results',
    defaultKeys: ['Tab'],
    when: 'palette',
    allowInInput: true
  },
  {
    id: 'palette.category.previous',
    title: 'Previous category',
    category: 'Command Palette',
    description: 'Show only the previous category of results',
    defaultKeys: ['shift+Tab'],
    when: 'palette',
    allowInInput: true
  },
  {
    id: 'palette.preview.toggle',
    title: 'Toggle preview',
    category: 'Command Palette',
    description: 'Show or hide the preview of the selected result',
    defaultKeys: ['mod+KeyY'],
    when: 'palette',
    allowInInput: true
  },
  {
    id: 'palette.row.copy',
    title: 'Copy result',
    category: 'Command Palette',
    description: "Copy the selected result's query, code or path",
    defaultKeys: ['mod+KeyC'],
    when: 'palette',
    allowInInput: true
  },
  {
    id: 'palette.row.secondary',
    title: 'Second action',
    category: 'Command Palette',
    description: "Run the selected result's second action, such as Reload collections",
    defaultKeys: ['mod+Enter'],
    when: 'palette',
    allowInInput: true
  },
  {
    // The note's button is out of Tab's reach, because Tab cycles the categories.
    id: 'palette.note.action',
    title: 'Note action',
    category: 'Command Palette',
    description: "Run the action of the palette's note, such as Open catalog or Retry",
    defaultKeys: ['mod+KeyO'],
    when: 'palette',
    allowInInput: true
  },
  {
    // The type select is out of Tab's reach, as the note's button is.
    id: 'palette.type.next',
    title: 'Next database type',
    category: 'Command Palette',
    description: 'Show only the next database type of results, then all types again',
    defaultKeys: ['alt+KeyT'],
    when: 'palette',
    allowInInput: true
  }
];

export const COMMAND_MAP: Record<CommandId, Command> = Object.fromEntries(
  COMMANDS.map((c) => [c.id, c])
) as Record<CommandId, Command>;

/** All commands grouped by category, in display order. */
export const COMMANDS_BY_CATEGORY: { category: CommandCategory; commands: Command[] }[] =
  COMMAND_CATEGORIES.map((category) => ({
    category,
    commands: COMMANDS.filter((c) => c.category === category)
  }));

/**
 * The WebView's own find shortcuts (Ctrl/⌘+F, F3, Ctrl/⌘+G and the shifted forms), which the
 * dispatcher swallows when no command claims them. Chromium's find bar searches only the mounted
 * DOM (a few rows of a virtualized table), competes with the result viewer's search, and cannot be
 * dismissed by the app; `result.search` is the real search, and elsewhere the key is better inert.
 * Monaco is exempt (`editor` context): it handles find itself.
 */
const NATIVE_FIND_CHORDS = ['mod+KeyF', 'F3', 'shift+F3', 'mod+KeyG', 'mod+shift+KeyG'];

/** True when `chord` is one of {@link NATIVE_FIND_CHORDS}. */
export function isNativeFindChord(chord: Chord): boolean {
  return NATIVE_FIND_CHORDS.some((keys) => chordsEqual(parseChord(keys), chord));
}

/** Normalize a command's `when` into an array (defaulting to `['global']`). */
export function whenList(command: Command): KbContext[] {
  if (!command.when) return ['global'];
  return Array.isArray(command.when) ? command.when : [command.when];
}

/**
 * `global` overlaps every context; otherwise overlap means a shared scope. The palette's keys
 * overlap only each other: they act only while the focus is in the palette, so its Mod+Enter
 * never takes Run's.
 */
export function whenOverlap(a: KbContext[], b: KbContext[]): boolean {
  if (a.includes('palette') !== b.includes('palette')) return false;
  if (a.includes('global') || b.includes('global')) return true;
  return a.some((x) => b.includes(x));
}

/** Effective chord strings for a command: override (or `[]` if unbound) else defaults. */
export function resolveKeys(overrides: KeybindingOverrides, id: CommandId): string[] {
  const o = overrides[id];
  if (o === null) return [];
  if (o === undefined) return COMMAND_MAP[id]?.defaultKeys ?? [];
  return o;
}

/** True when the user has set an explicit override (custom keys or unbound) for `id`. */
export function isCustomized(overrides: KeybindingOverrides, id: CommandId): boolean {
  return Object.hasOwn(overrides, id);
}

/**
 * The command-level change from `prev` to `next`: the commands whose override
 * `next` sets or changes, and the commands whose override it drops. The sidecar applies it to
 * the stored map, so a command this window did not edit keeps what another window stored.
 */
export function overridesChange(
  prev: KeybindingOverrides,
  next: KeybindingOverrides
): { set: Record<string, string[] | null>; remove: string[] } {
  const set: Record<string, string[] | null> = {};
  const remove: string[] = [];
  for (const [id, keys] of Object.entries(next)) {
    if (keys === undefined) continue;
    const before = prev[id as CommandId];
    const same =
      Object.hasOwn(prev, id) &&
      (before === null || keys === null
        ? before === keys
        : before !== undefined &&
          before.length === keys.length &&
          before.every((k, i) => k === keys[i]));
    if (!same) set[id] = keys;
  }
  for (const id of Object.keys(prev)) if (!Object.hasOwn(next, id)) remove.push(id);
  return { set, remove };
}

/** Strip overrides whose command id no longer exists (e.g. after an app update). */
export function dropOrphanOverrides(raw: Record<string, string[] | null>): KeybindingOverrides {
  const clean: KeybindingOverrides = {};
  for (const [key, value] of Object.entries(raw)) {
    if (COMMAND_MAP[key as CommandId]) clean[key as CommandId] = value;
  }
  return clean;
}
