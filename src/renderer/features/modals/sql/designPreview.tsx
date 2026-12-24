/**
 * The parts the SQL table dialogs share: the statement the dialog runs, in the
 * write confirm's statement block, and the note a run that did not succeed leaves in place. While
 * the design has problems the block keeps the last good statement, dimmed, with a line that says
 * why, so the preview does not jump in and out while the user types.
 */
import type { DesignRunNote } from '@renderer/features/modals/sql/tableDesignDialog';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { memo } from 'react';
import { MdContentCopy } from 'react-icons/md';

export const DesignPreview = memo(function DesignPreview({
  text,
  stale,
  hint,
  onCopy
}: {
  text: string;
  stale: boolean;
  /** What to fix, or what is missing, while the statement is stale. */
  hint: string | null;
  onCopy: () => void;
}) {
  return (
    <div className="flex flex-col gap-1" data-testid="design-preview">
      <div className="flex items-center justify-between">
        <span className="text-10 font-mono uppercase text-foreground-tertiary">SQL</span>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={onCopy}
          disabled={text === '' || stale}
          title="Copy the statement"
        >
          <MdContentCopy size={12} aria-hidden="true" />
          Copy
        </Button>
      </div>
      <pre
        className="m-0 max-h-40 min-h-12 overflow-auto rounded border px-2 py-1 font-mono text-11 whitespace-pre-wrap break-words"
        style={{
          borderColor: 'var(--color-border)',
          color: stale ? 'var(--color-foreground-tertiary)' : 'var(--color-foreground)'
        }}
        data-testid="design-preview-text"
      >
        {text === '' ? ' ' : text}
      </pre>
      {stale && hint && <span className="text-xs text-foreground-tertiary">{hint}</span>}
    </div>
  );
});

export const DesignRunNoteBox = memo(function DesignRunNoteBox({ note }: { note: DesignRunNote }) {
  return (
    <AlertBox variant={note.tone} data-testid="design-run-note">
      <span className="whitespace-pre-wrap break-words">{note.message}</span>
      {note.notices.length > 0 && (
        <pre className="m-0 mt-1 whitespace-pre-wrap break-words font-mono text-11">
          {note.notices.join('\n')}
        </pre>
      )}
    </AlertBox>
  );
});
