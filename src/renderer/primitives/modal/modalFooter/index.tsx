import { ProgressBar } from '@renderer/primitives/feedback/progressBar';
import { Button } from '@renderer/primitives/form/button';
import type React from 'react';
import { useLayoutEffect, useRef } from 'react';

/**
 * A long task in flight, and the ONE control that stops it.
 *
 * A disabled Cancel beside a live `Cancel Export` reads as a broken Cancel, so a running task
 * shows one control: the cancel sits beside the progress bar and names what it stops.
 *
 * While `task` is set the footer IS that row. The dismiss button, `leftContent` and the children
 * are not rendered at all, because the dialog is locked (`dismissable={false}`, which also
 * disables the header's close button) and a dismiss button there could only be a dead one.
 */
interface ModalFooterTask {
  /** Names what it stops: `Cancel Export`, `Cancel Import`. Never a bare `Cancel`. */
  cancelLabel: string;
  onCancel: () => void;
  /**
   * `danger` (the default) when stopping leaves half-written documents with no rollback.
   * `secondary` when it leaves a partial FILE at a path the user chose, which they can delete.
   */
  cancelVariant?: 'secondary' | 'danger';
  /**
   * The bar beside the cancel. `null` before the first progress arrives, and the cancel is there
   * all the same. Leave it out when the dialog shows its own bar in its body.
   */
  progress?: { progress: number; description?: string } | null;
  cancelTestId?: string;
}

interface ModalFooterProps {
  onCancel: () => void;
  cancelLabel?: string;
  /**
   * How much weight Cancel carries. `secondary` — a FILLED button — is right in an ordinary
   * dialog, where the confirming action is a `primary` fill and Cancel is the quieter of two
   * fills.
   *
   * It is wrong in a CONFIRMATION, and that is the whole reason this prop exists.
   * `ConfirmProvider` confirms with `variant="danger"`, which is a transparent outline — so
   * "Drop database" would sit next to a solid Cancel, and the heavier, more clickable-looking
   * button would be the one that does nothing. Confirmations opt in; the default stays
   * `secondary` for every other dialog.
   */
  cancelVariant?: 'secondary' | 'ghost';
  /**
   * A SHORT submit in flight, such as a save. Cancel is disabled until it ends. A long task that
   * can be stopped takes `task` instead, because a disabled Cancel beside a live one reads as a
   * broken Cancel.
   */
  loading?: boolean;
  /** See `ModalFooterTask`. */
  task?: ModalFooterTask;
  children?: React.ReactNode;
  /** Content rendered on the left side (e.g. test button, status indicator) */
  leftContent?: React.ReactNode;
}

export const ModalFooter: React.FC<ModalFooterProps> = ({
  onCancel,
  cancelLabel = 'Cancel',
  cancelVariant = 'secondary',
  loading = false,
  task,
  children,
  leftContent
}) => {
  const rowRef = useRef<HTMLDivElement>(null);
  const running = task !== undefined;
  const wasRunning = useRef(running);

  /*
   * Keep the keyboard focus in the footer when the row swaps.
   *
   * The start button the user pressed unmounts when the task starts, and the focus goes to
   * `<body>`, outside the dialog's focus trap. This moves the focus
   * to the cancel when the task starts, and back to the last live button when it ends and the
   * dialog stays open. It acts only on a CHANGE and only when the focus was lost, so a dialog
   * that opens with its task already running keeps the shell's own choice of focus.
   */
  useLayoutEffect(() => {
    if (wasRunning.current === running) return;
    wasRunning.current = running;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const buttons = rowRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])');
    buttons?.[buttons.length - 1]?.focus();
  }, [running]);

  if (task) {
    return (
      /* `basis-48` wraps the cancel under the bar in a narrow dialog. Without it the bar would
         shrink to a few words' width beside the button. */
      <div
        ref={rowRef}
        className="px-4 py-3 border-t border-border flex flex-wrap items-center justify-end gap-2 shrink-0"
      >
        <div className="flex-1 basis-48 min-w-0">
          {task.progress && (
            <ProgressBar
              progress={task.progress.progress}
              description={task.progress.description}
              variant="primary"
              compact
            />
          )}
        </div>
        <Button
          type="button"
          onClick={task.onCancel}
          variant={task.cancelVariant ?? 'danger'}
          size="sm"
          className="shrink-0"
          data-testid={task.cancelTestId}
        >
          {task.cancelLabel}
        </Button>
      </div>
    );
  }

  return (
    /*
     * The row wraps, and `leftContent` is pushed left by `mr-auto`, not `justify-between`: three
     * buttons do not fit a 280px dialog, and after a wrap `justify-between` would pack the button
     * group to the left of its own line, where `mr-auto` keeps it right.
     */
    <div
      ref={rowRef}
      className="px-4 py-3 border-t border-border flex flex-wrap items-center justify-end gap-2 shrink-0"
    >
      {leftContent && <div className="mr-auto flex items-center gap-3">{leftContent}</div>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          onClick={onCancel}
          variant={cancelVariant}
          disabled={loading}
          size="sm"
          /*
           * Every modal's Cancel, from one place, since its words change per dialog
           * (`cancelLabel`). Scope it to the dialog you mean:
           * `[data-testid="confirm-modal"] [data-testid="modal-cancel-btn"]`.
           */
          data-testid="modal-cancel-btn"
        >
          {cancelLabel}
        </Button>
        {children}
      </div>
    </div>
  );
};
