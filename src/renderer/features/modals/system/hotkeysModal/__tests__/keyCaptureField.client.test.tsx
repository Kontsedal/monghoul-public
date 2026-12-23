import { KeyCaptureField } from '@renderer/features/modals/system/hotkeysModal/keyCaptureField';
import {
  __resetEscapeClaimsForTest,
  type EscapeClaimAnswer,
  runEscapeClaims
} from '@renderer/keybindings/escapeClaims';
import type { Chord, Command } from '@renderer/keybindings/types';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  beginCapture: vi.fn(),
  endCapture: vi.fn()
}));

vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useKeybindings: () => ({ beginCapture: mocks.beginCapture, endCapture: mocks.endCapture })
}));

const chord = (over: Partial<Chord> = {}): Chord => ({
  meta: false,
  ctrl: false,
  shift: false,
  alt: false,
  key: 'KeyS',
  ...over
});

const renderField = (props: Partial<React.ComponentProps<typeof KeyCaptureField>> = {}) => {
  const spies = {
    onCapture: vi.fn(),
    onRecordAgain: vi.fn(),
    onCommit: vi.fn(),
    onCancel: vi.fn()
  };
  const view = render(
    <KeyCaptureField
      pendingChord={null}
      conflicts={[]}
      reserved={false}
      isMac={false}
      {...spies}
      {...props}
    />
  );
  // The armed field only exists while there is no pending chord: once one is captured the
  // recorder hands the keyboard back and the preview becomes the "record again" button.
  const armed = (props.pendingChord ?? null) === null;
  return {
    ...view,
    ...spies,
    field: armed
      ? screen.getByLabelText('Press the new shortcut')
      : screen.getByLabelText('Record a different shortcut')
  };
};

describe('KeyCaptureField', () => {
  beforeEach(() => {
    mocks.beginCapture.mockClear();
    mocks.endCapture.mockClear();
  });

  it('prompts for keys and focuses itself while recording', () => {
    const { field } = renderField();

    expect(screen.getByText('Press keys…')).toBeInTheDocument();
    expect(field).toHaveFocus();
  });

  it('suspends the global dispatcher while mounted and restores it on unmount', () => {
    const { unmount } = renderField();
    expect(mocks.beginCapture).toHaveBeenCalledTimes(1);
    expect(mocks.endCapture).not.toHaveBeenCalled();

    unmount();
    expect(mocks.endCapture).toHaveBeenCalledTimes(1);
  });

  it('captures a chord and reports it upward', () => {
    const { field, onCapture } = renderField();

    fireEvent.keyDown(field, { key: 's', code: 'KeyS', ctrlKey: true, shiftKey: true });
    expect(onCapture).toHaveBeenCalledWith(
      expect.objectContaining({ ctrl: true, shift: true, meta: false, alt: false })
    );
  });

  it('ignores a modifier pressed on its own, so a chord can still be built', () => {
    const { field, onCapture } = renderField();

    for (const key of ['Control', 'Shift', 'Alt', 'Meta']) {
      fireEvent.keyDown(field, { key });
    }
    expect(onCapture).not.toHaveBeenCalled();
  });

  it('treats a bare Escape as cancel, but Escape with a modifier as a shortcut', () => {
    const { field, onCancel, onCapture } = renderField();

    fireEvent.keyDown(field, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCapture).not.toHaveBeenCalled();

    fireEvent.keyDown(field, { key: 'Escape', shiftKey: true });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCapture).toHaveBeenCalled();
  });

  it('swallows the keystroke so the modal’s focus trap never sees it', () => {
    const { field } = renderField();
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    const stopSpy = vi.spyOn(event, 'stopImmediatePropagation');

    field.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(stopSpy).toHaveBeenCalled();
  });

  /*
   * The recorder must not hold every key while it is open, or Tab could not reach the tick and
   * Enter would be swallowed as a candidate chord, so committing would need a mouse. The hold ends
   * when the chord lands.
   */
  it('hands the keyboard back once a chord is captured, so the tick can be reached', () => {
    // The real sequence: armed first, then a chord arrives. Mounting straight into the pending
    // state never arms, so it would prove nothing about the hold being RELEASED.
    const { rerender } = renderField();
    expect(mocks.beginCapture).toHaveBeenCalledTimes(1);
    expect(mocks.endCapture).not.toHaveBeenCalled();

    rerender(
      <KeyCaptureField
        pendingChord={chord({ ctrl: true })}
        conflicts={[]}
        reserved={false}
        isMac={false}
        onCapture={vi.fn()}
        onRecordAgain={vi.fn()}
        onCommit={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(mocks.endCapture).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Save')).toHaveFocus();
  });

  it('still holds every key while it is listening, so Tab and Enter stay bindable', () => {
    const { field, onCapture } = renderField();

    fireEvent.keyDown(field, { key: 'Tab', code: 'Tab' });
    fireEvent.keyDown(field, { key: 'Enter', code: 'Enter' });

    expect(onCapture).toHaveBeenCalledTimes(2);
  });

  it('cancels the recording on Escape once the keyboard is back, rather than closing the modal', () => {
    const { onCancel } = renderField({ pendingChord: chord({ ctrl: true }) });

    fireEvent.keyDown(screen.getByLabelText('Save'), { key: 'Escape' });

    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  /*
   * In the app the global `app.closeDialog` sees Escape before the buttons do, and would close the
   * Hotkeys modal and the edit together. The pending field claims Escape above the modal's own
   * claim (`keybindings/escapeClaims.ts`).
   */
  describe('the Escape claim', () => {
    afterEach(() => __resetEscapeClaimsForTest());
    const escapeKey = () => new KeyboardEvent('keydown', { key: 'Escape' });

    it('takes Escape and cancels while a chord is pending', () => {
      const { onCancel } = renderField({ pendingChord: chord({ ctrl: true }) });

      let taken: EscapeClaimAnswer = false;
      act(() => {
        taken = runEscapeClaims(escapeKey());
      });

      expect(taken).toBe(true);
      expect(onCancel).toHaveBeenCalledOnce();
    });

    it('makes no claim while armed, where the dispatcher is muted and the field owns the key', () => {
      const { onCancel } = renderField();

      expect(runEscapeClaims(escapeKey())).toBe(false);
      expect(onCancel).not.toHaveBeenCalled();
    });
  });

  it('offers the captured chord back as a re-record, so a wrong key needs no restart', () => {
    const { onRecordAgain } = renderField({ pendingChord: chord({ ctrl: true }) });

    fireEvent.click(screen.getByLabelText('Record a different shortcut'));

    expect(onRecordAgain).toHaveBeenCalledTimes(1);
  });

  it('names the tick for what it does: a conflict makes saving a reassignment', () => {
    renderField({
      pendingChord: chord({ ctrl: true }),
      conflicts: [{ id: 'sidebar.toggle', title: 'Toggle sidebar' } as Command]
    });

    expect(screen.getByLabelText('Reassign')).toBeInTheDocument();
  });

  it('renders the pending chord as key chips', () => {
    renderField({ pendingChord: chord({ ctrl: true, shift: true }) });

    expect(screen.queryByText('Press keys…')).toBeNull();
    expect(screen.getByText('Ctrl')).toBeInTheDocument();
    expect(screen.getByText('Shift')).toBeInTheDocument();
  });

  it('spells the modifiers for the platform it was told about', () => {
    const { unmount } = renderField({ pendingChord: chord({ meta: true }), isMac: true });
    expect(screen.getByText('⌘')).toBeInTheDocument();

    unmount();
    renderField({ pendingChord: chord({ meta: true }), isMac: false });
    expect(screen.getByText('Win')).toBeInTheDocument();
  });

  it('cannot be saved until something has been pressed', () => {
    const { unmount } = renderField({ pendingChord: null });
    expect(screen.getByTitle('Save')).toBeDisabled();

    unmount();
    const { onCommit } = renderField({ pendingChord: chord() });
    const save = screen.getByTitle('Save');
    expect(save).toBeEnabled();
    fireEvent.click(save);
    expect(onCommit).toHaveBeenCalled();
  });

  it('warns and offers to reassign when the chord is already taken', () => {
    const conflicts = [{ id: 'query.run', label: 'Run query' }] as unknown as Command[];
    const { field } = renderField({ pendingChord: chord(), conflicts });

    expect(screen.getByTitle('Reassign')).toBeInTheDocument();
    expect(screen.queryByTitle('Save')).toBeNull();
    expect(field.getAttribute('style')).toContain('var(--color-warning)');
  });

  it('borders itself with the accent colour while there is no conflict', () => {
    const { field } = renderField({ pendingChord: chord() });
    expect(field.getAttribute('style')).toContain('var(--color-primary)');
  });

  it('cancels from its own button', () => {
    const { onCancel } = renderField();

    fireEvent.click(screen.getByTitle('Cancel'));
    expect(onCancel).toHaveBeenCalled();
  });

  it('uses the latest callbacks without re-arming the capture', () => {
    const first = vi.fn();
    const { rerender, field } = renderField({ onCapture: first });
    expect(mocks.beginCapture).toHaveBeenCalledTimes(1);

    const second = vi.fn();
    rerender(
      <KeyCaptureField
        pendingChord={null}
        conflicts={[]}
        reserved={false}
        isMac={false}
        onCapture={second}
        onRecordAgain={vi.fn()}
        onCommit={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    fireEvent.keyDown(field, { key: 'a', code: 'KeyA' });
    expect(second).toHaveBeenCalled();
    expect(first).not.toHaveBeenCalled();
    // The effect did not tear down and re-arm just because a prop changed.
    expect(mocks.beginCapture).toHaveBeenCalledTimes(1);
    expect(mocks.endCapture).not.toHaveBeenCalled();
  });

  /**
   * A chord already held by a non-editable command (`tab.goToNumber`'s Cmd/Ctrl+1–9) cannot be
   * reassigned: `assignChord` never takes one off a reserved command, so the binding would be
   * stored and then lose to the reserved command in dispatch.
   */
  it('refuses to save onto a reserved chord', () => {
    const { getByTitle } = renderField({
      pendingChord: chord(),
      conflicts: [{ id: 'tab.goToNumber', title: 'Go to tab 1-9', editable: false } as never],
      reserved: true
    });

    const save = getByTitle('Reserved shortcut') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
  });

  it('still offers the reassign for a chord another editable command holds', () => {
    const { getByTitle } = renderField({
      pendingChord: chord(),
      conflicts: [{ id: 'tab.close', title: 'Close tab' } as never]
    });

    const save = getByTitle('Reassign') as HTMLButtonElement;
    expect(save.disabled).toBe(false);
  });
});
