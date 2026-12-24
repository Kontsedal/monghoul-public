import { useQuery } from '@kontsedal/olas-react';
import { errorMessage } from '@renderer/data/mutations';
import { useUiReads } from '@renderer/hooks/useUiReads';
import { trpcClient } from '@renderer/platform/client';
import { toastService } from '@renderer/platform/services';
import { logger } from '@renderer/utils/logger';
import { noteShortcut } from '@renderer/utils/telemetryRollup';
import type { ReactNode } from 'react';
import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { chordsEqual, chordToString, eventToChord, isModifierOnly, parseChord } from './chord';
import {
  COMMAND_MAP,
  COMMANDS,
  CONTEXT_PRIORITY,
  dropOrphanOverrides,
  isNativeFindChord,
  overridesChange,
  resolveKeys,
  whenList,
  whenOverlap
} from './commands';
import { runEvent } from './runEvent';
import type {
  Chord,
  Command,
  CommandHandler,
  CommandId,
  KbContext,
  KeybindingOverrides
} from './types';

export interface KeybindingContextValue {
  commands: Command[];
  /** Current effective overrides (reactive — drives the modal). */
  overrides: KeybindingOverrides;
  /** Whether the persisted overrides have loaded from the server. */
  isLoaded: boolean;
  /** Effective chord strings for a command (override, unbound `[]`, or defaults). */
  getKeys: (id: CommandId) => string[];
  /** Whether the command has a user override. */
  isCustomized: (id: CommandId) => boolean;
  /** Bind `chord` to `id`, stealing it from any overlapping command (reassign). */
  assignChord: (id: CommandId, chord: Chord) => void;
  /** Explicitly unbind a command. */
  clearBinding: (id: CommandId) => void;
  /** Drop the override so the command falls back to its defaults. */
  resetBinding: (id: CommandId) => void;
  /** Drop every override. */
  resetAll: () => void;
  /** Commands (other than `excludeId`) bound to `chord` in an overlapping context. */
  findConflicts: (chord: Chord, excludeId: CommandId) => Command[];
  /** Register a handler for a command. Returns an unregister fn. */
  registerCommand: (id: CommandId, handler: CommandHandler) => () => void;
  /**
   * Programmatically run a registered command's handler by id — for UI
   * affordances that mirror a shortcut (e.g. a menu item). Returns false if no
   * handler is currently registered. Prefer this over synthesizing a fake
   * keydown: it is robust to user-rebound chords and never mis-matches.
   */
  executeCommand: (id: CommandId) => boolean;
  /**
   * The command ids that have a handler registered **right now**. A snapshot, not a reactive
   * value: registration happens in effects against a ref, so there is nothing to subscribe to.
   * The command palette takes it once per open, which is the only moment it needs it — listing a
   * command whose surface is not mounted would offer a row that does nothing.
   */
  availableCommands: () => CommandId[];
  /** Toggle an app-state context. A full-screen result view claims `table` this way. */
  setContextActive: (ctx: KbContext, active: boolean) => void;
  /** Suspend the global dispatcher while the recorder owns the keyboard. */
  beginCapture: () => void;
  endCapture: () => void;
}

export const KeybindingContext = createContext<KeybindingContextValue | null>(null);

/** Whether nothing has the focus, so the key press lands on `document.body`. */
function nothingFocused(target: EventTarget | null): boolean {
  return target === null || target === document.body || target === document.documentElement;
}

/**
 * The context of the open surface that takes the keys pressed while nothing has the focus.
 *
 * A container opts in with `data-kb-idle` beside its `data-kb-context`. The theme editor does,
 * because a click on its background leaves the focus on `document.body`, and WebKit does not
 * focus a button on click. Without this, Cmd+S after a click in the panel would go to the query
 * tab behind it.
 */
function idleContext(): KbContext | null {
  const el = document.querySelector<HTMLElement>('[data-kb-idle][data-kb-context]');
  const ctx = el?.getAttribute('data-kb-context');
  return ctx && Object.hasOwn(CONTEXT_PRIORITY, ctx) ? (ctx as KbContext) : null;
}

/** Contexts active for an event, from DOM focus + app-state flags. Always includes `global`. */
function computeContexts(target: EventTarget | null, flags: Set<KbContext>): Set<KbContext> {
  const ctxs = new Set<KbContext>(['global']);
  for (const flag of flags) ctxs.add(flag);
  if (nothingFocused(target)) {
    const idle = idleContext();
    if (idle) ctxs.add(idle);
  }
  if (target instanceof HTMLElement) {
    if (target.closest('.monaco-editor')) ctxs.add('editor');
    if (target.closest('[data-kb-context="stageEditor"]')) ctxs.add('stageEditor');
    if (target.closest('[data-kb-context="table"]')) ctxs.add('table');
    if (target.closest('[data-kb-context="sidebar"]')) ctxs.add('sidebar');
    // The panel and its own popups, which render into `document.body` and carry the attribute.
    if (target.closest('[data-kb-context="themeEditor"]')) ctxs.add('themeEditor');
    if (target.closest('[data-kb-context="palette"]')) ctxs.add('palette');
  }
  return ctxs;
}

/** Plain text input (not the Monaco editor) — hotkeys without `allowInInput` are skipped here. */
function isInPlainInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest('.monaco-editor')) return false;
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || target.isContentEditable;
}

export function KeybindingProvider({ children }: { children: ReactNode }): React.JSX.Element {
  // The overrides read is olas-owned, off the root's `ui` subscriptions (shared by the main and
  // detached roots). The never-stale option lives on the query spec
  // (`data/queries/uiState.ts`).
  const overridesQuery = useQuery(useUiReads().keybindingOverrides);

  // The server value seeds the local state, which is the source of truth while the user edits, so
  // rebinding feels instant (persist happens async). A newer server value replaces it: each write
  // pushes `uiState:keybindingOverrides`, and every window reads the map again, so a window does
  // not keep a binding another window changed. The overrides of commands this build does not know
  // stay on the server, because a write names only the commands it changes.
  const [localOverrides, setLocalOverrides] = useState<KeybindingOverrides | null>(null);
  const adoptedRef = useRef<unknown>(null);
  /**
   * This window's writes still on the wire. A map pushed meanwhile is older than
   * the local one, so it is not taken; the push that follows this window's own write brings the
   * map with both changes.
   */
  const pendingWritesRef = useRef(0);
  useEffect(() => {
    const data = overridesQuery.data;
    if (!data || adoptedRef.current === data) return;
    if (adoptedRef.current !== null && pendingWritesRef.current > 0) return;
    adoptedRef.current = data;
    setLocalOverrides(dropOrphanOverrides(data));
  }, [overridesQuery.data]);

  const overrides = localOverrides ?? {};

  // Refs read by the mount-once dispatcher so it always sees fresh values.
  const overridesRef = useRef<KeybindingOverrides>(overrides);
  overridesRef.current = overrides;
  const handlersRef = useRef(new Map<CommandId, CommandHandler>());
  const contextFlagsRef = useRef(new Set<KbContext>());
  const capturingRef = useRef(false);

  /**
   * Persist the commands that changed from `prev` to `next`, through the vanilla client. The
   * sidecar applies the change to the stored map, so a command this window did not edit keeps
   * what another window stored.
   */
  const persist = useCallback(
    (prev: KeybindingOverrides, next: KeybindingOverrides, remove: string[] = []) => {
      const change = overridesChange(prev, next);
      pendingWritesRef.current += 1;
      trpcClient.uiState.updateKeybindingOverrides
        .mutate({ set: change.set, remove: [...new Set([...change.remove, ...remove])] })
        .catch((err: unknown) => {
          logger.error('Failed to persist keybindings', err);
          // The binding stays in this window only, and a later push from another window takes
          // it back, so the user hears of it now.
          toastService.error('Could not save the shortcut', {
            detail: errorMessage(err, 'Unknown error')
          });
        })
        .finally(() => {
          pendingWritesRef.current -= 1;
        });
    },
    []
  );

  const getKeys = useCallback((id: CommandId) => resolveKeys(overridesRef.current, id), []);

  const isCustomized = useCallback((id: CommandId) => Object.hasOwn(overridesRef.current, id), []);

  const findConflicts = useCallback((chord: Chord, excludeId: CommandId): Command[] => {
    const edited = COMMAND_MAP[excludeId];
    if (!edited) return [];
    const editedWhen = whenList(edited);
    return COMMANDS.filter((cmd) => {
      if (cmd.id === excludeId) return false;
      const keys = resolveKeys(overridesRef.current, cmd.id);
      if (!keys.some((k) => chordsEqual(parseChord(k), chord))) return false;
      return whenOverlap(editedWhen, whenList(cmd));
    });
  }, []);

  const assignChord = useCallback(
    (id: CommandId, chord: Chord) => {
      const target = COMMAND_MAP[id];
      if (!target) return;
      const editedWhen = whenList(target);
      const chordStr = chordToString(chord);
      setLocalOverrides((prev) => {
        const next: KeybindingOverrides = { ...(prev ?? {}) };
        // Reassign: take the chord away from any overlapping command holding it.
        // Never mutate a non-editable (reserved) command's bindings.
        for (const cmd of COMMANDS) {
          if (cmd.id === id) continue;
          if (cmd.editable === false) continue;
          if (!whenOverlap(editedWhen, whenList(cmd))) continue;
          const keys = resolveKeys(next, cmd.id);
          if (keys.some((k) => chordsEqual(parseChord(k), chord))) {
            const remaining = keys.filter((k) => !chordsEqual(parseChord(k), chord));
            next[cmd.id] = remaining.length ? remaining : null;
          }
        }
        next[id] = [chordStr];
        persist(prev ?? {}, next);
        return next;
      });
    },
    [persist]
  );

  const clearBinding = useCallback(
    (id: CommandId) => {
      setLocalOverrides((prev) => {
        const next: KeybindingOverrides = { ...(prev ?? {}) };
        next[id] = null;
        persist(prev ?? {}, next);
        return next;
      });
    },
    [persist]
  );

  const resetBinding = useCallback(
    (id: CommandId) => {
      setLocalOverrides((prev) => {
        const next: KeybindingOverrides = { ...(prev ?? {}) };
        delete next[id];
        // Named even when this window holds no override of it: another window may have stored one.
        persist(prev ?? {}, next, [id]);
        return next;
      });
    },
    [persist]
  );

  const resetAll = useCallback(() => {
    setLocalOverrides((prev) => {
      // Every command this build knows, also one whose override only another window stored.
      persist(
        prev ?? {},
        {},
        COMMANDS.map((cmd) => cmd.id)
      );
      return {};
    });
  }, [persist]);

  const registerCommand = useCallback((id: CommandId, handler: CommandHandler) => {
    handlersRef.current.set(id, handler);
    return () => {
      // Only delete if still ours, so a remount's re-register isn't clobbered.
      if (handlersRef.current.get(id) === handler) handlersRef.current.delete(id);
    };
  }, []);

  const executeCommand = useCallback((id: CommandId): boolean => {
    const fn = handlersRef.current.get(id);
    if (!fn) return false;
    // Handlers may read the event (e.repeat, e.code, …). Its type tells a handler that a menu
    // or the palette ran it, not a key press (`runEvent.ts`). A handler that DECLINES (returns
    // false) reports as not run, so a menu item mirroring a shortcut can fall back rather than
    // look like it did something.
    return fn(runEvent()) !== false;
  }, []);

  const availableCommands = useCallback((): CommandId[] => [...handlersRef.current.keys()], []);

  const setContextActive = useCallback((ctx: KbContext, active: boolean) => {
    if (active) contextFlagsRef.current.add(ctx);
    else contextFlagsRef.current.delete(ctx);
  }, []);

  const beginCapture = useCallback(() => {
    capturingRef.current = true;
  }, []);
  const endCapture = useCallback(() => {
    capturingRef.current = false;
  }, []);

  // The single global keydown dispatcher (capture phase, beats Monaco). Mounted
  // once; all volatile state is read through refs so it never re-subscribes.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (capturingRef.current) return;
      if (e.isComposing || e.keyCode === 229) return;
      if (isModifierOnly(e)) return;

      const chord = eventToChord(e);
      if (!chord.key) return;

      const ctxs = computeContexts(e.target, contextFlagsRef.current);
      const inInput = isInPlainInput(e.target);

      let best: Command | null = null;
      let bestPriority = -1;
      for (const cmd of COMMANDS) {
        if (!handlersRef.current.has(cmd.id)) continue;
        const keys = resolveKeys(overridesRef.current, cmd.id);
        if (!keys.some((k) => chordsEqual(parseChord(k), chord))) continue;
        if (cmd.notWhen?.some((w) => ctxs.has(w))) continue;
        if (inInput && !cmd.allowInInput) continue;
        let priority = -1;
        for (const w of whenList(cmd)) {
          if (ctxs.has(w)) priority = Math.max(priority, CONTEXT_PRIORITY[w]);
        }
        if (priority < 0) continue;
        // Strictly-greater keeps the earliest COMMANDS entry on ties (deterministic).
        if (priority > bestPriority) {
          best = cmd;
          bestPriority = priority;
        }
      }

      if (!best) {
        // Nothing claimed the chord. The WebView's find bar would claim it next — see
        // `NATIVE_FIND_CHORDS` for why that bar has no business in this app — so swallow it
        // here. Monaco keeps these keys: it owns find inside the editor.
        if (!ctxs.has('editor') && isNativeFindChord(chord)) e.preventDefault();
        return;
      }
      const fn = handlersRef.current.get(best.id);
      if (!fn) return;
      // The handler runs BEFORE the event is suppressed so it can decline the chord — see
      // `CommandHandler`. `preventDefault`/`stopPropagation` are still effective here: this
      // is one synchronous listener invocation, and the capture phase has not moved on.
      if (fn(e) === false) {
        // A declined chord goes on to the element's own handler, but never to the find bar:
        // the current tab's `result.search` declines every key press.
        if (!ctxs.has('editor') && isNativeFindChord(chord)) e.preventDefault();
        return;
      }
      /*
       * The KEYBOARD path only, and after the handler accepted the chord.
       *
       * `executeCommand` is the same dispatcher a menu item and the palette reach, so counting
       * there would report a click as a shortcut and the number would mean nothing. A handler
       * that DECLINES returns false and is not counted either: the chord did not do anything.
       *
       * The command id, never the keys. A rebound chord is the user's configuration.
       */
      noteShortcut(best.id);
      e.preventDefault();
      if (best.stopsPropagation !== false) e.stopPropagation();
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, []);

  const value = useMemo<KeybindingContextValue>(
    () => ({
      commands: COMMANDS,
      overrides,
      isLoaded: localOverrides !== null,
      getKeys,
      isCustomized,
      assignChord,
      clearBinding,
      resetBinding,
      resetAll,
      findConflicts,
      registerCommand,
      executeCommand,
      availableCommands,
      setContextActive,
      beginCapture,
      endCapture
    }),
    [
      overrides,
      localOverrides,
      getKeys,
      isCustomized,
      assignChord,
      clearBinding,
      resetBinding,
      resetAll,
      findConflicts,
      registerCommand,
      executeCommand,
      availableCommands,
      setContextActive,
      beginCapture,
      endCapture
    ]
  );

  return <KeybindingContext.Provider value={value}>{children}</KeybindingContext.Provider>;
}
