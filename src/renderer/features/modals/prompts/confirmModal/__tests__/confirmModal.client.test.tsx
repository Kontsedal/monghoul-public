/**
 * `ConfirmProvider`: the piece with teeth is *which clicks dismiss it*.
 *
 * The dialog keys off `target === currentTarget`, the idiom `modalSystem.tsx` uses, instead of
 * stopping click propagation. So the two cases below distinguish the arms: a click that
 * ORIGINATES on the backdrop closes, a click that originates inside the dialog does not.
 */
import { ConfirmProvider, useConfirm } from '@renderer/features/modals/prompts/confirmModal';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/** Opens a confirm on mount and records how it resolved. */
const Harness = ({ onResult }: { onResult: (value: boolean) => void }) => {
  const confirm = useConfirm();
  return (
    <button
      type="button"
      onClick={() => {
        void confirm({ title: 'Delete it?', message: 'This cannot be undone' }).then(onResult);
      }}
    >
      open
    </button>
  );
};

const open = async () => {
  const onResult = vi.fn();
  render(
    <ConfirmProvider>
      <Harness onResult={onResult} />
    </ConfirmProvider>
  );
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'open' }));
  });
  const dialog = screen.getByRole('dialog');
  return { onResult, dialog, backdrop: dialog.parentElement as HTMLElement };
};

describe('ConfirmProvider', () => {
  it('a second confirm answers the first one Cancel, so its caller does not wait forever', async () => {
    const { onResult } = await open();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'open' }));
    });
    // The first confirm is answered false; the second one shows and waits.
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith(false);
    await act(async () => {
      fireEvent.click(screen.getByTestId('confirm-ok-btn'));
    });
    expect(onResult).toHaveBeenCalledTimes(2);
    expect(onResult).toHaveBeenLastCalledWith(true);
  });

  it('announces itself as a dialog named by its title', async () => {
    const { dialog } = await open();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleName('Delete it?');
  });

  /**
   * MOUSEDOWN *AND* CLICK, both on the backdrop: the shell's idiom. A bare click would let a drag
   * that began on a text selection inside the dialog and happened to end on the dimmer dismiss it
   * and throw the answer away.
   */
  it('resolves false when the press and the release both land on the backdrop', async () => {
    const { onResult, backdrop } = await open();
    await act(async () => {
      fireEvent.mouseDown(backdrop);
      fireEvent.click(backdrop);
    });
    expect(onResult).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('stays open when a drag starts inside the dialog and ends on the backdrop', async () => {
    const { onResult, dialog, backdrop } = await open();
    await act(async () => {
      fireEvent.mouseDown(screen.getByText('This cannot be undone'));
      fireEvent.click(backdrop);
    });
    expect(onResult).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    await act(async () => {
      fireEvent.mouseDown(dialog);
      fireEvent.click(dialog);
    });
    expect(onResult).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('resolves false on Escape', async () => {
    const { onResult } = await open();
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(onResult).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('resolves true on the confirm button', async () => {
    const { onResult } = await open();
    await act(async () => {
      fireEvent.click(screen.getByTestId('confirm-ok-btn'));
    });
    expect(onResult).toHaveBeenCalledWith(true);
  });

  it('draws a note smaller and quieter than the question; details keep their weight', async () => {
    const Notes = () => {
      const confirm = useConfirm();
      return (
        <button
          type="button"
          onClick={() => {
            void confirm({
              title: 'Write',
              message: 'Execute it anyway?',
              details: 'The fingerprint is SHA256:abc.',
              note: 'Result caps do not limit the rows a write changes.'
            });
          }}
        >
          open
        </button>
      );
    };
    render(
      <ConfirmProvider>
        <Notes />
      </ConfirmProvider>
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'open' }));
    });
    const note = screen.getByText('Result caps do not limit the rows a write changes.');
    expect(note).toHaveClass('text-xs', 'text-foreground-tertiary');
    expect(screen.getByText('Execute it anyway?')).toHaveClass('text-sm');
    // `details` keeps its weight for every caller: the fact the user must read.
    const details = screen.getByText('The fingerprint is SHA256:abc.');
    expect(details).not.toHaveClass('text-xs');
    // It takes the question's size and colour, so it does not read before it.
    expect(details).toHaveClass('text-sm', 'text-foreground-secondary');
  });
});
