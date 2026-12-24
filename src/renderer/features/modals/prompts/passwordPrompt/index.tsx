import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import type React from 'react';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

/**
 * Ask for a password that is stored nowhere, for a connection saved with Save password off: the
 * sidecar answers `connect` with `UNAUTHORIZED` / `PASSWORD_REQUIRED`, and the sidebar's connect
 * action shows this and retries.
 *
 * Its own provider, not a registry modal, because it must return a value to its opener, which the
 * registry does not. The same shape as `ConfirmProvider`, for a string; a separate dialog, because
 * a text field and a yes or no are different dialogs.
 *
 * Cancel resolves `null`, not `''`: an empty password is a valid answer, and treating it as a
 * cancel would loop the prompt.
 */
interface PasswordPromptOptions {
  title?: string;
  /** Names the connection, so a prompt that arrives during a multi-connection restore is legible. */
  message: string;
  confirmLabel?: string;
  /** Shown above the field after a wrong answer, so a retry says why it is asking again. */
  error?: string;
}

interface PromptState {
  title: string;
  message: string;
  confirmLabel: string;
  error: string | null;
}

const PasswordPromptContext = createContext<
  (options: PasswordPromptOptions) => Promise<string | null>
>(() => Promise.resolve(null));

export const usePasswordPrompt = () => useContext(PasswordPromptContext);

export const PasswordPromptProvider: React.FC<React.PropsWithChildren> = ({ children }) => {
  const [state, setState] = useState<PromptState | null>(null);
  const [value, setValue] = useState('');
  const resolveRef = useRef<((value: string | null) => void) | null>(null);

  const ask = useCallback((options: PasswordPromptOptions): Promise<string | null> => {
    return new Promise<string | null>((resolve) => {
      // A second `ask` while one is open would orphan the first promise. Resolving it as a cancel
      // keeps its caller from hanging forever — which is what a bare overwrite would do.
      resolveRef.current?.(null);
      resolveRef.current = resolve;
      setValue('');
      setState({
        title: options.title ?? 'Password Required',
        message: options.message,
        confirmLabel: options.confirmLabel ?? 'Connect',
        error: options.error ?? null
      });
    });
  }, []);

  const settle = useCallback((result: string | null) => {
    setState(null);
    setValue('');
    resolveRef.current?.(result);
    resolveRef.current = null;
  }, []);

  useEffect(() => {
    if (!state) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        settle(null);
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [state, settle]);

  return (
    <PasswordPromptContext.Provider value={ask}>
      {children}
      {state && (
        /*
         * The SHARED SHELL, as in `confirmModal`, so the one dialog in the app that asks for a
         * credential has the same footer and buttons as every other dialog.
         */
        <Modal
          title={state.title}
          size="sm"
          layer="top"
          onClose={() => settle(null)}
          data-testid="password-prompt"
        >
          {/* A <form> so Enter submits without a keydown handler of our own. */}
          <form
            className="flex flex-col flex-1 min-h-0"
            onSubmit={(e) => {
              e.preventDefault();
              settle(value);
            }}
          >
            <ModalContent>
              <p className="text-sm leading-relaxed text-foreground-secondary">{state.message}</p>
              {state.error && <p className="text-xs text-error">{state.error}</p>}
              {/* `autoFocus` because the dialog exists for this one field — the user opened
                  nothing else, and the shell leaves a claimed focus alone. */}
              <Input
                type="password"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder="••••••••"
                aria-label="Password"
                data-testid="password-prompt-input"
                autoFocus
              />
            </ModalContent>
            <ModalFooter onCancel={() => settle(null)}>
              <Button variant="primary" size="sm" type="submit">
                {state.confirmLabel}
              </Button>
            </ModalFooter>
          </form>
        </Modal>
      )}
    </PasswordPromptContext.Provider>
  );
};
