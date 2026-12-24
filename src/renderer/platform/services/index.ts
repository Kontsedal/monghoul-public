/**
 * Imperative UI services for olas controllers, which run outside React. `ServiceBridge` registers
 * the live implementations, so a controller test passes a plain fake.
 */
import { signal } from '@kontsedal/olas-core';
import type { ActionTip, TipKey } from '@renderer/features/tips/tipRegistry';
import type { Chord, Command, CommandId, KeybindingOverrides } from '@renderer/keybindings/types';
import type { DrawerId } from '@renderer/platform/viewTypes';
import { DEFAULT_THEME_VALUES } from '@renderer/theme/defaults';
import type { ThemeConfig } from '@renderer/theme/types';
import { logger } from '@renderer/utils/logger';
import type { ModalPropsMap } from '@renderer/workspace/modals/modalProps';
import type { ConfirmService } from './confirm';
import { __resetMutationReviewForTest } from './mutationReview';
import { type ToastOptions, withSignInRequiredKey } from './toastOptions';

export type { ToastOptions } from './toastOptions';

/** The second argument is a duration or the options object. */
export interface ToastService {
  success(message: string, duration?: number | ToastOptions, opts?: ToastOptions): void;
  error(message: string, duration?: number | ToastOptions, opts?: ToastOptions): void;
  info(message: string, duration?: number | ToastOptions, opts?: ToastOptions): void;
  warning(message: string, duration?: number | ToastOptions, opts?: ToastOptions): void;
  /** Optional, so the plain fakes in controller tests need no change. */
  dismiss?(key: string): void;
}

export interface ModalService {
  /** Close one modal by the id it was opened with. */
  close(id: string): void;
  closeAll(): void;
  /**
   * Open a registry modal by id; JSX opens are not exposed. The closer is dropped. It returns a
   * withdraw, which cancels an open still waiting for its window to load.
   */
  openRegistry<K extends keyof ModalPropsMap>(
    id: K,
    props: ModalPropsMap[K]
  ): (() => void) | undefined;
}

// The confirm contract (`ConfirmService`, `ConfirmOptions`, `ConfirmProtection`) is its own module.
export type { ConfirmOptions, ConfirmProtection, ConfirmService } from './confirm';

/**
 * Ask for an unsaved password after `PASSWORD_REQUIRED`. Resolves `null` (backed out) when the
 * bridge is down; `''` is a real answer, not a cancel.
 */
export interface PasswordPromptOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  error?: string;
}

export interface PasswordPromptService {
  ask(options: PasswordPromptOptions): Promise<string | null>;
}

/**
 * Tips, dispatched into `TipProvider`, which owns every gate and dismissal. An unregistered
 * dispatch warns and does nothing.
 */
export interface TipsService {
  /** Fire-and-forget: ask the React `TipProvider` to show a contextual tip. */
  show(key: TipKey): void;
  /** False when refused at once; an accepted tip may still be dropped later, with no callback. */
  offer(tip: ActionTip): boolean;
}

/**
 * Keyboard shortcuts from `KeybindingProvider`: `overrides()` is live, the writes are commands.
 * `findConflicts` reads the signal so a conflict list recomputes after a rebind.
 */
export interface KeybindingsService {
  /** Reactive: call it inside a `computed`/`effect` to track rebinds. */
  overrides(): KeybindingOverrides;
  assignChord(id: CommandId, chord: Chord): void;
  resetBinding(id: CommandId): void;
  resetAll(): void;
  /** Commands that would clash with `chord` in an overlapping context. */
  findConflicts(chord: Chord, excludeId: CommandId): Command[];
  /** Run a command's handler as its shortcut would; `false` when none is registered now. */
  runCommand(id: CommandId): boolean;
  /** The ids with a handler now: a snapshot, not reactive. The palette takes one per open. */
  registeredCommands(): CommandId[];
}

/** Empty until `uiState.getKeybindingOverrides` resolves — i.e. all defaults. */
const keybindingOverrides = signal<KeybindingOverrides>({});

/** The command half; the value half is `keybindingOverrides` above. */
type KeybindingCommands = Omit<KeybindingsService, 'overrides'>;

let keybindingsImpl: KeybindingCommands | null = null;

export const keybindingsService: KeybindingsService = {
  overrides: () => keybindingOverrides.value,
  assignChord: (id, chord) => {
    if (keybindingsImpl === null) return dropped('keybindings', 'assignChord');
    keybindingsImpl.assignChord(id, chord);
  },
  resetBinding: (id) => {
    if (keybindingsImpl === null) return dropped('keybindings', 'resetBinding');
    keybindingsImpl.resetBinding(id);
  },
  resetAll: () => {
    if (keybindingsImpl === null) return dropped('keybindings', 'resetAll');
    keybindingsImpl.resetAll();
  },
  findConflicts: (chord, excludeId) => {
    // Read first: see the note on the interface.
    void keybindingOverrides.value;
    if (keybindingsImpl === null) {
      dropped('keybindings', 'findConflicts');
      return [];
    }
    return keybindingsImpl.findConflicts(chord, excludeId);
  },
  runCommand: (id) => {
    if (keybindingsImpl === null) {
      dropped('keybindings', 'runCommand');
      return false;
    }
    return keybindingsImpl.runCommand(id);
  },
  registeredCommands: () => {
    // No `dropped()` warning: headless, "no command is registered" is the honest answer rather
    // than a lost write, and every root-building unit test would log it.
    if (keybindingsImpl === null) return [];
    return keybindingsImpl.registeredCommands();
  }
};

/** Called by `ServiceBridge` whenever the effective overrides change. */
export function publishKeybindingOverrides(overrides: KeybindingOverrides): void {
  keybindingOverrides.set(overrides);
}

export function registerKeybindingCommands(impl: KeybindingCommands): () => void {
  keybindingsImpl = impl;
  return () => {
    if (keybindingsImpl === impl) keybindingsImpl = null;
  };
}

/**
 * The drawer stack from `DrawerContext`. Read `isOpen` through a `computed`, or an effect re-runs
 * on any drawer change.
 */
export interface DrawerService {
  /** Reactive: call it inside a `computed`/`effect` to track opens and closes. */
  isOpen(id: DrawerId): boolean;
  /** Reactive. Currently-open drawers, in open order. */
  openDrawers(): DrawerId[];
  open(id: DrawerId): void;
  close(id: DrawerId): void;
  /** Delegated to `DrawerProvider`: two clicks in one tick would both read the stale state. */
  toggle(id: DrawerId): void;
}

/**
 * Feature visibility from `FeatureVisibilityContext`, which keeps the optimistic overlay; the
 * bridge pushes the effective map. Ids are strings, some computed.
 */
export interface FeatureVisibilityService {
  /** Reactive, and visible by default, so a new feature shows without a stored entry. */
  isVisible(featureId: string): boolean;
  /** Show/hide a feature and persist it (optimistic, via the context). */
  setVisible(featureId: string, visible: boolean): void;
}

/**
 * The theme and its writes from `ThemeProvider`. The three reads can tear for one write: guard with
 * `isLoading() || themes().length === 0`.
 */
export interface ThemeService {
  /**
   * Reactive: the active theme or the live preview; `DEFAULT_THEME_VALUES` before the first
   * publish.
   */
  current(): ThemeConfig;
  /** Reactive. Every theme the sidecar knows, built-in and custom; empty until loaded. */
  themes(): Array<{ id: string; name: string; isBuiltIn: boolean }>;
  /** Reactive. `true` until the provider resolves its first theme. */
  isLoading(): boolean;
  /** Rejects when the provider's write rejects; callers log and carry on. */
  setActiveTheme(themeId: string): Promise<void>;
  /** Refetch all three theme queries. */
  refreshThemes(): Promise<void>;
  /**
   * Preview without persisting; Monaco follows. `null` only ends preview mode: callers restore the
   * pre-edit theme's CSS themselves.
   */
  previewTheme(theme: ThemeConfig | null): void;
}

/** Empty until `DrawerProvider` publishes — i.e. every drawer closed. */
const openDrawers = signal<DrawerId[]>([]);

/** The command half; the value half is `openDrawers` above. */
type DrawerCommands = Omit<DrawerService, 'isOpen' | 'openDrawers'>;

let drawerImpl: DrawerCommands | null = null;

export const drawerService: DrawerService = {
  isOpen: (id) => openDrawers.value.includes(id),
  openDrawers: () => openDrawers.value,
  open: (id) => {
    if (drawerImpl === null) return dropped('drawer', 'open');
    drawerImpl.open(id);
  },
  close: (id) => {
    if (drawerImpl === null) return dropped('drawer', 'close');
    drawerImpl.close(id);
  },
  toggle: (id) => {
    if (drawerImpl === null) return dropped('drawer', 'toggle');
    drawerImpl.toggle(id);
  }
};

/** Called by `ServiceBridge` whenever the open-drawer stack changes. */
export function publishOpenDrawers(ids: DrawerId[]): void {
  openDrawers.set(ids);
}

export function registerDrawerCommands(impl: DrawerCommands): () => void {
  drawerImpl = impl;
  return () => {
    if (drawerImpl === impl) drawerImpl = null;
  };
}

/** Empty until loaded, which means everything visible: no flash-hide. */
const featureVisibility = signal<Record<string, boolean>>({});

/** The command half; the value half is `featureVisibility` above. */
type FeatureVisibilityCommands = Omit<FeatureVisibilityService, 'isVisible'>;

let featuresImpl: FeatureVisibilityCommands | null = null;

export const featureVisibilityService: FeatureVisibilityService = {
  // `!== false` rather than `=== true`: only an explicit `false` hides.
  isVisible: (featureId) => featureVisibility.value[featureId] !== false,
  setVisible: (featureId, visible) => {
    if (featuresImpl === null) return dropped('features', 'setVisible');
    featuresImpl.setVisible(featureId, visible);
  }
};

/** Called by `ServiceBridge` whenever the effective visibility map changes. */
export function publishFeatureVisibility(visibility: Record<string, boolean>): void {
  featureVisibility.set(visibility);
}

export function registerFeatureVisibilityCommands(impl: FeatureVisibilityCommands): () => void {
  featuresImpl = impl;
  return () => {
    if (featuresImpl === impl) featuresImpl = null;
  };
}

/** `ThemeProvider`'s own initial state. */
const currentTheme = signal<ThemeConfig>(DEFAULT_THEME_VALUES);

/** Empty until `themes.getAll` resolves — the provider's own loading value. */
const themeList = signal<Array<{ id: string; name: string; isBuiltIn: boolean }>>([]);

/** `true` before the first publish, mirroring `ThemeProvider`'s `useState(true)`. */
const themeIsLoading = signal(true);

/** The command half; the value half is the three signals above. */
type ThemeCommands = Omit<ThemeService, 'current' | 'themes' | 'isLoading'>;

let themeImpl: ThemeCommands | null = null;

export const themeService: ThemeService = {
  current: () => currentTheme.value,
  themes: () => themeList.value,
  isLoading: () => themeIsLoading.value,
  // Resolve, not reject, when the bridge is down: a rejection is logged as a real failure.
  setActiveTheme: async (themeId) => {
    if (themeImpl === null) {
      dropped('theme', 'setActiveTheme');
      return;
    }
    await themeImpl.setActiveTheme(themeId);
  },
  refreshThemes: async () => {
    if (themeImpl === null) {
      dropped('theme', 'refreshThemes');
      return;
    }
    await themeImpl.refreshThemes();
  },
  previewTheme: (theme) => {
    if (themeImpl === null) return dropped('theme', 'previewTheme');
    themeImpl.previewTheme(theme);
  }
};

/** Called by `ServiceBridge` whenever the active/previewed theme changes. */
export function publishCurrentTheme(theme: ThemeConfig): void {
  currentTheme.set(theme);
}

/** Called by `ServiceBridge` whenever `themes.getAll` produces a new list. */
export function publishThemeList(
  themes: Array<{ id: string; name: string; isBuiltIn: boolean }>
): void {
  themeList.set(themes);
}

/** Called by `ServiceBridge` whenever the provider's `isLoading` flips. */
export function publishThemeIsLoading(isLoading: boolean): void {
  themeIsLoading.set(isLoading);
}

export function registerThemeCommands(impl: ThemeCommands): () => void {
  themeImpl = impl;
  return () => {
    if (themeImpl === impl) themeImpl = null;
  };
}

type ToastKind = 'success' | 'error' | 'info' | 'warning';

let toastImpl: ToastService | null = null;
let modalImpl: ModalService | null = null;
let confirmImpl: ConfirmService | null = null;
let passwordPromptImpl: PasswordPromptService | null = null;
/** A provider with no `offer` refuses every tip with buttons (a test's provider, mostly). */
type TipsImpl = Pick<TipsService, 'show'> & Partial<Pick<TipsService, 'offer'>>;
let tipsImpl: TipsImpl | null = null;

/** A call before the bridge mounts is dropped with a warning. */
function dropped(service: string, method: string): void {
  logger.warn('olas: UI service called before its React bridge mounted', {
    service,
    method
  });
}

export const toastService: ToastService = {
  success: (message, duration, opts) => forward('success', message, duration, opts),
  error: (message, duration, opts) => forward('error', message, duration, opts),
  info: (message, duration, opts) => forward('info', message, duration, opts),
  warning: (message, duration, opts) => forward('warning', message, duration, opts),
  dismiss: (key) => {
    if (toastImpl === null) {
      dropped('toast', 'dismiss');
      return;
    }
    toastImpl.dismiss?.(key);
  }
};

function forward(
  kind: ToastKind,
  message: string,
  duration?: number | ToastOptions,
  opts?: ToastOptions
): void {
  if (toastImpl === null) {
    dropped('toast', kind);
    return;
  }
  // A "not signed in" toast shares one key, so a failing poll shows it once.
  if (typeof duration === 'object') {
    toastImpl[kind](message, withSignInRequiredKey(message, duration), opts);
  } else {
    toastImpl[kind](message, duration, withSignInRequiredKey(message, opts));
  }
}

export const modalService: ModalService = {
  close: (id) => {
    if (modalImpl === null) {
      dropped('modals', 'close');
      return;
    }
    modalImpl.close(id);
  },
  closeAll: () => {
    if (modalImpl === null) {
      dropped('modals', 'closeAll');
      return;
    }
    modalImpl.closeAll();
  },
  openRegistry: (id, props) => {
    if (modalImpl === null) {
      dropped('modals', 'openRegistry');
      return undefined;
    }
    return modalImpl.openRegistry(id, props);
  }
};

export const tipsService: TipsService = {
  show: (key) => {
    if (tipsImpl === null) return dropped('tips', 'show');
    tipsImpl.show(key);
  },
  offer: (tip) => {
    if (tipsImpl === null) {
      dropped('tips', 'offer');
      return false;
    }
    return tipsImpl.offer?.(tip) ?? false;
  }
};

export const confirmService: ConfirmService = {
  ask: async (options) => {
    if (confirmImpl === null) {
      dropped('confirm', 'ask');
      // Treated as "the user said no" — never as "go ahead".
      return false;
    }
    return await confirmImpl.ask(options);
  }
};

export const passwordPromptService: PasswordPromptService = {
  ask: async (options) => {
    if (passwordPromptImpl === null) {
      dropped('passwordPrompt', 'ask');
      // Treated as a cancel — never as an empty password, which the server would simply reject.
      return null;
    }
    return await passwordPromptImpl.ask(options);
  }
};

/**
 * Last write wins, and the disposer clears only its own implementation, so StrictMode's
 * mount-cleanup-mount does not wipe the second registration.
 */
export function registerToastService(impl: ToastService): () => void {
  toastImpl = impl;
  return () => {
    if (toastImpl === impl) toastImpl = null;
  };
}

export function registerModalService(impl: ModalService): () => void {
  modalImpl = impl;
  return () => {
    if (modalImpl === impl) modalImpl = null;
  };
}

export function registerPasswordPromptService(impl: PasswordPromptService): () => void {
  passwordPromptImpl = impl;
  return () => {
    if (passwordPromptImpl === impl) passwordPromptImpl = null;
  };
}

export function registerConfirmService(impl: ConfirmService): () => void {
  confirmImpl = impl;
  return () => {
    if (confirmImpl === impl) confirmImpl = null;
  };
}

/** Re-registered on every render, since `showTip` closes over the current gates. */
export function registerTipsService(impl: TipsImpl): () => void {
  tipsImpl = impl;
  return () => {
    if (tipsImpl === impl) tipsImpl = null;
  };
}

/**
 * Test-only: drop every implementation. This state is module-level, so a test that renders through
 * `ServiceBridge` must reset it in `beforeEach`.
 */
export function __resetServicesForTest(): void {
  toastImpl = null;
  keybindingsImpl = null;
  keybindingOverrides.set({});
  modalImpl = null;
  confirmImpl = null;
  passwordPromptImpl = null;
  __resetMutationReviewForTest();
  tipsImpl = null;
  drawerImpl = null;
  openDrawers.set([]);
  featuresImpl = null;
  featureVisibility.set({});
  themeImpl = null;
  currentTheme.set(DEFAULT_THEME_VALUES);
  themeList.set([]);
  themeIsLoading.set(true);
}
