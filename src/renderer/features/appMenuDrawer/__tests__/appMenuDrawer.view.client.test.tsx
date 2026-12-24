import { DrawerProvider, useDrawer } from '@renderer/contexts/drawerContext';
import type { AppMenuDrawerController } from '@renderer/features/appMenuDrawer/appMenuDrawer.types';
import { AppMenuDrawerView } from '@renderer/features/appMenuDrawer/appMenuDrawer.view';
import { PREFERENCE_COPY } from '@renderer/workspace/settings/preferenceCopy';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';

function OpenAppMenu(): null {
  const { openDrawer } = useDrawer();
  useEffect(() => {
    openDrawer('app-menu');
  }, [openDrawer]);
  return null;
}

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <DrawerProvider>
      <OpenAppMenu />
      {children}
    </DrawerProvider>
  );
}

function makeController(overrides: Partial<AppMenuDrawerController> = {}): AppMenuDrawerController {
  return {
    version: '1.8.2',
    secretsProtection: 'keychain',
    rememberPasswords: null,
    onRememberPasswordsChange: vi.fn(),
    updatesFromStore: false,
    updateCheckStatus: 'idle',
    foundVersion: null,
    updateButtonLabel: 'Check for Updates',
    updateStatusLabel: '',
    updateButtonColor: undefined,
    onCheckForUpdates: vi.fn(),
    onInstallUpdate: vi.fn(),
    telemetryEnabled: true,
    onToggleTelemetry: vi.fn(),
    tipsEnabled: true,
    onToggleTips: vi.fn(),
    scanOffersEnabled: true,
    onToggleScanOffers: vi.fn(),
    autoUpdateEnabled: true,
    onToggleAutoUpdate: vi.fn(),
    autoSchemaEnabled: true,
    onToggleAutoSchema: vi.fn(),
    schemaSampleSize: 100,
    onSchemaSampleSizeChange: vi.fn(),
    dateDisplayFormat: 'iso',
    onDateDisplayFormatChange: vi.fn(),
    onOpenGitHub: vi.fn(),
    onOpenFeedback: vi.fn(),
    isFeatureVisible: vi.fn(() => true),
    setFeatureVisible: vi.fn(),
    canHideFeature: vi.fn(() => true),
    interfaceEngine: 'all' as const,
    setInterfaceEngine: vi.fn(),
    activeTab: 'general',
    setActiveTab: vi.fn(),
    ...overrides
  };
}

function renderView(controller: AppMenuDrawerController) {
  return render(<AppMenuDrawerView controller={controller} />, { wrapper: Wrapper });
}

describe('AppMenuDrawerView', () => {
  /**
   * First run names its one setting from the same table (`noConnections.view.client.test.tsx`), so a
   * setting has one name on both screens: a word typed into this view fails here.
   */
  it('names each setting with the shared wording, as first run does', () => {
    renderView(makeController());
    for (const setting of ['telemetry', 'tips', 'autoUpdate', 'autoSchema'] as const) {
      expect(
        screen.getByRole('checkbox', { name: new RegExp(PREFERENCE_COPY[setting].label) })
      ).toBeInTheDocument();
    }
    expect(
      screen.getByRole('combobox', { name: PREFERENCE_COPY.schemaSampleSize.label })
    ).toBeInTheDocument();
  });

  it('greys out Offer to scan databases while tips are off', () => {
    renderView(makeController({ tipsEnabled: false }));
    expect(screen.getByRole('checkbox', { name: /Offer to scan databases/ })).toBeDisabled();
  });

  it('renders general preferences and delegates their user actions', () => {
    const controller = makeController();
    renderView(controller);

    expect(screen.getByRole('region', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByText('Version 1.8.2')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Check for Updates' }));
    fireEvent.click(screen.getByRole('button', { name: 'GitHub' }));
    fireEvent.click(screen.getByRole('button', { name: 'Leave a review' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Anonymous usage analytics/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Show contextual tips/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Offer to scan databases/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Automatic updates/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Auto schema analysis' }));

    expect(controller.onCheckForUpdates).toHaveBeenCalledOnce();
    expect(controller.onOpenGitHub).toHaveBeenCalledOnce();
    expect(controller.onOpenFeedback).toHaveBeenCalledOnce();
    expect(controller.onToggleTelemetry).toHaveBeenCalledOnce();
    expect(controller.onToggleTips).toHaveBeenCalledOnce();
    expect(controller.onToggleScanOffers).toHaveBeenCalledOnce();
    expect(controller.onToggleAutoUpdate).toHaveBeenCalledOnce();
    expect(controller.onToggleAutoSchema).toHaveBeenCalledOnce();

    const sampleSize = screen.getByRole('combobox', { name: 'Schema sample size' });
    const dateFormat = screen.getByRole('combobox', { name: 'Date display format' });
    fireEvent.click(sampleSize);
    fireEvent.click(screen.getByText('500'));
    fireEvent.click(dateFormat);
    fireEvent.click(screen.getByText('Local'));

    expect(controller.onSchemaSampleSizeChange).toHaveBeenCalledWith(500);
    expect(controller.onDateDisplayFormatChange).toHaveBeenCalledWith('local');
  });

  it('a store build shows no update row and no automatic updates switch (2.1.0)', () => {
    renderView(makeController({ updatesFromStore: true }));

    expect(screen.getByText('Version 1.8.2')).toBeInTheDocument();
    expect(screen.queryByTestId('app-menu-update-row')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check for Updates' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /Automatic updates/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'GitHub' })).toBeInTheDocument();
  });

  it('installs an available update instead of checking again', () => {
    const controller = makeController({
      updateCheckStatus: 'available',
      updateButtonLabel: 'Install 1.9.0',
      updateButtonColor: 'var(--color-success)'
    });
    renderView(controller);

    const install = screen.getByRole('button', { name: 'Install 1.9.0' });
    fireEvent.click(install);

    expect(controller.onInstallUpdate).toHaveBeenCalledOnce();
    expect(controller.onCheckForUpdates).not.toHaveBeenCalled();
  });

  it('disables the update action and shows progress while checking', () => {
    renderView(makeController({ updateCheckStatus: 'checking', updateButtonLabel: 'Checking...' }));

    const checking = screen.getByRole('button', { name: 'Checking...' });
    expect(checking).toBeDisabled();
    expect(checking.querySelector('svg')).toHaveClass('animate-spin');
    expect(checking).toHaveStyle({ opacity: '0.6', cursor: 'wait' });
    // A disabled control keeps the divider edge, as `Button` does.
    expect(checking.style.borderColor).toBe('var(--color-border)');
  });

  /*
   * The fill is near-invisible, so the edge is the whole button. The control token is solved per
   * theme, where the divider token measures only 1.23-2.46:1 against the fill.
   */
  it('draws the update action on the control edge token while it can be pressed', () => {
    renderView(makeController());
    expect(screen.getByRole('button', { name: 'Check for Updates' }).style.borderColor).toBe(
      'var(--color-border-control)'
    );
  });

  /*
   * The support block is copied by seven quick clicks on the footer's version only. The About block
   * shows the version and no copy button.
   */
  it('shows no Copy support details button in the About block', () => {
    renderView(makeController());

    expect(screen.queryByRole('button', { name: /support details/i })).toBeNull();
  });

  it('delegates tab selection and renders only the active tab content', () => {
    const setActiveTab = vi.fn();
    const { rerender } = renderView(makeController({ setActiveTab }));

    fireEvent.click(screen.getByRole('tab', { name: 'Interface' }));
    expect(setActiveTab).toHaveBeenCalledWith('interface');

    rerender(
      <AppMenuDrawerView controller={makeController({ activeTab: 'interface', setActiveTab })} />
    );

    expect(screen.queryByText('Version 1.8.2')).not.toBeInTheDocument();
    expect(screen.getByText(/Hide parts of the UI/)).toBeInTheDocument();
    expect(screen.getByTestId('feature-toggle-result.view.tree')).toBeInTheDocument();
  });

  it('offers Remember passwords on a device with no credential store, and only there', () => {
    const onRememberPasswordsChange = vi.fn();
    const { rerender } = renderView(
      makeController({
        secretsProtection: 'device',
        rememberPasswords: 'session',
        onRememberPasswordsChange
      })
    );
    const group = screen.getByRole('radiogroup', { name: 'Remember passwords' });
    expect(group).toBeInTheDocument();
    expect(screen.getByText(/asked for again after you quit/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'With reduced protection' }));
    expect(onRememberPasswordsChange).toHaveBeenCalledWith('stored');

    rerender(<AppMenuDrawerView controller={makeController()} />);
    expect(screen.queryByRole('radiogroup', { name: 'Remember passwords' })).toBeNull();
  });
});
