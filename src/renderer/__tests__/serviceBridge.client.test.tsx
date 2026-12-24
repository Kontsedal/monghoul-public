import { ServiceBridge } from '@renderer/serviceBridge';
import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Every service entry point, each returning its own disposer so unmount is observable. */
const SERVICE_FNS = [
  'publishCurrentTheme',
  'publishFeatureVisibility',
  'publishKeybindingOverrides',
  'publishOpenDrawers',
  'publishThemeIsLoading',
  'publishThemeList',
  'registerConfirmService',
  'registerPasswordPromptService',
  'registerDrawerCommands',
  'registerFeatureVisibilityCommands',
  'registerKeybindingCommands',
  'registerModalService',
  'registerThemeCommands',
  'registerTipsService',
  'registerToastService'
] as const;

type ServiceFn = (typeof SERVICE_FNS)[number];

const mocks = vi.hoisted(() => {
  const services = {} as Record<string, ReturnType<typeof vi.fn>>;
  const disposers = {} as Record<string, ReturnType<typeof vi.fn>>;
  for (const name of [
    'publishCurrentTheme',
    'publishFeatureVisibility',
    'publishKeybindingOverrides',
    'publishOpenDrawers',
    'publishThemeIsLoading',
    'publishThemeList',
    'registerConfirmService',
    'registerPasswordPromptService',
    'registerDrawerCommands',
    'registerFeatureVisibilityCommands',
    'registerKeybindingCommands',
    'registerModalService',
    'registerThemeCommands',
    'registerTipsService',
    'registerToastService'
  ]) {
    disposers[name] = vi.fn();
    services[name] = vi.fn(() => disposers[name]!);
  }
  return {
    services,
    disposers,
    ctx: {
      toast: { error: vi.fn() },
      openModal: vi.fn(),
      closeModal: vi.fn(),
      closeAllModals: vi.fn(),
      confirm: vi.fn(async () => true),
      askPassword: vi.fn(async () => 's3cret'),
      showTip: vi.fn(),
      offerTip: vi.fn(() => false),
      keybindings: {
        overrides: { 'query.run': 'mod+Enter' } as Record<string, string>,
        assignChord: vi.fn(),
        resetBinding: vi.fn(),
        resetAll: vi.fn(),
        findConflicts: vi.fn()
      },
      openDrawers: ['app-menu'] as string[],
      openDrawer: vi.fn(),
      closeDrawer: vi.fn(),
      toggleDrawer: vi.fn(),
      visibility: { 'footer.logs': false } as Record<string, boolean>,
      setFeatureVisible: vi.fn(),
      currentTheme: { id: 'midnight-ocean' } as Record<string, unknown>,
      themeList: [{ id: 'midnight-ocean' }] as Array<Record<string, unknown>>,
      themeIsLoading: false,
      setActiveTheme: vi.fn(),
      refreshThemes: vi.fn(),
      previewTheme: vi.fn()
    }
  };
});

vi.mock('@renderer/platform/services', () => mocks.services);
vi.mock('@renderer/components/toast', () => ({ useToast: () => mocks.ctx.toast }));
vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  useModals: () => ({
    openModal: mocks.ctx.openModal,
    closeModal: mocks.ctx.closeModal,
    closeAllModals: mocks.ctx.closeAllModals
  })
}));
vi.mock('@renderer/features/modals/prompts/confirmModal', () => ({
  useConfirm: () => mocks.ctx.confirm
}));
vi.mock('@renderer/features/modals/prompts/passwordPrompt', () => ({
  usePasswordPrompt: () => mocks.ctx.askPassword
}));
vi.mock('@renderer/features/tips', () => ({
  useShowTip: () => mocks.ctx.showTip,
  useOfferTip: () => mocks.ctx.offerTip
}));
vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useKeybindings: () => mocks.ctx.keybindings
}));
vi.mock('@renderer/contexts/drawerContext', () => ({
  useDrawer: () => ({
    openDrawers: mocks.ctx.openDrawers,
    openDrawer: mocks.ctx.openDrawer,
    closeDrawer: mocks.ctx.closeDrawer,
    toggleDrawer: mocks.ctx.toggleDrawer
  })
}));
vi.mock('@renderer/featureVisibility/featureVisibilityContext', () => ({
  useFeatureVisibility: () => ({
    visibility: mocks.ctx.visibility,
    setVisible: mocks.ctx.setFeatureVisible
  })
}));
vi.mock('@renderer/theme/context', () => ({
  useTheme: () => ({
    currentTheme: mocks.ctx.currentTheme,
    themes: mocks.ctx.themeList,
    isLoading: mocks.ctx.themeIsLoading,
    setActiveTheme: mocks.ctx.setActiveTheme,
    refreshThemes: mocks.ctx.refreshThemes,
    previewTheme: mocks.ctx.previewTheme
  })
}));

const svc = (name: ServiceFn) => mocks.services[name]!;
const callsOf = (name: ServiceFn) => svc(name).mock.calls.length;
/** Call counts for every service, so a rerender's effect can be compared against them. */
const snapshot = () => new Map(SERVICE_FNS.map((n) => [n, callsOf(n)] as const));

describe('ServiceBridge', () => {
  beforeEach(() => {
    for (const name of SERVICE_FNS) {
      svc(name).mockClear();
      mocks.disposers[name]!.mockClear();
    }
    vi.clearAllMocks();
    for (const name of SERVICE_FNS) svc(name).mockReturnValue(mocks.disposers[name]!);
  });

  it('renders nothing', () => {
    const { container } = render(<ServiceBridge />);
    expect(container).toBeEmptyDOMElement();
  });

  it('wires up every service exactly once on mount', () => {
    render(<ServiceBridge />);

    for (const name of SERVICE_FNS) {
      expect(svc(name), `${name} should have been called`).toHaveBeenCalledTimes(1);
    }
  });

  it('publishes the live values the controllers read', () => {
    render(<ServiceBridge />);

    expect(svc('publishCurrentTheme')).toHaveBeenCalledWith(mocks.ctx.currentTheme);
    expect(svc('publishThemeList')).toHaveBeenCalledWith(mocks.ctx.themeList);
    expect(svc('publishThemeIsLoading')).toHaveBeenCalledWith(false);
    expect(svc('publishOpenDrawers')).toHaveBeenCalledWith(mocks.ctx.openDrawers);
    expect(svc('publishFeatureVisibility')).toHaveBeenCalledWith(mocks.ctx.visibility);
    expect(svc('publishKeybindingOverrides')).toHaveBeenCalledWith(mocks.ctx.keybindings.overrides);
  });

  it('registers the toast implementation as given', () => {
    render(<ServiceBridge />);
    expect(svc('registerToastService')).toHaveBeenCalledWith(mocks.ctx.toast);
  });

  it('gives controllers a modal service that drops the closer', () => {
    render(<ServiceBridge />);

    const service = svc('registerModalService').mock.calls[0]![0] as {
      close: (id: string) => void;
      closeAll: () => void;
      openRegistry: (id: string, props: Record<string, unknown>) => unknown;
    };

    // A close and a close of all reach the stack, each through its own method.
    service.close('logs');
    expect(mocks.ctx.closeModal).toHaveBeenCalledWith('logs');
    expect(mocks.ctx.closeAllModals).not.toHaveBeenCalled();
    service.closeAll();
    expect(mocks.ctx.closeAllModals).toHaveBeenCalledTimes(1);
    expect(mocks.ctx.closeModal).toHaveBeenCalledTimes(1);

    // The registry overload's closer is deliberately not passed on. A withdraw comes back instead,
    // and it turns the open's `live` off.
    const closer = vi.fn();
    mocks.ctx.openModal.mockReturnValue(closer);
    const withdraw = service.openRegistry('logs', { initialLogId: 'l1' }) as () => void;
    expect(mocks.ctx.openModal).toHaveBeenCalledWith(
      'logs',
      { initialLogId: 'l1' },
      { live: expect.any(Function) }
    );
    const { live } = mocks.ctx.openModal.mock.calls[0]![2] as { live: () => boolean };
    expect(live()).toBe(true);
    withdraw();
    expect(live()).toBe(false);
    expect(closer).not.toHaveBeenCalled();
  });

  it('narrows confirm to something a controller can call without JSX', async () => {
    render(<ServiceBridge />);

    const service = svc('registerConfirmService').mock.calls[0]![0] as {
      ask: (options: unknown) => Promise<boolean>;
    };
    const options = { title: 'Delete?', message: 'This cannot be undone' };
    await expect(service.ask(options)).resolves.toBe(true);
    expect(mocks.ctx.confirm).toHaveBeenCalledWith(options);
  });

  it('narrows the password prompt the same way, and keeps its null', async () => {
    render(<ServiceBridge />);

    const service = svc('registerPasswordPromptService').mock.calls[0]![0] as {
      ask: (options: unknown) => Promise<string | null>;
    };
    const options = { message: '"Local" does not store its password.' };
    await expect(service.ask(options)).resolves.toBe('s3cret');
    expect(mocks.ctx.askPassword).toHaveBeenCalledWith(options);

    // `null` has to survive the trip: the sidebar's retry loop reads it as "the user backed out"
    // and anything else — `undefined`, `''` — as a password to try.
    mocks.ctx.askPassword.mockResolvedValueOnce(null as never);
    await expect(service.ask(options)).resolves.toBe(null);
  });

  it('forwards a tip request to the provider that owns the gates', () => {
    render(<ServiceBridge />);

    const service = svc('registerTipsService').mock.calls[0]![0] as { show: unknown };
    expect(service.show).toBe(mocks.ctx.showTip);
  });

  it('registers the four keybinding writes off the hook', () => {
    render(<ServiceBridge />);

    expect(svc('registerKeybindingCommands')).toHaveBeenCalledWith({
      assignChord: mocks.ctx.keybindings.assignChord,
      resetBinding: mocks.ctx.keybindings.resetBinding,
      resetAll: mocks.ctx.keybindings.resetAll,
      findConflicts: mocks.ctx.keybindings.findConflicts
    });
  });

  it('registers the drawer and feature-visibility commands', () => {
    render(<ServiceBridge />);

    expect(svc('registerDrawerCommands')).toHaveBeenCalledWith({
      open: mocks.ctx.openDrawer,
      close: mocks.ctx.closeDrawer,
      toggle: mocks.ctx.toggleDrawer
    });
    expect(svc('registerFeatureVisibilityCommands')).toHaveBeenCalledWith({
      setVisible: mocks.ctx.setFeatureVisible
    });
    expect(svc('registerThemeCommands')).toHaveBeenCalledWith({
      setActiveTheme: mocks.ctx.setActiveTheme,
      refreshThemes: mocks.ctx.refreshThemes,
      previewTheme: mocks.ctx.previewTheme
    });
  });

  it('disposes every registration on unmount', () => {
    const { unmount } = render(<ServiceBridge />);
    unmount();

    for (const name of SERVICE_FNS) {
      expect(mocks.disposers[name], `${name}'s disposer should have run`).toHaveBeenCalledTimes(1);
    }
  });

  it('republishes only the value that moved', () => {
    const { rerender } = render(<ServiceBridge />);
    const before = snapshot();

    // A preview keystroke moves the current theme and nothing else.
    mocks.ctx.currentTheme = { id: 'arctic-light' };
    rerender(<ServiceBridge />);

    expect(callsOf('publishCurrentTheme')).toBe(before.get('publishCurrentTheme')! + 1);
    expect(svc('publishCurrentTheme')).toHaveBeenLastCalledWith({ id: 'arctic-light' });
    expect(callsOf('publishThemeList')).toBe(before.get('publishThemeList'));
    expect(callsOf('publishThemeIsLoading')).toBe(before.get('publishThemeIsLoading'));
    expect(callsOf('publishOpenDrawers')).toBe(before.get('publishOpenDrawers'));
  });

  it('republishes nothing at all when a render changes none of its inputs', () => {
    const { rerender } = render(<ServiceBridge />);
    const before = snapshot();

    rerender(<ServiceBridge />);

    for (const name of SERVICE_FNS) {
      expect(callsOf(name), `${name} should not have re-registered`).toBe(before.get(name));
    }
  });

  it('disposes the previous registration before installing the replacement', () => {
    const { rerender } = render(<ServiceBridge />);
    expect(mocks.disposers['publishOpenDrawers']).not.toHaveBeenCalled();

    mocks.ctx.openDrawers = ['app-menu', 'theme-editor'];
    rerender(<ServiceBridge />);

    expect(mocks.disposers['publishOpenDrawers']).toHaveBeenCalledTimes(1);
    expect(svc('publishOpenDrawers')).toHaveBeenLastCalledWith(['app-menu', 'theme-editor']);
  });

  it('re-registers the theme commands whenever their identities move', () => {
    const { rerender } = render(<ServiceBridge />);
    const before = callsOf('registerThemeCommands');

    // The provider rebuilds these callbacks over new query objects on each of its renders.
    mocks.ctx.setActiveTheme = vi.fn();
    rerender(<ServiceBridge />);

    expect(callsOf('registerThemeCommands')).toBe(before + 1);
    expect(mocks.disposers['registerThemeCommands']).toHaveBeenCalledTimes(1);
  });
});
