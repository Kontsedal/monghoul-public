import type { HotkeysModalController } from '@renderer/features/modals/system/hotkeysModal/hotkeysModal.types';
import type { Chord, Command } from '@renderer/keybindings/types';
import { fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface CaptureProbeProps {
  pendingChord: Chord | null;
  conflicts: Command[];
  isMac: boolean;
  onCapture: (chord: Chord) => void;
  onCommit: () => void;
  onCancel: () => void;
}

const mocks = vi.hoisted(() => ({
  closeModal: vi.fn(),
  captureProps: null as CaptureProbeProps | null
}));

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ title, size, children }: { title: string; size: string; children: React.ReactNode }) =>
    React.createElement(
      'section',
      { 'data-testid': 'modal', 'data-title': title, 'data-size': size },
      children
    ),
  useModalSettings: () => ({ id: 'hotkeys-modal' }),
  useModals: () => ({ closeModal: mocks.closeModal })
}));

vi.mock('@renderer/features/modals/system/hotkeysModal/keyCaptureField', () => ({
  KeyCaptureField: (props: CaptureProbeProps) => {
    mocks.captureProps = props;
    return React.createElement('div', { 'data-testid': 'capture-field' }, 'Capturing');
  }
}));

import { HotkeysModalView } from '@renderer/features/modals/system/hotkeysModal/hotkeysModal.view';

const command = (overrides: Partial<Command> & Pick<Command, 'id' | 'title'>): Command => ({
  category: overrides.category ?? 'Navigation',
  description: overrides.description ?? `${overrides.title} description`,
  defaultKeys: overrides.defaultKeys ?? [],
  ...overrides
});

const toggleSidebar = command({ id: 'sidebar.toggle', title: 'Toggle Sidebar' });
const closeTab = command({ id: 'tab.close', title: 'Close Tab', category: 'Tabs & Panels' });
const goToTab = command({ id: 'tab.goToNumber', title: 'Go to Tab', category: 'Tabs & Panels' });

const pendingChord: Chord = {
  meta: false,
  ctrl: true,
  shift: false,
  alt: true,
  key: 'Digit9'
};

function makeController(overrides: Partial<HotkeysModalController> = {}): HotkeysModalController {
  return {
    groups: [
      {
        category: 'Navigation',
        rows: [
          {
            command: toggleSidebar,
            keys: ['mod+k', 'ctrl+alt+9'],
            customized: true,
            editable: true
          }
        ]
      },
      {
        category: 'Tabs & Panels',
        rows: [
          { command: closeTab, keys: [], customized: false, editable: true },
          {
            command: goToTab,
            keys: ['mod+1', 'mod+2'],
            customized: false,
            editable: false
          }
        ]
      }
    ],
    search: '',
    onSearchChange: vi.fn(),
    recordingId: null,
    pendingChord: null,
    conflicts: [],
    reservedConflict: undefined,
    // Non-zero by default: the footer's "Restore defaults…" is disabled at zero, and every case
    // here that presses it would otherwise be pressing a dead button.
    customizedCount: 1,
    isMac: false,
    startRecording: vi.fn(),
    capturePending: vi.fn(),
    rearm: vi.fn(),
    commit: vi.fn(),
    cancelRecording: vi.fn(),
    resetBinding: vi.fn(),
    resetAll: vi.fn(),
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.captureProps = null;
});

describe('HotkeysModalView', () => {
  it('renders grouped bindings, alternate chords, unbound actions, and the tab-number range', () => {
    const controller = makeController();
    render(<HotkeysModalView controller={controller} />);

    expect(screen.getByTestId('modal')).toHaveAttribute('data-title', 'Keyboard Shortcuts');
    expect(screen.getByText('Navigation')).toBeInTheDocument();
    expect(screen.getByText('Tabs & Panels')).toBeInTheDocument();
    // Alternatives stack, one chord per line, so there is no "or" to find. Both chords are
    // rendered; the stack is what says "or".
    expect(screen.queryByText('or')).toBeNull();
    expect(screen.getByText('1–9')).toBeInTheDocument();

    const sidebarRow = screen.getByText('Toggle Sidebar').closest('.kb-row');
    expect(sidebarRow).not.toBeNull();
    fireEvent.click(
      within(sidebarRow as HTMLElement).getByLabelText('Change shortcut for Toggle Sidebar')
    );
    expect(controller.startRecording).toHaveBeenCalledWith('sidebar.toggle');
    fireEvent.click(within(sidebarRow as HTMLElement).getByTitle('Reset to default'));
    expect(controller.resetBinding).toHaveBeenCalledWith('sidebar.toggle');

    fireEvent.click(screen.getByRole('button', { name: /Add shortcut for/ }));
    expect(controller.startRecording).toHaveBeenCalledWith('tab.close');
  });

  it('forwards search edits and renders the empty result with the current query', () => {
    const onSearchChange = vi.fn();
    const { rerender } = render(
      <HotkeysModalView controller={makeController({ search: 'side', onSearchChange })} />
    );

    fireEvent.change(screen.getByPlaceholderText('Search shortcuts…'), {
      target: { value: 'panel' }
    });
    expect(onSearchChange).toHaveBeenCalledWith('panel');

    rerender(
      <HotkeysModalView
        controller={makeController({ groups: [], search: 'nothing', onSearchChange })}
      />
    );
    expect(screen.getByText(/No shortcuts match/)).toHaveTextContent(
      'No shortcuts match “nothing”.'
    );
  });

  /*
   * Discoverability: a bound row carries no pencil or hover box, so the chips alone hint that a row
   * can be changed, as a small patch at a different x on every row. These three cases pin the cues
   * that say so in words.
   */
  it('says in words that a shortcut can be changed', () => {
    render(<HotkeysModalView controller={makeController()} />);

    expect(screen.getByText('Click a shortcut to change it.')).toBeInTheDocument();
  });

  it('makes the WHOLE row the button, not a box around the keys', () => {
    render(<HotkeysModalView controller={makeController()} />);

    const button = screen.getByLabelText('Change shortcut for Toggle Sidebar');
    // The row is the control. A box around the keys would appear in the middle of a row and stop
    // short of both edges, which is not how anything else in this app hovers. The button carries
    // the title as well as the chords, which proves it spans the row rather than the keys cell.
    expect(button.textContent).toContain('Toggle Sidebar');
    expect(button.textContent).toContain('Ctrl');
  });

  it('reserves no space beside the keys, so a bound row has nothing waiting to appear', () => {
    render(<HotkeysModalView controller={makeController()} />);

    const button = screen.getByLabelText('Change shortcut for Toggle Sidebar');
    // No slot is reserved for a hover-only pencil: a permanent gap after the keys reads as
    // unfinished. The hover box and the line under the search teach the click instead, and neither
    // costs space at rest.
    expect(button.querySelector('.kb-binding-pencil--reveal')).toBeNull();
    expect(button.textContent).not.toContain('Add shortcut');
  });

  it('renders the capture seam and explains a pending conflicting chord', () => {
    const conflict = command({ id: 'tab.close', title: 'Close Tab' });
    const controller = makeController({
      recordingId: 'sidebar.toggle',
      pendingChord,
      conflicts: [conflict]
    });
    render(<HotkeysModalView controller={controller} />);

    expect(screen.getByTestId('capture-field')).toBeInTheDocument();
    expect(screen.getByText(/Saving takes it away/)).toHaveTextContent('Close Tab');
    expect(mocks.captureProps).toMatchObject({
      pendingChord,
      conflicts: [conflict],
      isMac: false
    });

    mocks.captureProps!.onCapture(pendingChord);
    mocks.captureProps!.onCommit();
    mocks.captureProps!.onCancel();
    expect(controller.capturePending).toHaveBeenCalledWith(pendingChord);
    expect(controller.commit).toHaveBeenCalledTimes(1);
    expect(controller.cancelRecording).toHaveBeenCalledTimes(1);
  });

  it('resets every binding and closes its own modal from the footer', () => {
    const controller = makeController();
    render(<HotkeysModalView controller={controller} />);

    fireEvent.click(screen.getByRole('button', { name: /Restore defaults/ }));
    expect(controller.resetAll).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(mocks.closeModal).toHaveBeenCalledWith('hotkeys-modal');
  });
});
