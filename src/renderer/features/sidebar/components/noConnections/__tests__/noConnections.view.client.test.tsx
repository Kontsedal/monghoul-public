import type { NoConnectionsController } from '@renderer/features/sidebar/components/noConnections/noConnections.view.types';
import { PREFERENCE_COPY } from '@renderer/workspace/settings/preferenceCopy';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface ButtonProbeProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant: string;
  size: string;
}

interface SelectProbeProps {
  'aria-label': string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
  selectSize: string;
  disableFocusRing: boolean;
}

const mocks = vi.hoisted(() => ({
  isMac: false,
  select: null as SelectProbeProps | null
}));

vi.mock('@renderer/utils/platform', () => ({
  isMac: () => mocks.isMac
}));

vi.mock('@renderer/components/infoTip', () => ({
  InfoTip: ({ text }: { text: string }) =>
    React.createElement('span', { 'aria-hidden': true, title: text })
}));

vi.mock('@renderer/primitives/form/button', () => ({
  Button: ({ variant, size, ...props }: ButtonProbeProps) =>
    React.createElement('button', {
      ...props,
      'data-size': size,
      'data-variant': variant
    })
}));

vi.mock('@renderer/primitives/form/select', () => ({
  Select: (props: SelectProbeProps) => {
    mocks.select = props;
    return React.createElement(
      'select',
      {
        'aria-label': props['aria-label'],
        value: props.value,
        onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
          props.onChange(event.target.value)
      },
      props.options.map((option) =>
        React.createElement('option', { key: option.value, value: option.value }, option.label)
      )
    );
  }
}));

function makeController(overrides: Partial<NoConnectionsController> = {}): NoConnectionsController {
  return {
    telemetry: { checked: true, onToggle: vi.fn() },
    onAddConnection: vi.fn(),
    onOpenSettings: vi.fn(),
    ...overrides
  };
}

/**
 * The consent checkbox, by label. The name is a regex because `Checkbox` puts the label and the
 * description in one `<label>`, so the accessible name is both sentences joined.
 */
const consentBox = () =>
  screen.getByRole('checkbox', { name: new RegExp(PREFERENCE_COPY.telemetry.label) });

beforeEach(() => {
  vi.resetModules();
  mocks.isMac = false;
  mocks.select = null;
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

    const analytics = consentBox();
    expect(analytics).toBeChecked();
    fireEvent.click(analytics);
    expect(controller.telemetry.onToggle).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(controller.onOpenSettings).toHaveBeenCalledOnce();
  });

  /**
   * Consent only: the four preferences that are not a privacy choice live in Settings. Asserted as
   * absences, which a screenshot of the card cannot tell from a rendering failure.
   */
  it('asks for consent and nothing else', async () => {
    const { NoConnectionsView } = await import(
      '@renderer/features/sidebar/components/noConnections/noConnections.view'
    );
    render(<NoConnectionsView controller={makeController()} />);

    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    for (const gone of [
      PREFERENCE_COPY.tips.label,
      PREFERENCE_COPY.autoUpdate.label,
      PREFERENCE_COPY.autoSchema.label,
      PREFERENCE_COPY.schemaSampleSize.label
    ]) {
      expect(screen.queryByText(gone)).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  /**
   * The privacy sentence is shown, not tucked into a tooltip. `getAllByTitle` finding nothing is
   * the assertion: no InfoTip survives on this card.
   */
  it('shows the telemetry explanation in full rather than on hover', async () => {
    const { NoConnectionsView } = await import(
      '@renderer/features/sidebar/components/noConnections/noConnections.view'
    );
    render(<NoConnectionsView controller={makeController()} />);

    expect(screen.getByText(PREFERENCE_COPY.telemetry.description)).toBeVisible();
    expect(screen.queryAllByTitle(/./)).toHaveLength(0);
  });

  it('reflects the value it is given and shows the macOS shortcut', async () => {
    mocks.isMac = true;
    const { NoConnectionsView } = await import(
      '@renderer/features/sidebar/components/noConnections/noConnections.view'
    );
    const controller = makeController({ telemetry: { checked: false, onToggle: vi.fn() } });
    const { rerender } = render(<NoConnectionsView controller={controller} />);

    expect(screen.getByTestId('empty-state-add-connection-btn')).toHaveTextContent('⌘N');
    expect(consentBox()).not.toBeChecked();

    rerender(<NoConnectionsView controller={makeController()} />);
    expect(consentBox()).toBeChecked();
  });
});
