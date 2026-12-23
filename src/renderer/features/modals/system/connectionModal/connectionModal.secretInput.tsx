import type { SecretBoxState } from '@renderer/features/modals/system/connectionModal/connectionModal.types';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { memo, useState } from 'react';

/**
 * What an empty box says about the stored secret. The box never shows a stored value:
 * the profile the modal reads holds only whether there is one. Empty keeps it, a typed value
 * replaces it, and Clear removes it on the save.
 */
const SECRET_PLACEHOLDERS: Record<Exclude<SecretBoxState, 'none'>, string> = {
  stored: 'Saved. Type a new value to replace it.',
  session: 'Held for this session only. Type a new value to replace it.',
  unreadable: 'Saved, but this launch cannot read it. Type a new value to replace it.',
  cleared: 'Removed when you save.'
};

/**
 * One secret's box: a password input that shows the stored state as its placeholder, with Clear
 * beside it while something is stored and Undo after a Clear.
 */
export const SecretInput = memo(function SecretInput({
  state,
  value,
  onChange,
  onClear,
  onUndo,
  placeholder,
  label,
  testId,
  revealable = false
}: {
  state: SecretBoxState;
  value: string;
  onChange: (value: string) => void;
  onClear: () => void;
  onUndo: () => void;
  /** The placeholder when nothing is stored. */
  placeholder: string;
  /** The field's label: the Clear and Undo buttons name it for a screen reader. */
  label: string;
  testId?: string;
  /** Adds Show, which displays the typed value; a stored value is never in the box. */
  revealable?: boolean;
}) {
  const cleared = state === 'cleared';
  const [shown, setShown] = useState(false);
  return (
    <div className="flex items-center gap-2">
      {/* `min-w-0`: the box gives way to Clear at a narrow width instead of overflowing. */}
      <div className="min-w-0 flex-1">
        <Input
          type={shown && revealable ? 'text' : 'password'}
          value={value}
          disabled={cleared}
          onChange={(e) => onChange(e.target.value)}
          placeholder={state === 'none' ? placeholder : SECRET_PLACEHOLDERS[state]}
          title={state === 'none' ? undefined : SECRET_PLACEHOLDERS[state]}
          data-testid={testId}
          data-secret-state={state}
        />
      </div>
      {revealable && !cleared && (
        <Button
          size="sm"
          variant="ghost"
          type="button"
          onClick={() => setShown(!shown)}
          aria-pressed={shown}
          aria-label={shown ? `Hide ${label}` : `Show ${label}`}
        >
          {shown ? 'Hide' : 'Show'}
        </Button>
      )}
      {cleared ? (
        <Button
          size="sm"
          variant="ghost"
          type="button"
          onClick={onUndo}
          aria-label={`Undo clearing ${label}`}
        >
          Undo
        </Button>
      ) : (
        state !== 'none' && (
          <Button
            size="sm"
            variant="ghost"
            type="button"
            onClick={onClear}
            aria-label={`Clear ${label}`}
          >
            Clear
          </Button>
        )
      )}
    </div>
  );
});

/** What URI mode says about a password the string no longer carries, by its state. */
const URI_PASSWORD_TEXT: Record<Exclude<SecretBoxState, 'none'>, string> = {
  stored: 'The saved password is used with this connection string.',
  session: 'The password held for this session is used with this connection string.',
  unreadable: 'A saved password belongs to this connection string, but this launch cannot read it.',
  cleared: 'The saved password is removed when you save.'
};

/** URI mode's line when the string carries a password and one is stored. */
const URI_PASSWORD_REPLACED = 'The password in the string replaces the saved one.';

/** URI mode's line for the stored password, with Clear or Undo. Nothing when none is stored. */
export const UriPasswordLine = memo(function UriPasswordLine({
  state,
  typedInString,
  onClear,
  onUndo
}: {
  state: SecretBoxState;
  /** The string the user typed carries a password, which the save takes as the new one. */
  typedInString: boolean;
  onClear: () => void;
  onUndo: () => void;
}) {
  if (state === 'none') return null;
  const text =
    typedInString && state !== 'cleared' ? URI_PASSWORD_REPLACED : URI_PASSWORD_TEXT[state];
  return (
    <div
      className="flex items-center justify-between gap-2 text-xs text-foreground-secondary"
      data-testid="connection-uri-password-state"
    >
      <span>{text}</span>
      <Button
        size="sm"
        variant="ghost"
        type="button"
        onClick={state === 'cleared' ? onUndo : onClear}
        aria-label={
          state === 'cleared' ? 'Undo clearing the saved password' : 'Clear the saved password'
        }
      >
        {state === 'cleared' ? 'Undo' : 'Clear'}
      </Button>
    </div>
  );
});
