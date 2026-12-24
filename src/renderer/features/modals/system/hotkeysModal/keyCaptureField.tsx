import { eventToChord, formatChordTokens, isModifierOnly } from '@renderer/keybindings/chord';
import type { Chord, Command } from '@renderer/keybindings/types';
import { useEscapeClaim } from '@renderer/keybindings/useEscapeClaim';
import { useKeybindings } from '@renderer/keybindings/useKeybindings';
import { useEffect, useRef } from 'react';
import { MdCheck, MdClose } from 'react-icons/md';

interface KeyCaptureFieldProps {
  pendingChord: Chord | null;
  conflicts: Command[];
  /** A conflict with a non-editable command; saving is refused, so the button is dead. */
  reserved: boolean;
  isMac: boolean;
  onCapture: (chord: Chord) => void;
  /** Drop the captured chord and listen again. The preview is the button that calls this. */
  onRecordAgain: () => void;
  onCommit: () => void;
  onCancel: () => void;
}

/**
 * Inline shortcut recorder, in two states. While listening it must hold every key, so Tab and Enter
 * are bindable, but holding to the end would make the recorder impossible to finish from the
 * keyboard.
 *
 * - Armed (`pendingChord === null`): `beginCapture()` mutes the global dispatcher, and a
 *   capture-phase listener mutes the modal's focus trap and browser defaults.
 * - Pending (a chord captured): releases the keyboard and focuses the tick, so Tab, Enter and
 *   Escape work again.
 *
 * `endCapture()` runs in the effect's cleanup, on every state change and unmount, so the dispatcher
 * is never left suspended.
 */
export function KeyCaptureField({
  pendingChord,
  conflicts,
  reserved,
  isMac,
  onCapture,
  onRecordAgain,
  onCommit,
  onCancel
}: KeyCaptureFieldProps): React.JSX.Element {
  const { beginCapture, endCapture } = useKeybindings();
  const fieldRef = useRef<HTMLDivElement>(null);
  const commitRef = useRef<HTMLButtonElement>(null);
  const onCaptureRef = useRef(onCapture);
  onCaptureRef.current = onCapture;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  const armed = pendingChord === null;

  useEffect(() => {
    if (!armed) {
      // Pending: the keyboard is the user's again. Focus the tick so Enter commits, which is what
      // a keyboard user reaches for next. `reserved` leaves it disabled, and focus then stays
      // where it is rather than landing on a dead control.
      commitRef.current?.focus();
      return;
    }

    beginCapture();
    const el = fieldRef.current;
    el?.focus();

    const handler = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (isModifierOnly(e)) return;
      if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        onCancelRef.current();
        return;
      }
      onCaptureRef.current(eventToChord(e));
    };

    el?.addEventListener('keydown', handler, true);
    return () => {
      el?.removeEventListener('keydown', handler, true);
      endCapture();
    };
  }, [armed, beginCapture, endCapture]);

  const tokens = pendingChord ? formatChordTokens(pendingChord, isMac) : [];
  const borderColor = conflicts.length ? 'var(--color-warning)' : 'var(--color-primary)';
  const fieldClass =
    'kb-capture flex items-center justify-center gap-1 min-w-[104px] h-7 px-2 rounded-md border text-xs font-medium';

  /*
   * Escape, once the recorder has handed the keyboard back.
   *
   * While armed the capture listener owns Escape. Once a chord is pending that listener is gone,
   * and an un-handled Escape would reach the modal shell and close the whole dialog — losing the
   * edit and the modal in one keystroke. It cancels just the recording instead.
   *
   * It hangs off the three buttons rather than off a wrapping div, because by then focus is always
   * on one of them and a wrapper carrying a key handler is a static element pretending to be a
   * control. Biome says so, and here it is right: the children really are focusable.
   */
  const onEscape = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    onCancel();
  };

  /*
   * The same cancel, as the app's dispatcher delivers Escape. The global `app.closeDialog` sees
   * the key first, in the capture phase, so `onEscape` above runs only where no dispatcher is
   * mounted. The claim is open only while a chord is pending: while armed, `beginCapture` mutes
   * the dispatcher and the capture listener above owns Escape.
   */
  useEscapeClaim(!armed, () => {
    onCancel();
    return true;
  });

  return (
    <div className="flex items-center gap-1">
      {armed ? (
        /* biome-ignore lint/a11y/useSemanticElements: role=group over a set of kbd chips. The rule suggests a fieldset, which is a form-grouping element with a legend -- it would change both the layout and the announcement, and this is not a form. */
        <div
          ref={fieldRef}
          role="group"
          tabIndex={-1}
          aria-label="Press the new shortcut"
          className={fieldClass}
          style={{
            borderColor,
            backgroundColor: 'var(--color-background)',
            color: 'var(--color-foreground)'
          }}
        >
          <span style={{ color: 'var(--color-foreground-tertiary)' }}>Press keys…</span>
        </div>
      ) : (
        <button
          type="button"
          onClick={onRecordAgain}
          onKeyDown={onEscape}
          title="Record a different shortcut"
          aria-label="Record a different shortcut"
          className={fieldClass}
          style={{
            borderColor,
            backgroundColor: 'var(--color-background)',
            color: 'var(--color-foreground)'
          }}
        >
          {tokens.map((token, i) => (
            <kbd key={`${token}-${i}`} className="kb-chip">
              {token}
            </kbd>
          ))}
        </button>
      )}
      <button
        ref={commitRef}
        type="button"
        className="kb-icon-btn kb-icon-btn--primary"
        onClick={onCommit}
        onKeyDown={onEscape}
        disabled={!pendingChord || reserved}
        /* The word matters: with a conflict this does not just save, it takes the chord off
           another command. `title` said so already and the accessible name did not. */
        title={reserved ? 'Reserved shortcut' : conflicts.length ? 'Reassign' : 'Save'}
        aria-label={reserved ? 'Reserved shortcut' : conflicts.length ? 'Reassign' : 'Save'}
      >
        <MdCheck size={16} />
      </button>
      <button
        type="button"
        className="kb-icon-btn"
        onClick={onCancel}
        onKeyDown={onEscape}
        title="Cancel"
        aria-label="Cancel"
      >
        <MdClose size={16} />
      </button>
    </div>
  );
}
