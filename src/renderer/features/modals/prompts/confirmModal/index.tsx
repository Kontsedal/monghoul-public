import type { ConfirmProtection } from '@renderer/platform/services';
import { Button } from '@renderer/primitives/form/button';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import type React from 'react';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { markIdentifiers, WriteProtectionNotice } from './protectionNotice';

export interface ConfirmOptions {
  title?: string;
  message: React.ReactNode;
  details?: React.ReactNode;
  /** A side note under the question, drawn small and muted; `details` keeps its weight. */
  note?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'primary';
  tertiaryLabel?: string;
  onTertiary?: () => void;
  /** Draws the write-protection strip above the message. See `protectionNotice.tsx`. */
  protection?: ConfirmProtection;
}

interface ResolvedConfirmOptions {
  title: string;
  message: React.ReactNode;
  details: React.ReactNode | null;
  note: string | null;
  confirmLabel: string;
  cancelLabel: string;
  variant: 'danger' | 'primary';
  tertiaryLabel: string | null;
  onTertiary: (() => void) | null;
  protection: ConfirmProtection | null;
}

interface ConfirmState {
  options: ResolvedConfirmOptions;
}

const ConfirmContext = createContext<(options: ConfirmOptions | string) => Promise<boolean>>(() =>
  Promise.resolve(false)
);

export const useConfirm = () => useContext(ConfirmContext);

export const ConfirmProvider: React.FC<React.PropsWithChildren> = ({ children }) => {
  const [state, setState] = useState<ConfirmState | null>(null);
  const resolveRef = useRef<((value: boolean) => void) | null>(null);

  const confirm = useCallback((options: ConfirmOptions | string): Promise<boolean> => {
    const opts = typeof options === 'string' ? { message: options } : options;
    return new Promise<boolean>((resolve) => {
      // A second confirm replaces the first, so the first one is answered Cancel. Its caller may
      // hold a busy mark until it hears back, and a lost promise would keep it forever.
      resolveRef.current?.(false);
      resolveRef.current = resolve;
      setState({
        options: {
          title: opts.title ?? 'Confirm',
          message: opts.message,
          details: opts.details ?? null,
          note: opts.note ?? null,
          confirmLabel: opts.confirmLabel ?? 'Confirm',
          cancelLabel: opts.cancelLabel ?? 'Cancel',
          variant: opts.variant ?? 'danger',
          tertiaryLabel: opts.tertiaryLabel ?? null,
          onTertiary: opts.onTertiary ?? null,
          protection: opts.protection ?? null
        }
      });
    });
  }, []);

  const handleClose = useCallback((result: boolean) => {
    setState(null);
    resolveRef.current?.(result);
    resolveRef.current = null;
  }, []);

  const handleTertiary = useCallback(() => {
    const cb = state?.options.onTertiary;
    setState(null);
    resolveRef.current?.(false);
    resolveRef.current = null;
    cb?.();
  }, [state]);

  useEffect(() => {
    if (!state) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        handleClose(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [state, handleClose]);

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {state && (
        /*
         * The SHARED SHELL, not a hand-rolled copy of it, so the confirm gets the size scale, the
         * close button, the focus trap and the focus restore. `layer="top"` keeps it above a stack
         * modal, and `onClose` is required because `ConfirmProvider` mounts ABOVE `ModalProvider`
         * (`trpc.tsx`), so the shell's own stack close would be the context no-op here.
         */
        <Modal
          title={state.options.title}
          size="sm"
          layer="top"
          onClose={() => handleClose(false)}
          data-testid="confirm-modal"
        >
          <ModalContent>
            <div className="flex flex-col gap-3">
              {state.options.protection ? (
                <WriteProtectionNotice protection={state.options.protection} />
              ) : null}
              {/* `markIdentifiers` marks the `"quoted"` runs and drops the quotes. A ReactNode
                  message is passed through — see `protectionNotice.tsx`. */}
              <div className="text-sm leading-relaxed text-foreground-secondary">
                {markIdentifiers(state.options.message)}
              </div>
              {/* `details` keeps its weight: a host key's fingerprint or a lockout warning is the
                  fact the user must read. It takes the question's size and colour, so it does not
                  read before the question. */}
              {state.options.details ? (
                <div className="text-sm leading-relaxed text-foreground-secondary">
                  {state.options.details}
                </div>
              ) : null}
              {/* A side note is smaller than the question. */}
              {state.options.note ? (
                <div className="text-xs leading-relaxed text-foreground-tertiary">
                  {state.options.note}
                </div>
              ) : null}
            </div>
          </ModalContent>
          <ModalFooter
            onCancel={() => handleClose(false)}
            cancelLabel={state.options.cancelLabel}
            /*
             * Ghost, so the destructive button is the heavier one: the confirm's `danger` is a
             * transparent outline and the default Cancel is a filled `secondary`. Not a red fill on
             * the confirm, because no theme guarantees a readable on-error text token.
             */
            cancelVariant="ghost"
            leftContent={
              state.options.tertiaryLabel && state.options.onTertiary ? (
                <Button
                  variant="ghost"
                  onClick={handleTertiary}
                  size="sm"
                  data-testid="confirm-tertiary-btn"
                >
                  {state.options.tertiaryLabel}
                </Button>
              ) : undefined
            }
          >
            <Button
              variant={state.options.variant}
              onClick={() => handleClose(true)}
              size="sm"
              data-testid="confirm-ok-btn"
            >
              {state.options.confirmLabel}
            </Button>
          </ModalFooter>
        </Modal>
      )}
    </ConfirmContext.Provider>
  );
};
