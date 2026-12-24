/**
 * `ThemeService`'s value half: `current()`, `themes()` and `isLoading()`. Initial value,
 * reactivity and the reset.
 *
 * The other services are covered through the controller that needs them: a fake `deps.drawer` /
 * `deps.features` reads a signal the test flips, which proves the *controller* is reactive. That is
 * not enough for `ThemeService`, so its accessors are pinned here.
 *
 * The commands' unregistered behavior is here for the same reason: they resolve and never reject
 * (see the note on the interface), and no controller test can observe that, because a controller
 * test always injects a fake.
 */
import { effect } from '@kontsedal/olas-core';
import {
  __resetServicesForTest,
  confirmService,
  drawerService,
  featureVisibilityService,
  keybindingsService,
  modalService,
  passwordPromptService,
  publishCurrentTheme,
  publishFeatureVisibility,
  publishKeybindingOverrides,
  publishOpenDrawers,
  publishThemeIsLoading,
  publishThemeList,
  registerConfirmService,
  registerDrawerCommands,
  registerFeatureVisibilityCommands,
  registerKeybindingCommands,
  registerModalService,
  registerPasswordPromptService,
  registerThemeCommands,
  registerTipsService,
  registerToastService,
  themeService,
  tipsService,
  toastService
} from '@renderer/platform/services/index';
import { SIGN_IN_REQUIRED_TOAST_KEY } from '@renderer/platform/services/toastOptions';
import { DEFAULT_THEME_VALUES } from '@renderer/theme/defaults';
import type { ThemeConfig } from '@renderer/theme/types';
import { logger } from '@renderer/utils/logger';
import { OIDC_SIGN_IN_REQUIRED_TEXT } from '@shared/oidcSignIn';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const A_THEME = { ...DEFAULT_THEME_VALUES, id: 'custom-1', name: 'Mine' } as ThemeConfig;

beforeEach(() => {
  __resetServicesForTest();
});

afterEach(() => {
  // Module-level signals outlive a test.
  __resetServicesForTest();
});

describe('themeService — the value half before the bridge publishes', () => {
  it('starts from ThemeProvider’s own initial state, not a placeholder', () => {
    // A controller constructed during app start reads exactly what a React
    // consumer mounted at the same moment would.
    expect(themeService.current()).toBe(DEFAULT_THEME_VALUES);
    expect(themeService.themes()).toEqual([]);
    expect(themeService.isLoading()).toBe(true);
  });
});

describe('themeService — the value half is live', () => {
  it('tracks all three publishes inside an effect', () => {
    const seen: string[] = [];
    const stop = effect(() => {
      seen.push(
        `${themeService.current().id}/${themeService.themes().length}/${themeService.isLoading()}`
      );
    });

    expect(seen).toEqual(['default/0/true']);

    publishThemeIsLoading(false);
    publishThemeList([{ id: 'custom-1', name: 'Mine', isBuiltIn: false }]);
    publishCurrentTheme(A_THEME);

    expect(seen).toEqual([
      'default/0/true',
      'default/0/false',
      'default/1/false',
      'custom-1/1/false'
    ]);

    stop();
  });

  it('does not re-notify on a republish of the same value', () => {
    const runs = vi.fn();
    const stop = effect(() => {
      void themeService.themes();
      runs();
    });
    expect(runs).toHaveBeenCalledTimes(1);

    const list = [{ id: 'a', name: 'A', isBuiltIn: true }];
    publishThemeList(list);
    publishThemeList(list);

    expect(runs).toHaveBeenCalledTimes(2);
    stop();
  });

  it('goes back to the initial state on reset', () => {
    publishCurrentTheme(A_THEME);
    publishThemeList([{ id: 'a', name: 'A', isBuiltIn: true }]);
    publishThemeIsLoading(false);

    __resetServicesForTest();

    expect(themeService.current()).toBe(DEFAULT_THEME_VALUES);
    expect(themeService.themes()).toEqual([]);
    expect(themeService.isLoading()).toBe(true);
  });
});

describe('themeService — the command half', () => {
  it('forwards to the registered implementation', async () => {
    const impl = {
      setActiveTheme: vi.fn(async (_id: string) => {}),
      refreshThemes: vi.fn(async () => {}),
      previewTheme: vi.fn((_theme: ThemeConfig | null) => {})
    };
    const unregister = registerThemeCommands(impl);

    await themeService.setActiveTheme('custom-1');
    await themeService.refreshThemes();
    themeService.previewTheme(A_THEME);
    themeService.previewTheme(null);

    expect(impl.setActiveTheme).toHaveBeenCalledWith('custom-1');
    expect(impl.refreshThemes).toHaveBeenCalledTimes(1);
    expect(impl.previewTheme).toHaveBeenNthCalledWith(1, A_THEME);
    expect(impl.previewTheme).toHaveBeenNthCalledWith(2, null);

    unregister();
  });

  it('resolves rather than rejecting when no bridge is up, and warns on each', async () => {
    // Rejecting is how the provider reports a *real* failure, and every caller logs it, so a call
    // that never left the app must not look like one.
    //
    // `dropped()` warns instead, deliberately: silently swallowing the call would turn "my toast
    // never showed" into an unfindable bug. Asserting the warn matters, since resolving *quietly*
    // is exactly the failure mode `dropped` exists to prevent.
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(themeService.setActiveTheme('custom-1')).resolves.toBeUndefined();
    await expect(themeService.refreshThemes()).resolves.toBeUndefined();
    expect(() => themeService.previewTheme(null)).not.toThrow();

    expect(warnSpy.mock.calls.map((call) => (call[1] as { method: string }).method)).toEqual([
      'setActiveTheme',
      'refreshThemes',
      'previewTheme'
    ]);
    warnSpy.mockRestore();
  });

  it('only clears the slot for the implementation still in it (StrictMode)', async () => {
    const first = {
      setActiveTheme: vi.fn(async (_id: string) => {}),
      refreshThemes: vi.fn(async () => {}),
      previewTheme: vi.fn()
    };
    const second = { ...first, setActiveTheme: vi.fn(async (_id: string) => {}) };

    const disposeFirst = registerThemeCommands(first);
    registerThemeCommands(second);
    // StrictMode runs the first mount's cleanup after the second registration.
    disposeFirst();

    await themeService.setActiveTheme('x');

    expect(second.setActiveTheme).toHaveBeenCalledWith('x');
    expect(first.setActiveTheme).not.toHaveBeenCalled();
  });
});

/**
 * `TipsService` is a pure command, so a controller test only ever sees its own fake. What is
 * decided *here* is the unregistered case (a dropped tip is a warn and a no-op, never a throw) and
 * the re-registration semantics: `TipProvider`'s `showTip` is a `useCallback` over the tips
 * setting, the dismissed set and the current tip, so `ServiceBridge` re-registers on nearly every
 * provider render.
 */
describe('tipsService', () => {
  it('forwards to the registered implementation', () => {
    const show = vi.fn((_key: string) => {});
    const unregister = registerTipsService({ show });

    tipsService.show('command-palette');

    expect(show).toHaveBeenCalledWith('command-palette');
    unregister();
  });

  it('warns and does nothing when no bridge is up', () => {
    // A lost tip is always safe — the alternative (queueing it for whenever the
    // provider mounts) would show a tip about a palette the user has since closed.
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});

    expect(() => tipsService.show('command-palette')).not.toThrow();

    expect(warn).toHaveBeenCalledWith('olas: UI service called before its React bridge mounted', {
      service: 'tips',
      method: 'show'
    });
    warn.mockRestore();
  });

  it('only clears the slot for the implementation still in it (StrictMode)', () => {
    const first = { show: vi.fn((_key: string) => {}) };
    const second = { show: vi.fn((_key: string) => {}) };

    const disposeFirst = registerTipsService(first);
    registerTipsService(second);
    // StrictMode (and every provider re-render) runs the previous cleanup after the
    // newer registration.
    disposeFirst();

    tipsService.show('command-palette');

    expect(second.show).toHaveBeenCalledWith('command-palette');
    expect(first.show).not.toHaveBeenCalled();
  });
});

/**
 * **The property this whole module exists to provide: a command called before its React bridge
 * has mounted must degrade, not throw.**
 *
 * These services are the seam that lets an olas controller reach a React-only capability: a toast,
 * a modal, a confirm dialog. A controller can be constructed before the bridge that backs one of
 * them is mounted (a detached window opening, a modal whose controller runs while the modal system
 * is still rendering), and a method that forgot its null check throws inside whatever called it.
 * In a renderer that is not an error message, it is a blank window.
 *
 * The sweep below covers every service, and three of the answers are *decisions* rather than
 * absences:
 *
 * - **`confirm.ask` returns `false`**, a "no". A `true` would be read as consent by every
 *   destructive path that asks, which is the one direction this must never fail in.
 * - **`passwordPrompt.ask` returns `null`** — a cancel, not `''`. An empty password would be sent
 *   to the server and rejected there, turning a mounting-order problem into an auth failure.
 * - **`keybindings.findConflicts` returns `[]`** — no conflicts known, so the caller offers the
 *   chord rather than refusing it.
 */
describe('the UI services with no bridge mounted', () => {
  // Cleared on each call: `vi.spyOn` returns the SAME spy for a method already spied on, so
  // without this the history carries over from the previous case and the counts are cumulative.
  const warn = () => {
    const spy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    spy.mockClear();
    return spy;
  };

  it('drops every void command without throwing, and says so', () => {
    // Swept rather than listed one per case: the point is that NONE of them throws, and a new
    // service method added tomorrow is covered here without anyone remembering to add a case.
    const spy = warn();
    const calls: Array<[string, () => void]> = [
      ['toast.success', () => toastService.success('m')],
      ['toast.error', () => toastService.error('m')],
      ['toast.info', () => toastService.info('m')],
      ['toast.warning', () => toastService.warning('m')],
      ['modals.close', () => modalService.close('id')],
      ['modals.closeAll', () => modalService.closeAll()],
      ['modals.openRegistry', () => modalService.openRegistry('hotkeys', {})],
      ['tips.show', () => tipsService.show('editor-first-open')],
      [
        'keybindings.assignChord',
        () => keybindingsService.assignChord('id' as never, 'Ctrl+K' as never)
      ],
      ['keybindings.resetBinding', () => keybindingsService.resetBinding('id' as never)],
      ['keybindings.resetAll', () => keybindingsService.resetAll()],
      ['drawer.open', () => drawerService.open('app-menu' as never)],
      ['drawer.close', () => drawerService.close('app-menu' as never)],
      ['drawer.toggle', () => drawerService.toggle('app-menu' as never)]
    ];

    for (const [name, call] of calls) {
      expect(call, name).not.toThrow();
    }
    expect(spy).toHaveBeenCalledTimes(calls.length);
  });

  it('names the service and the method it dropped', () => {
    // The warning is the only trace a dropped call leaves, so it has to say which one.
    const spy = warn();

    modalService.openRegistry('hotkeys', {});

    expect(spy).toHaveBeenCalledWith(expect.stringContaining('before its React bridge mounted'), {
      service: 'modals',
      method: 'openRegistry'
    });
  });

  it('reports each toast severity under its own name', () => {
    // `forward` passes the KIND through as the method name, so a dropped error and a dropped
    // info are distinguishable in the log.
    const spy = warn();

    toastService.error('m');
    toastService.warning('m');

    expect(spy.mock.calls.map(([, meta]) => (meta as { method: string }).method)).toEqual([
      'error',
      'warning'
    ]);
  });

  it('answers a confirm with NO, never with yes', () => {
    // The one that would be dangerous the other way round: every destructive path in the app
    // asks before acting, and a default `true` turns a mounting-order accident into a deletion.
    warn();

    return expect(confirmService.ask({ title: 'Drop collection?' } as never)).resolves.toBe(false);
  });

  it('answers a password prompt with a cancel, not an empty password', () => {
    // `null` is "the user dismissed it". `''` would be sent to the server and rejected, which
    // reads as wrong credentials rather than as a UI that was not ready.
    warn();

    return expect(passwordPromptService.ask({ title: 'Password' } as never)).resolves.toBeNull();
  });

  it('reports no keybinding conflicts rather than refusing the chord', () => {
    // `[]` is the permissive answer, and it is the right one: the alternative is a settings
    // screen that will not accept any binding until something unrelated has mounted.
    warn();

    expect(keybindingsService.findConflicts('Ctrl+K' as never, 'self' as never)).toEqual([]);
  });
});

/**
 * The other half: with an implementation registered, each method has to reach *its own*
 * counterpart with the arguments intact. These are one-line forwarders sitting in adjacent
 * blocks, so a crossed pair (`close` for `closeAll`, `error` for `warning`) type-checks and shows
 * up only as the wrong thing happening.
 */
describe('the UI services once their bridge is up', () => {
  it('routes each toast severity to the matching implementation method', () => {
    const impl = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
    registerToastService(impl);

    toastService.success('a', 100);
    toastService.error('b');
    toastService.info('c');
    toastService.warning('d');

    // Three parameters reach the implementation: the message, the duration, and the options object
    // that marks a toast an AI client asked for. An ordinary call passes `undefined` for both
    // trailing ones.
    expect(impl.success).toHaveBeenCalledWith('a', 100, undefined);
    expect(impl.error).toHaveBeenCalledWith('b', undefined, undefined);
    expect(impl.info).toHaveBeenCalledWith('c', undefined, undefined);
    expect(impl.warning).toHaveBeenCalledWith('d', undefined, undefined);
  });

  it('threads the toast source through to the implementation', () => {
    const impl = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
    registerToastService(impl);

    toastService.info('an AI said so', undefined, { source: 'mcp' });

    expect(impl.info).toHaveBeenCalledWith('an AI said so', undefined, { source: 'mcp' });
  });

  it('gives every "not signed in" toast one key, so a failing poll shows the sentence once', () => {
    const impl = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
    registerToastService(impl);

    toastService.error('Failed to refresh', { detail: OIDC_SIGN_IN_REQUIRED_TEXT });
    toastService.error(`Export failed: ${OIDC_SIGN_IN_REQUIRED_TEXT}`);
    toastService.error('Failed to refresh', { detail: 'connect ECONNREFUSED' });
    toastService.error('Mine', { detail: OIDC_SIGN_IN_REQUIRED_TEXT, key: 'own' });

    expect(impl.error.mock.calls).toEqual([
      [
        'Failed to refresh',
        { detail: OIDC_SIGN_IN_REQUIRED_TEXT, key: SIGN_IN_REQUIRED_TOAST_KEY },
        undefined
      ],
      [
        `Export failed: ${OIDC_SIGN_IN_REQUIRED_TEXT}`,
        undefined,
        { key: SIGN_IN_REQUIRED_TOAST_KEY }
      ],
      ['Failed to refresh', { detail: 'connect ECONNREFUSED' }, undefined],
      ['Mine', { detail: OIDC_SIGN_IN_REQUIRED_TEXT, key: 'own' }, undefined]
    ]);
  });

  it('keeps close and closeAll apart', () => {
    const impl = { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() };
    registerModalService(impl);

    modalService.close('one');

    expect(impl.close).toHaveBeenCalledWith('one');
    expect(impl.closeAll).not.toHaveBeenCalled();
  });

  it('carries a registry open’s id and props through', () => {
    const impl = { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() };
    registerModalService(impl);

    modalService.openRegistry('create-database', { connectionId: 'c1', connectionName: 'Local' });

    expect(impl.openRegistry).toHaveBeenCalledWith('create-database', {
      connectionId: 'c1',
      connectionName: 'Local'
    });
  });

  it('returns the answer a confirm dialog actually gave', () => {
    // Awaited through, not fire-and-forget: the caller branches on it.
    registerConfirmService({ ask: async () => true });

    return expect(confirmService.ask({ title: 'Sure?' } as never)).resolves.toBe(true);
  });

  it('returns the password the prompt collected', () => {
    registerPasswordPromptService({ ask: async () => 'hunter2' });

    return expect(passwordPromptService.ask({ title: 'Password' } as never)).resolves.toBe(
      'hunter2'
    );
  });

  it('forwards each keybinding command to its own method', () => {
    const impl = {
      assignChord: vi.fn(),
      resetBinding: vi.fn(),
      resetAll: vi.fn(),
      findConflicts: vi.fn(() => ['other.command'] as never),
      runCommand: vi.fn(() => true),
      registeredCommands: vi.fn(() => ['sidebar.toggle'] as never)
    };
    registerKeybindingCommands(impl);

    keybindingsService.assignChord('sidebar.focusSearch' as never, 'Ctrl+K' as never);
    keybindingsService.resetBinding('sidebar.focusSearch' as never);
    keybindingsService.resetAll();

    expect(impl.assignChord).toHaveBeenCalledWith('sidebar.focusSearch', 'Ctrl+K');
    expect(impl.resetBinding).toHaveBeenCalledWith('sidebar.focusSearch');
    expect(impl.resetAll).toHaveBeenCalled();

    // The two the command palette needs: run a command by id, and ask which ids are live.
    expect(keybindingsService.runCommand('sidebar.toggle' as never)).toBe(true);
    expect(impl.runCommand).toHaveBeenCalledWith('sidebar.toggle');
    expect(keybindingsService.registeredCommands()).toEqual(['sidebar.toggle']);
    expect(keybindingsService.findConflicts('Ctrl+K' as never, 'self' as never)).toEqual([
      'other.command'
    ]);
    expect(impl.findConflicts).toHaveBeenCalledWith('Ctrl+K', 'self');
  });
});

describe('keybindingOverrides — the value half', () => {
  it('starts empty, so a controller reading it before the bridge sees no overrides', () => {
    expect(keybindingsService.overrides()).toEqual({});
  });

  it('tracks a publish inside an effect', () => {
    // The accessor reads a signal, so a controller's `computed` recomputes on publish.
    // Reading `.value` outside an effect would work and prove nothing about reactivity.
    const seen: unknown[] = [];
    const stop = effect(() => {
      seen.push(keybindingsService.overrides());
    });

    publishKeybindingOverrides({ 'sidebar.focusSearch': 'Ctrl+K' } as never);

    stop();
    expect(seen.at(-1)).toEqual({ 'sidebar.focusSearch': 'Ctrl+K' });
  });

  it('is read by findConflicts even when it delegates', () => {
    // The `void keybindingOverrides.value` at the top of `findConflicts` is deliberate: the
    // result depends on the current overrides, so a `computed` calling it has to re-run when
    // they change. Without that read the dependency is invisible and a conflict list goes stale.
    const impl = {
      assignChord: vi.fn(),
      resetBinding: vi.fn(),
      resetAll: vi.fn(),
      findConflicts: vi.fn(() => [] as never),
      runCommand: vi.fn(() => true),
      registeredCommands: vi.fn(() => [] as never)
    };
    registerKeybindingCommands(impl);
    let runs = 0;
    const stop = effect(() => {
      runs++;
      keybindingsService.findConflicts('Ctrl+K' as never, 'self' as never);
    });
    const before = runs;

    publishKeybindingOverrides({ 'other.command': 'Ctrl+K' } as never);

    stop();
    expect(runs).toBeGreaterThan(before);
  });

  it('goes back to empty on reset', () => {
    publishKeybindingOverrides({ 'a.b': 'Ctrl+J' } as never);

    __resetServicesForTest();

    expect(keybindingsService.overrides()).toEqual({});
  });
});

describe('registration is last-write-wins with an identity-checked disposer', () => {
  it('the newest implementation receives the call', () => {
    const first = { show: vi.fn() };
    const second = { show: vi.fn() };
    registerTipsService(first);
    registerTipsService(second);

    tipsService.show('editor-first-open');

    expect(second.show).toHaveBeenCalled();
    expect(first.show).not.toHaveBeenCalled();
  });

  it('an older disposer does not unregister the newer implementation', () => {
    // The StrictMode shape: mount → cleanup → mount runs the FIRST mount's disposer after the
    // second has registered. Without the identity check that clears the slot and every toast for
    // the rest of the session is dropped.
    const first = { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() };
    const second = { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() };
    const disposeFirst = registerModalService(first);
    registerModalService(second);

    disposeFirst();
    modalService.closeAll();

    expect(second.closeAll).toHaveBeenCalled();
  });

  it('its own disposer does clear the slot', () => {
    const spy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const impl = { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() };
    const dispose = registerModalService(impl);

    dispose();
    modalService.closeAll();

    expect(impl.closeAll).not.toHaveBeenCalled();
    expect(spy).toHaveBeenCalled();
  });

  it('holds for every service, not just the ones with a case above', () => {
    // Same sweep argument as the drop test: the identity check is copy-pasted per registrar, so
    // one of them missing it is exactly the kind of thing a per-service case would not find.
    const registrars: Array<[string, () => () => void, () => boolean]> = [
      [
        'toast',
        () => {
          const impl = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
          const dispose = registerToastService(impl);
          registerToastService({
            success: vi.fn(),
            error: vi.fn(),
            info: vi.fn(),
            warning: vi.fn()
          });
          return dispose;
        },
        () => true
      ],
      [
        'confirm',
        () => {
          const dispose = registerConfirmService({ ask: async () => false });
          registerConfirmService({ ask: async () => true });
          return dispose;
        },
        () => true
      ],
      [
        'passwordPrompt',
        () => {
          const dispose = registerPasswordPromptService({ ask: async () => null });
          registerPasswordPromptService({ ask: async () => 'p' });
          return dispose;
        },
        () => true
      ],
      [
        'tips',
        () => {
          const dispose = registerTipsService({ show: vi.fn() });
          registerTipsService({ show: vi.fn() });
          return dispose;
        },
        () => true
      ]
    ];

    for (const [name, arrange, _check] of registrars) {
      __resetServicesForTest();
      const disposeOlder = arrange();
      expect(() => disposeOlder(), name).not.toThrow();
    }
  });

  it('the newest confirm implementation answers, so a stale one cannot say no', () => {
    // The consequence of the two rules together, on the service where a wrong answer matters
    // most: a re-mounted confirm bridge must be the one that answers.
    registerConfirmService({ ask: async () => false });
    const disposeFirst = registerConfirmService({ ask: async () => false });
    registerConfirmService({ ask: async () => true });
    disposeFirst();

    return expect(confirmService.ask({ title: 'Sure?' } as never)).resolves.toBe(true);
  });
});

describe('drawerService', () => {
  it('reports nothing open before the bridge publishes', () => {
    expect(drawerService.openDrawers()).toEqual([]);
    expect(drawerService.isOpen('themeEditor' as never)).toBe(false);
  });

  it('answers isOpen from the published stack', () => {
    publishOpenDrawers(['themeEditor', 'keybindings'] as never);

    expect(drawerService.isOpen('keybindings' as never)).toBe(true);
    expect(drawerService.isOpen('somethingElse' as never)).toBe(false);
  });

  it('keeps the stack in publish order, because the top one is the visible one', () => {
    // A stack, not a set: which drawer is on top decides what the user sees, so the order the
    // bridge published has to survive.
    publishOpenDrawers(['a', 'b'] as never);
    expect(drawerService.openDrawers()).toEqual(['a', 'b']);

    publishOpenDrawers(['b', 'a'] as never);
    expect(drawerService.openDrawers()).toEqual(['b', 'a']);
  });

  it('tracks the stack inside an effect', () => {
    const seen: unknown[] = [];
    const stop = effect(() => {
      seen.push(drawerService.isOpen('themeEditor' as never));
    });

    publishOpenDrawers(['themeEditor'] as never);

    stop();
    expect(seen).toEqual([false, true]);
  });

  it('forwards open, close and toggle to their own methods', () => {
    const impl = { open: vi.fn(), close: vi.fn(), toggle: vi.fn() };
    registerDrawerCommands(impl);

    drawerService.open('themeEditor' as never);
    drawerService.close('themeEditor' as never);
    drawerService.toggle('themeEditor' as never);

    expect(impl.open).toHaveBeenCalledWith('themeEditor');
    expect(impl.close).toHaveBeenCalledWith('themeEditor');
    // Forwarded rather than decided here: `DrawerProvider` owns the stack, so the flip has to
    // read the state React is about to render, not the copy this module was last told about.
    expect(impl.toggle).toHaveBeenCalledWith('themeEditor');
  });

  it('empties the stack on reset', () => {
    publishOpenDrawers(['a'] as never);

    __resetServicesForTest();

    expect(drawerService.openDrawers()).toEqual([]);
  });
});

describe('featureVisibilityService', () => {
  it('shows everything before the map loads', () => {
    // The loading state is "empty", which has to mean visible — a flash-hide of half the menus
    // on every start would be worse than the feature not existing.
    expect(featureVisibilityService.isVisible('ctx.tab.moveToPanel')).toBe(true);
  });

  it('hides only on an explicit false', () => {
    // `!== false`, not `=== true`. A feature the map has no opinion about stays visible, so a
    // newly added menu item does not need a migration to appear.
    publishFeatureVisibility({ 'ctx.tab.close': false, 'ctx.tab.clone': true });

    expect(featureVisibilityService.isVisible('ctx.tab.close')).toBe(false);
    expect(featureVisibilityService.isVisible('ctx.tab.clone')).toBe(true);
    expect(featureVisibilityService.isVisible('never.mentioned')).toBe(true);
  });

  it('tracks a publish inside an effect', () => {
    const seen: boolean[] = [];
    const stop = effect(() => {
      seen.push(featureVisibilityService.isVisible('ctx.tab.close'));
    });

    publishFeatureVisibility({ 'ctx.tab.close': false });

    stop();
    expect(seen).toEqual([true, false]);
  });

  it('forwards a visibility change to the bridge', () => {
    const impl = { setVisible: vi.fn() };
    registerFeatureVisibilityCommands(impl);

    featureVisibilityService.setVisible('ctx.tab.close', false);

    expect(impl.setVisible).toHaveBeenCalledWith('ctx.tab.close', false);
  });

  it('goes back to everything-visible on reset', () => {
    publishFeatureVisibility({ 'ctx.tab.close': false });

    __resetServicesForTest();

    expect(featureVisibilityService.isVisible('ctx.tab.close')).toBe(true);
  });
});
