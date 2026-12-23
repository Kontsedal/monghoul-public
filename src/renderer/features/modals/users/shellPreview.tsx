/**
 * The `mongosh` command a Create form is about to perform, shown live and copyable.
 *
 * Collapsed by default. It is a reference — "what would I have typed" — not something
 * you read on the way to submitting, and expanded-by-default would push the form's
 * buttons below the fold in the shorter modals.
 *
 * Renders nothing when `command` is `null`, which is how both callers say "this form
 * has no honest shell equivalent" (an edit, or an Atlas-managed connection).
 */
import { memo, useState } from 'react';
import { MdContentCopy, MdExpandMore, MdTerminal } from 'react-icons/md';

export const ShellPreview = memo(function ShellPreview({
  command,
  onCopy
}: {
  command: string | null;
  onCopy: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!command) return null;

  return (
    <div
      /* The SURFACE tier. This is a bordered panel and it is a SIBLING of the `FormSection`s
         above it in `ModalContent`, which are `rounded-lg`, so 6px here would read as a smaller
         thing in a stack of equals. A panel nested INSIDE one of those takes 6px on purpose,
         which is what the privilege cards in `roleModal.view.tsx` do. */
      className="rounded-lg border overflow-hidden"
      style={{ borderColor: 'var(--color-border)' }}
      data-testid="shell-preview"
    >
      <div className="flex items-center gap-1.5 px-2 py-1.5">
        <button
          type="button"
          onClick={() => setExpanded((open) => !open)}
          aria-expanded={expanded}
          className="flex items-center gap-1.5 flex-1 text-left text-11 font-mono"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          <MdTerminal size={13} aria-hidden="true" />
          Run this in the shell instead
          <MdExpandMore
            size={14}
            aria-hidden="true"
            style={{
              transform: expanded ? 'rotate(180deg)' : undefined,
              transition: 'transform 150ms'
            }}
          />
        </button>
        <button
          type="button"
          onClick={onCopy}
          title="Copy command"
          aria-label="Copy command"
          // `transition-colors` with no hover rule is the dead-hover smell: the class says something
          // will change and nothing does. `.wiki/guides/ui-guide.md` names it.
          className="p-1 rounded transition-colors text-foreground-tertiary hover:text-foreground hover:bg-hover"
        >
          <MdContentCopy size={13} />
        </button>
      </div>
      {expanded && (
        <pre
          data-testid="shell-preview-command"
          className="px-2.5 py-2 text-10 font-mono overflow-x-auto border-t whitespace-pre"
          style={{
            borderColor: 'var(--color-border)',
            backgroundColor: 'var(--color-background-tertiary)',
            color: 'var(--color-foreground-secondary)'
          }}
        >
          {command}
        </pre>
      )}
    </div>
  );
});
