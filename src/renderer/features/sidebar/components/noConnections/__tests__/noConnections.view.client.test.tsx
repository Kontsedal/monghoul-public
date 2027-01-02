import type { NoConnectionsController } from '@renderer/features/sidebar/components/noConnections/noConnections.view.types';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface ButtonProbeProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant: string;
  size: string;
}

const mocks = vi.hoisted(() => ({
  isMac: false
}));

vi.mock('@renderer/utils/platform', () => ({
  isMac: () => mocks.isMac
}));

vi.mock('@renderer/primitives/form/button', () => ({
  Button: ({ variant, size, ...props }: ButtonProbeProps) =>
    React.createElement('button', {
      ...props,
      'data-size': size,
      'data-variant': variant
    })
}));

function makeController(overrides: Partial<NoConnectionsController> = {}): NoConnectionsController {
  return {
    onAddConnection: vi.fn(),
    onOpenSettings: vi.fn(),
    ...overrides
  };
}

beforeEach(() => {
  vi.resetModules();
  mocks.isMac = false;
});

describe('NoConnectionsView', () => {
  it('renders the empty state and delegates both actions', async () => {
    const { NoConnectionsView } = await import(
      '@renderer/features/sidebar/components/noConnections/noConnections.view'
    );
    const controller = makeController();
    render(<NoConnectionsView controller={controller} />);

    expect(screen.getByRole('heading', { name: 'No Connections Yet' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'Add a MongoDB, PostgreSQL, ClickHouse, SQLite or Redis connection to start exploring.'
      )
    ).toBeVisible();

    const addConnection = screen.getByTestId('empty-state-add-connection-btn');
    expect(addConnection).toHaveTextContent('Add Connection');
    expect(addConnection).toHaveTextContent('Ctrl+N');
    expect(addConnection).toHaveAttribute('data-size', 'md');
    expect(addConnection).toHaveAttribute('data-variant', 'primary');
    fireEvent.click(addConnection);
    expect(controller.onAddConnection).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(controller.onOpenSettings).toHaveBeenCalledOnce();
  });

  /** The preferences live in Settings, so the card offers none of them. */
  it('offers no preference', async () => {
    const { NoConnectionsView } = await import(
      '@renderer/features/sidebar/components/noConnections/noConnections.view'
    );
    render(<NoConnectionsView controller={makeController()} />);

    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('shows the macOS shortcut', async () => {
    mocks.isMac = true;
    const { NoConnectionsView } = await import(
      '@renderer/features/sidebar/components/noConnections/noConnections.view'
    );
    render(<NoConnectionsView controller={makeController()} />);

    expect(screen.getByTestId('empty-state-add-connection-btn')).toHaveTextContent('⌘N');
  });
});
