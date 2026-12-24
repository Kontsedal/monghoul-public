/**
 * The last apply's outcome line over a result: a band in the success or the error
 * tone with the outcome's text, the server's notices, and Reload rows, Undo and Dismiss. It takes
 * plain props, so the SQL draft (`providerEditParts.tsx`) and a MongoDB result's staged edits
 * (`mongoDraftStrip.tsx`) draw the same line.
 */
import { Button } from '@renderer/primitives/form/button';
import { ResultStrip } from '../resultArea/resultStrip';

export function OutcomeStrip({
  tone,
  text,
  notes = [],
  reload,
  undo,
  onDismiss
}: {
  tone: 'success' | 'error';
  text: string;
  /** The server's notices of a committed ClickHouse batch, such as the race. */
  notes?: readonly string[];
  reload?: () => void;
  /** Writes the old value of a direct change back (Stage edits off). */
  undo?: () => void;
  onDismiss: () => void;
}) {
  return (
    <ResultStrip
      tone={tone}
      data-testid="apply-outcome"
      actions={
        <>
          {reload && (
            <Button size="2xs" variant="tint" onClick={reload} data-testid="outcome-reload">
              Reload rows
            </Button>
          )}
          {undo && (
            <Button size="2xs" variant="secondary" onClick={undo} data-testid="outcome-undo">
              Undo
            </Button>
          )}
          <Button size="2xs" variant="ghost" onClick={onDismiss}>
            Dismiss
          </Button>
        </>
      }
    >
      <span className="min-w-0">{text}</span>
      {notes.map((note) => (
        <span
          key={note}
          className="min-w-0"
          style={{ color: 'var(--color-foreground-secondary)' }}
          data-testid="apply-note"
        >
          {note}
        </span>
      ))}
    </ResultStrip>
  );
}
