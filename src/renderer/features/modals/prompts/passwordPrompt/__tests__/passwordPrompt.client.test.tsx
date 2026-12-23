/**
 * `PasswordPromptProvider` — the dialog behind "Save password" off.
 *
 * The piece with teeth is the THREE-WAY resolution, which no other dialog in the app has: a typed
 * answer, an empty answer, and a cancel are three different results and only two of them are
 * strings. `''` versus `null` is the whole reason this is not `confirm` with a text field — the
 * sidebar's retry loop reads `null` as "stop" and any string as "try this", so collapsing the two
 * would either make an empty-password user unable to connect or make Cancel loop forever.
 *
 * The dismissal arms are the same idiom as `confirmModal` (see its test) and are covered here only
 * where they feed a DIFFERENT result than they do there — Escape and backdrop both mean `null`.
 */
import {
  PasswordPromptProvider,
  usePasswordPrompt
} from '@renderer/features/modals/prompts/passwordPrompt';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const Harness = ({
  onResult,
  error
}: {
  onResult: (value: string | null) => void;
  error?: string;
}) => {
  const ask = usePasswordPrompt();
  return (
    <button
      type="button"
      onClick={() => {
        void ask({ message: '"Local" does not store its password.', error }).then(onResult);
      }}
    >
      open
    </button>
  );
};

const open = async (error?: string) => {
  // Every case that opens twice unmounts first: RTL's auto-cleanup runs BETWEEN tests, so a second
  // `render` in one test leaves the first tree mounted and every query finds two of everything.
  cleanup();
  const onResult = vi.fn();
  render(
    <PasswordPromptProvider>
      <Harness onResult={onResult} error={error} />
    </PasswordPromptProvider>
  );
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'open' }));
  });
  const dialog = screen.getByTestId('password-prompt');
  return {
    onResult,
    dialog,
    backdrop: dialog.parentElement as HTMLElement,
    input: screen.getByTestId('password-prompt-input') as HTMLInputElement,
    submit: () => screen.getByRole('button', { name: 'Connect' })
  };
};

describe('PasswordPromptProvider', () => {
  it('names itself and masks what is typed', async () => {
    const { dialog, input } = await open();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleName('Password Required');
    // A password field, not a text one — the value is a credential even though it is never stored.
    expect(input.type).toBe('password');
    expect(screen.getByText('"Local" does not store its password.')).toBeTruthy();
  });

  it('resolves the typed answer on submit and closes', async () => {
    const { onResult, input, submit } = await open();
    await act(async () => {
      fireEvent.change(input, { target: { value: 's3cret' } });
    });
    await act(async () => {
      fireEvent.click(submit());
    });
    expect(onResult).toHaveBeenCalledWith('s3cret');
    expect(screen.queryByTestId('password-prompt')).toBeNull();
  });

  it('resolves an EMPTY string when submitted empty — not a cancel', async () => {
    // The case the whole `string | null` return exists for.
    const { onResult, submit } = await open();
    await act(async () => {
      fireEvent.click(submit());
    });
    expect(onResult).toHaveBeenCalledWith('');
    expect(onResult).not.toHaveBeenCalledWith(null);
  });

  it('submits on Enter, because a one-field dialog should not need the mouse', async () => {
    const { onResult, input } = await open();
    await act(async () => {
      fireEvent.change(input, { target: { value: 'typed' } });
    });
    await act(async () => {
      fireEvent.submit(input.closest('form') as HTMLFormElement);
    });
    expect(onResult).toHaveBeenCalledWith('typed');
  });

  it('resolves null on Cancel, on Escape, and on a backdrop click', async () => {
    for (const dismiss of [
      () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })),
      () => fireEvent.keyDown(document, { key: 'Escape' }),
      // Press AND release on the dimmer — the shared shell's idiom, so that a drag which starts
      // on the password field and ends outside cannot discard what was typed.
      () => {
        const backdrop = screen.getByTestId('password-prompt').parentElement as HTMLElement;
        fireEvent.mouseDown(backdrop);
        fireEvent.click(backdrop);
      }
    ]) {
      const { onResult } = await open();
      await act(async () => {
        dismiss();
      });
      expect(onResult).toHaveBeenCalledWith(null);
      expect(screen.queryByTestId('password-prompt')).toBeNull();
    }
  });

  it('shows the retry reason when one is passed, and nothing when it is not', async () => {
    const withError = await open('That password was not accepted.');
    expect(screen.getByText('That password was not accepted.')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    });
    expect(withError.onResult).toHaveBeenCalledWith(null);

    await open();
    expect(screen.queryByText('That password was not accepted.')).toBeNull();
  });

  it('forgets the previous answer when it opens again', async () => {
    // A retry must not pre-fill the rejected password: the user would resubmit it by reflex, and
    // the sidecar has already dropped it, so it would fail identically.
    const onResult = vi.fn();
    render(
      <PasswordPromptProvider>
        <Harness onResult={onResult} />
      </PasswordPromptProvider>
    );
    const openButton = screen.getByRole('button', { name: 'open' });
    await act(async () => {
      fireEvent.click(openButton);
    });
    await act(async () => {
      fireEvent.change(screen.getByTestId('password-prompt-input'), {
        target: { value: 'wrong' }
      });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    });
    await act(async () => {
      fireEvent.click(openButton);
    });
    expect((screen.getByTestId('password-prompt-input') as HTMLInputElement).value).toBe('');
  });

  it('cancels an orphaned first ask when a second arrives', async () => {
    // Two connections restoring at once can both need a password. Overwriting the resolver would
    // leave the first caller awaiting a promise nothing will ever settle — and that caller is
    // inside a retry loop holding a loading key.
    const results: (string | null)[] = [];
    const Two = () => {
      const ask = usePasswordPrompt();
      return (
        <button
          type="button"
          onClick={() => {
            void ask({ message: 'first' }).then((v) => results.push(v));
            void ask({ message: 'second' }).then((v) => results.push(v));
          }}
        >
          open two
        </button>
      );
    };
    render(
      <PasswordPromptProvider>
        <Two />
      </PasswordPromptProvider>
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'open two' }));
    });
    expect(results).toEqual([null]);
    expect(screen.getByText('second')).toBeTruthy();
  });

  it('does not carry a half-typed password across to the dialog that displaced it', async () => {
    // The reset in `ask` is not redundant with the one in `settle`: an ask that DISPLACES an open
    // one resolves the orphan directly rather than through `settle`, so without it the second
    // connection's prompt arrives holding the first connection's password. Probing the reset with
    // only the cancel-then-reopen case above leaves this green either way.
    const Two = () => {
      const ask = usePasswordPrompt();
      return (
        <>
          <button type="button" onClick={() => void ask({ message: 'for connection A' })}>
            ask A
          </button>
          <button type="button" onClick={() => void ask({ message: 'for connection B' })}>
            ask B
          </button>
        </>
      );
    };
    render(
      <PasswordPromptProvider>
        <Two />
      </PasswordPromptProvider>
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'ask A' }));
    });
    await act(async () => {
      fireEvent.change(screen.getByTestId('password-prompt-input'), {
        target: { value: 'the-one-for-A' }
      });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'ask B' }));
    });
    expect(screen.getByText('for connection B')).toBeTruthy();
    expect((screen.getByTestId('password-prompt-input') as HTMLInputElement).value).toBe('');
  });
});
