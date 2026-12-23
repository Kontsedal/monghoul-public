/**
 * The four React-published services (`features`, `drawer`, `keybindings`, `theme`), modelled
 * headlessly.
 *
 * They are mixed services: a value half the tree reads from a module signal, and a command half a
 * React provider registers (`platform/services/index.ts`, `serviceBridge.tsx`). Headless, nobody
 * registers, so every command drops with a warning. The non-default side of a gate is then
 * unreachable, and a controller command that writes one of them seems to work and changes nothing.
 *
 * This does not replace `deps.features` / `deps.drawer` / …: their reads already use the same
 * published signals as the app. It supplies the missing half, command implementations that write
 * the published value, as the provider does through React state. So `deps.features.setVisible(id,
 * false)` moves what every other controller reads.
 *
 * Opt-in: the test that needs it calls `installPublishedServices()`, not `createFakeDeps()`. The
 * registrations are module-global, so a default would change the semantics of every unit file that
 * builds a root. `dispose()` unregisters them and restores every published value.
 */
import { signal } from '@kontsedal/olas-core';
import type { DrawerId } from '@renderer/contexts/drawerContext';
import type { Chord, Command, CommandId, KeybindingOverrides } from '@renderer/keybindings/types';
import {
  publishCurrentTheme,
  publishFeatureVisibility,
  publishKeybindingOverrides,
  publishOpenDrawers,
  publishThemeIsLoading,
  publishThemeList,
  registerDrawerCommands,
  registerFeatureVisibilityCommands,
  registerKeybindingCommands,
  registerThemeCommands
} from '@renderer/platform/services';
import { DEFAULT_THEME_VALUES } from '@renderer/theme/defaults';
import type { ThemeConfig } from '@renderer/theme/types';

export interface ThemeListEntry {
  id: string;
  name: string;
  isBuiltIn: boolean;
}

export interface PublishedServices {
  features: {
    /** Hide or show a feature, to reach the non-default side of a gate. */
    hide(featureId: string): void;
    show(featureId: string): void;
    /** The effective map, as `FeatureVisibilityContext` publishes it. */
    set(map: Record<string, boolean>): void;
    /** Every `setVisible` a controller called, in order. */
    calls: { featureId: string; visible: boolean }[];
  };
  drawer: {
    /** Arrange the open stack directly, in open order. */
    setOpen(ids: DrawerId[]): void;
    /** Commands controllers called, in order. */
    opened: DrawerId[];
    closed: DrawerId[];
  };
  keybindings: {
    setOverrides(overrides: KeybindingOverrides): void;
    /** What `findConflicts` answers. Empty by default. */
    conflicts: Command[];
    assigned: { id: CommandId; chord: Chord }[];
    resetBindings: CommandId[];
    resetAllCount: number;
    /**
     * What `registeredCommands()` answers: which surfaces the test pretends are mounted. Empty by
     * default, the honest headless answer, so the command palette's `>` mode shows nothing until a
     * test says otherwise.
     */
    registered: CommandId[];
    /** Ids passed to `runCommand`, in order. */
    ran: CommandId[];
    /** What `runCommand` returns for a registered id. */
    runOutcome: boolean;
  };
  theme: {
    setCurrent(theme: ThemeConfig): void;
    setList(themes: ThemeListEntry[]): void;
    setLoading(loading: boolean): void;
    activated: string[];
    refreshes: number;
    previews: (ThemeConfig | null)[];
    /**
     * Make `setActiveTheme` reject after recording the attempt. The provider's write is a real tRPC
     * mutation, so a rejection is an ordinary server failure. It is the only way to reach the
     * "stays open on failure" arm of `themeSelector.handleThemeSelect`, whose success path closes
     * the menu.
     */
    activateError: Error | null;
  };
  /** Unregister the command halves and restore every published value. */
  dispose(): void;
}

export function installPublishedServices(): PublishedServices {
  // Mirrors of the published values, so a partial write (`hide` one id) can be composed
  // without reading back through a service whose accessor is deliberately narrow.
  const visibility = signal<Record<string, boolean>>({});
  const openDrawers = signal<DrawerId[]>([]);
  const overrides = signal<KeybindingOverrides>({});

  const services: PublishedServices = {
    features: {
      calls: [],
      hide: (featureId) => services.features.set({ ...visibility.peek(), [featureId]: false }),
      show: (featureId) => services.features.set({ ...visibility.peek(), [featureId]: true }),
      set: (map) => {
        visibility.set(map);
        publishFeatureVisibility(map);
      }
    },
    drawer: {
      opened: [],
      closed: [],
      setOpen: (ids) => {
        openDrawers.set([...ids]);
        publishOpenDrawers([...ids]);
      }
    },
    keybindings: {
      conflicts: [],
      assigned: [],
      resetBindings: [],
      resetAllCount: 0,
      registered: [],
      ran: [],
      runOutcome: true,
      setOverrides: (next) => {
        overrides.set(next);
        publishKeybindingOverrides(next);
      }
    },
    theme: {
      activated: [],
      refreshes: 0,
      previews: [],
      activateError: null,
      setCurrent: (theme) => publishCurrentTheme(theme),
      setList: (themes) => publishThemeList(themes),
      setLoading: (loading) => publishThemeIsLoading(loading)
    },
    dispose: () => {
      for (const dispose of disposers) dispose();
      disposers.length = 0;
      // Back to what the module signals hold before any provider mounts, so a later file in
      // the same process starts where it expected to. The theme signal's own initial value is
      // `DEFAULT_THEME_VALUES`, not empty — restoring `undefined` would be a different state.
      publishFeatureVisibility({});
      publishOpenDrawers([]);
      publishKeybindingOverrides({});
      publishThemeList([]);
      publishThemeIsLoading(true);
      publishCurrentTheme(DEFAULT_THEME_VALUES);
    }
  };

  const openDrawerCommand = (id: DrawerId) => {
    services.drawer.opened.push(id);
    const current = openDrawers.peek();
    if (!current.includes(id)) services.drawer.setOpen([...current, id]);
  };
  const closeDrawerCommand = (id: DrawerId) => {
    services.drawer.closed.push(id);
    services.drawer.setOpen(openDrawers.peek().filter((open) => open !== id));
  };

  const disposers = [
    // `FeatureVisibilityContext` writes its optimistic overlay and publishes the effective
    // map; the map is all the tree sees, so writing it IS the model.
    registerFeatureVisibilityCommands({
      setVisible: (featureId: string, visible: boolean) => {
        services.features.calls.push({ featureId, visible });
        services.features.set({ ...visibility.peek(), [featureId]: visible });
      }
    }),
    // `DrawerProvider`'s stack: append on open (once), filter on close, publish in open order.
    // `toggle` dispatches to the other two rather than writing the stack itself, so the
    // `opened`/`closed` record stays complete however a controller got there.
    registerDrawerCommands({
      open: openDrawerCommand,
      close: closeDrawerCommand,
      toggle: (id) => {
        if (openDrawers.peek().includes(id)) closeDrawerCommand(id);
        else openDrawerCommand(id);
      }
    }),
    // The conflict rule itself lives in `KeybindingProvider` and is not reimplemented here:
    // the value half is what gates branches, so the writes publish and `findConflicts`
    // answers whatever the test configured.
    registerKeybindingCommands({
      assignChord: (id, chord) => {
        services.keybindings.assigned.push({ id, chord });
        services.keybindings.setOverrides({ ...overrides.peek(), [id]: chord });
      },
      resetBinding: (id) => {
        services.keybindings.resetBindings.push(id);
        const next = { ...overrides.peek() };
        delete next[id];
        services.keybindings.setOverrides(next);
      },
      resetAll: () => {
        services.keybindings.resetAllCount += 1;
        services.keybindings.setOverrides({});
      },
      findConflicts: () => services.keybindings.conflicts,
      // The provider's `executeCommand` looks the id up in its handler map and reports whether
      // it ran; `registered` is that map's key set, so an id outside it reports false here too.
      runCommand: (id) => {
        services.keybindings.ran.push(id);
        if (!services.keybindings.registered.includes(id)) return false;
        return services.keybindings.runOutcome;
      },
      registeredCommands: () => services.keybindings.registered
    }),
    // `ThemeProvider` keeps ownership of the three queries and the writes; what it publishes
    // is olas's view of them. `previewTheme` publishes because the provider's preview does
    // move `currentTheme` (that is how Monaco follows a live edit).
    registerThemeCommands({
      setActiveTheme: async (themeId) => {
        // Recorded before the throw: a failed activation still *asked*, and the caller's
        // branch is about what it does afterwards.
        services.theme.activated.push(themeId);
        if (services.theme.activateError) throw services.theme.activateError;
      },
      refreshThemes: async () => {
        services.theme.refreshes += 1;
      },
      previewTheme: (theme) => {
        services.theme.previews.push(theme);
        if (theme) publishCurrentTheme(theme);
      }
    })
  ];

  return services;
}
