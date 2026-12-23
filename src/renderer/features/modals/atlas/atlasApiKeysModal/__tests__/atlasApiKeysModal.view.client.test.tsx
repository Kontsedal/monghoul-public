import type { AtlasApiKeysController } from '@renderer/features/modals/atlas/atlasApiKeysModal/atlasApiKeysModal.types';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ title, size, children }: { title: string; size: string; children: React.ReactNode }) =>
    React.createElement(
      'section',
      { 'data-testid': 'modal', 'data-title': title, 'data-size': size },
      children
    )
}));

import { AtlasApiKeysView } from '@renderer/features/modals/atlas/atlasApiKeysModal/atlasApiKeysModal.view';

function makeController(overrides: Partial<AtlasApiKeysController> = {}): AtlasApiKeysController {
  return {
    connectionName: 'Atlas production',
    modalId: 'atlas-keys',
    closeModal: vi.fn(),
    configured: false,
    existingProjectId: undefined,
    existingClusterName: undefined,
    existingAuthType: undefined,
    existingSecretExpiresAt: undefined,
    secretExpiresInDays: null,
    authType: 'api-key',
    setAuthType: vi.fn(),
    publicKey: '',
    setPublicKey: vi.fn(),
    privateKey: '',
    setPrivateKey: vi.fn(),
    clientId: '',
    setClientId: vi.fn(),
    clientSecret: '',
    setClientSecret: vi.fn(),
    revealPrivate: false,
    setRevealPrivate: vi.fn(),
    projectId: '',
    setProjectId: vi.fn(),
    detected: null,
    autoDetect: vi.fn(async () => {}),
    submit: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    canSubmit: false,
    isPending: false,
    ...overrides
  };
}

describe('AtlasApiKeysView', () => {
  it('renders its empty form, forwards field edits, and keeps unavailable actions disabled', () => {
    const controller = makeController();
    const { container } = render(<AtlasApiKeysView c={controller} />);

    expect(screen.getByTestId('modal')).toHaveAttribute('data-title', 'Connect Atlas Credentials');
    expect(screen.getByText('Atlas production')).toBeInTheDocument();
    expect(screen.getByText('Atlas')).toBeInTheDocument();

    const inputs = container.querySelectorAll('input');
    expect(inputs).toHaveLength(3);
    expect(screen.getByTestId('atlas-credential-secret')).toHaveAttribute('type', 'password');
    fireEvent.change(screen.getByTestId('atlas-credential-id'), { target: { value: 'public' } });
    fireEvent.change(screen.getByTestId('atlas-credential-secret'), {
      target: { value: 'private' }
    });
    fireEvent.change(inputs[2]!, { target: { value: 'project' } });
    expect(controller.setPublicKey).toHaveBeenCalledWith('public');
    expect(controller.setPrivateKey).toHaveBeenCalledWith('private');
    expect(controller.setProjectId).toHaveBeenCalledWith('project');
    // The API-key arm is the default, so the service-account setters must be untouched.
    expect(controller.setClientId).not.toHaveBeenCalled();
    expect(controller.setClientSecret).not.toHaveBeenCalled();

    expect(screen.getByRole('button', { name: 'Auto-detect' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Disconnect' })).not.toBeInTheDocument();
  });

  it('toggles private-key visibility and closes the owning modal', () => {
    const controller = makeController();
    const { rerender } = render(<AtlasApiKeysView c={controller} />);

    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(controller.setRevealPrivate).toHaveBeenCalledWith(true);

    const revealed = makeController({ revealPrivate: true });
    rerender(<AtlasApiKeysView c={revealed} />);
    expect(screen.getByTestId('atlas-credential-secret')).toHaveAttribute('type', 'text');
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(revealed.setRevealPrivate).toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(revealed.closeModal).toHaveBeenCalledWith('atlas-keys');
  });

  it('shows configured and detected details and forwards all available actions', () => {
    const controller = makeController({
      configured: true,
      existingClusterName: 'Cluster0',
      existingProjectId: 'project-existing',
      publicKey: 'public',
      privateKey: 'private',
      canSubmit: true,
      detected: {
        projectId: 'project-detected',
        projectName: 'Payments',
        clusterName: 'Cluster1'
      }
    });
    render(<AtlasApiKeysView c={controller} />);

    // Anchored on the separator: "API key" also appears in the instructions AlertBox's title.
    expect(screen.getByText(/API key · cluster/)).toHaveTextContent(
      'API key · cluster Cluster0 · project project-existing.'
    );
    expect(screen.getByText(/Detected:/)).toHaveTextContent('Detected: Payments · Cluster1');

    fireEvent.click(screen.getByRole('button', { name: 'Auto-detect' }));
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(controller.autoDetect).toHaveBeenCalledTimes(1);
    expect(controller.disconnect).toHaveBeenCalledTimes(1);
    expect(controller.submit).toHaveBeenCalledTimes(1);
  });

  it('uses fallback configured and detected labels and locks the footer while pending', () => {
    const controller = makeController({
      connectionName: undefined,
      configured: true,
      detected: { projectId: 'project-only' },
      canSubmit: true,
      isPending: true
    });
    render(<AtlasApiKeysView c={controller} />);

    expect(screen.getByText('Connection')).toBeInTheDocument();
    // No cluster and no project — the kind is all the banner can say.
    expect(screen.getByText(/^API key\./)).toBeInTheDocument();
    expect(screen.getByText(/Detected:/)).toHaveTextContent('Detected: project-only');
    expect(screen.getByRole('button', { name: 'Auto-detect' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('switches to the service-account fields, and edits reach the other pair', () => {
    // One selector, two field pairs. The pair that is NOT shown must be untouched by an edit —
    // a single relabelled pair would have sent a half-typed client ID as a public key.
    const controller = makeController({ authType: 'service-account' });
    render(<AtlasApiKeysView c={controller} />);

    expect(screen.getByText('Client ID')).toBeInTheDocument();
    expect(screen.getByText('Client secret')).toBeInTheDocument();
    expect(screen.queryByText('Public key')).not.toBeInTheDocument();
    expect(screen.getByText('Create a service account')).toBeInTheDocument();
    expect(screen.queryByText('Create a Project API key')).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId('atlas-credential-id'), { target: { value: 'sa-id' } });
    fireEvent.change(screen.getByTestId('atlas-credential-secret'), {
      target: { value: 'sa-secret' }
    });
    expect(controller.setClientId).toHaveBeenCalledWith('sa-id');
    expect(controller.setClientSecret).toHaveBeenCalledWith('sa-secret');
    expect(controller.setPublicKey).not.toHaveBeenCalled();
    expect(controller.setPrivateKey).not.toHaveBeenCalled();
  });

  it('forwards a credential-type change', () => {
    // `Select` is the shared combobox, not a native <select>: open the listbox, then pick the
    // option by its label. `fireEvent.change` on it silently does nothing (no value setter).
    const controller = makeController();
    render(<AtlasApiKeysView c={controller} />);

    fireEvent.click(screen.getByRole('combobox', { name: 'Credential type' }));
    fireEvent.click(screen.getByRole('option', { name: 'Service account (client ID / secret)' }));
    expect(controller.setAuthType).toHaveBeenCalledWith('service-account');
  });

  it('shows the stored kind in the configured banner', () => {
    const controller = makeController({
      configured: true,
      existingAuthType: 'service-account',
      existingClusterName: 'Cluster0'
    });
    render(<AtlasApiKeysView c={controller} />);
    expect(screen.getByText(/Service account/)).toHaveTextContent(
      'Service account · cluster Cluster0.'
    );
  });

  it.each([
    [90, 'info', /Expires in 90 days/],
    [30, 'warning', /Expires in 30 days/],
    [1, 'warning', /Expires in 1 day \(/],
    [-3, 'warning', /expired 3 days ago/],
    [-1, 'warning', /expired 1 day ago/]
  ])('warns about a secret expiring in %s days', (days, _variant, pattern) => {
    // The boundary matters: 30 is INSIDE the warning window, and the singular/plural and the
    // already-expired wording are three different sentences from one number.
    const controller = makeController({
      configured: true,
      existingAuthType: 'service-account',
      existingSecretExpiresAt: '2026-11-18T00:00:00.000Z',
      secretExpiresInDays: days
    });
    render(<AtlasApiKeysView c={controller} />);
    expect(screen.getByText(pattern)).toBeInTheDocument();
  });

  it('says nothing about expiry for an API key, or before the config loads', () => {
    // `secretExpiresInDays` is null in both cases, and a banner about a date nobody knows would
    // be worse than silence.
    const apiKey = makeController({ configured: true, existingAuthType: 'api-key' });
    const { rerender } = render(<AtlasApiKeysView c={apiKey} />);
    expect(screen.queryByText(/Expires in/)).not.toBeInTheDocument();
    expect(screen.queryByText(/expired/)).not.toBeInTheDocument();

    // Configured is false until the query resolves; an expiry from a stale render must not show.
    rerender(
      <AtlasApiKeysView c={makeController({ configured: false, secretExpiresInDays: 3 })} />
    );
    expect(screen.queryByText(/Expires in/)).not.toBeInTheDocument();
  });
});
