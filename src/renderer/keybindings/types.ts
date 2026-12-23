import type { TabType } from '@shared/types';

/**
 * Keybinding system types.
 *
 * A {@link Chord} stores LITERAL modifier state captured from a KeyboardEvent
 * (meta/ctrl/shift/alt). The platform-primary modifier (`⌘` on macOS, `Ctrl`
 * elsewhere) is only folded to/from the canonical `mod` token at parse/display
 * time — never at capture. This keeps Windows `Ctrl+Tab` (literal ctrl on every
 * platform) unambiguous against the `mod`-family shortcuts.
 */

export interface Chord {
  meta: boolean;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  /**
   * Normalized key token. Physical keys (letters, digits, punctuation, numpad)
   * use `KeyboardEvent.code` (`KeyS`, `Digit1`, `Equal`, `NumpadAdd`) so they
   * survive non-US layouts and shifted symbols; named keys use `KeyboardEvent.key`
   * (`Enter`, `Tab`, `Escape`, `ArrowLeft`, `Space`).
   */
  key: string;
}

/** Scopes a command can fire in. Derived from the DOM (focus) or app state. */
export type KbContext =
  'global' | 'editor' | 'stageEditor' | 'table' | 'sidebar' | 'themeEditor' | 'palette';

export type CommandCategory =
  'Navigation' | 'Tabs & Panels' | 'Editor' | 'View' | 'Result Viewer' | 'Command Palette';

export type CommandId =
  // Navigation
  | 'app.toggleCommandPalette'
  | 'connection.new'
  | 'sidebar.toggle'
  | 'sidebar.focusSearch'
  | 'sidebar.refreshAll'
  | 'databaseMap.open'
  // The Operation Logs window
  | 'logs.open'
  | 'logs.forConnection'
  | 'logs.attemptsForConnection'
  | 'logs.failedAttempts'
  // Tabs & Panels
  | 'tab.close'
  | 'tab.restore'
  | 'tab.clone'
  | 'tab.next'
  | 'tab.previous'
  | 'tab.goToNumber'
  | 'panel.next'
  | 'panel.previous'
  // Editor
  | 'query.execute'
  | 'query.stop'
  | 'query.explain'
  | 'query.runScript'
  | 'query.reviewChanges'
  | 'query.refreshCollection'
  | 'editor.format'
  | 'favorite.save'
  // View
  | 'view.zoomIn'
  | 'view.zoomOut'
  | 'view.zoomReset'
  | 'app.closeDialog'
  | 'mcp.focusApprovals'
  | 'toast.runAction'
  // Result Viewer
  | 'result.search'
  | 'result.copy'
  | 'result.selectAll'
  | 'result.editDocument'
  | 'result.togglePreview'
  | 'result.export'
  // Command Palette
  | 'palette.category.next'
  | 'palette.category.previous'
  | 'palette.preview.toggle'
  | 'palette.row.copy'
  | 'palette.row.secondary'
  // The palette's note: Open catalog or Retry
  | 'palette.note.action'
  | 'palette.type.next';

export interface Command {
  id: CommandId;
  title: string;
  category: CommandCategory;
  description: string;
  /** Canonical chord strings (e.g. `'mod+shift+KeyS'`). May hold several. */
  defaultKeys: string[];
  /** Contexts where the command is eligible. Defaults to `'global'`. */
  when?: KbContext | KbContext[];
  /** Contexts where the command must NOT fire (overrides `when`). */
  notWhen?: KbContext[];
  /** Fires even when focus is in a plain `<input>`/`<textarea>`. */
  allowInInput?: boolean;
  /** Whether the user can rebind it in the Hotkeys modal. Defaults to `true`. */
  editable?: boolean;
  /** Whether the dispatcher calls `stopPropagation()`. Defaults to `true`. */
  stopsPropagation?: boolean;
  /**
   * The current tab's types the command acts on. Absent for a command that does not act on the
   * current tab. The palette lists such a command only over a tab of these types and names the
   * tab on its row.
   */
  tabTypes?: readonly TabType[];
}

/**
 * A command handler. Returning `false` declines the chord: the dispatcher leaves the event alone,
 * so a more specific listener or the platform can act (`editor.format`, Cmd+S, is app-wide but only
 * means something on a query tab, and must not starve the theme editor's save). The type is
 * `unknown`, so handlers that decline nothing need no `return`; only literal `false` counts.
 */
export type CommandHandler = (e: KeyboardEvent) => unknown;

/**
 * User overrides persisted to `ui_state`. Keyed by command id:
 * - `string[]` — custom chords replacing the defaults
 * - `null` — explicitly unbound (disabled)
 * - absent — use the command's `defaultKeys`
 */
export type KeybindingOverrides = Partial<Record<CommandId, string[] | null>>;
