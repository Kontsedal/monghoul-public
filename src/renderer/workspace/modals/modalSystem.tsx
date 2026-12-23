import { ErrorBoundary } from '@renderer/components/errorBoundary';
import { claimEscape } from '@renderer/keybindings/escapeClaims';
import { Button } from '@renderer/primitives/form/button';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import type { ModalPropsMap } from '@renderer/workspace/modals/modalProps';
import { publishTopModal } from '@renderer/workspace/modals/modalStack';
import React, { useCallback, useEffect, useId, useLayoutEffect, useRef } from 'react';
import { IoClose } from 'react-icons/io5';

type ModalConfig = {
  id: string;
  content: React.ReactNode;
  /** A registry open's props. Absent for the legacy eager-JSX form, which has no controller. */
  props?: Record<string, unknown>;
  /** The open's order, so a window that loads first still stacks under later opens. */
  order: number;
};

/** How a registry open goes on the stack. */
interface RegistryOpenOptions {
  /** Read when the window goes on the stack; false drops the open, since its controller is gone. */
  live?: () => boolean;
}

// Legacy:   openModal({ id: 'foo', content: <Foo /> })
// Registry: openModal('create-index', { connectionId: '...' })

type OpenModalFn = {
  (config: { id: string; content: React.ReactNode }): () => void;
  <K extends keyof ModalPropsMap>(
    id: K,
    props: ModalPropsMap[K],
    options?: RegistryOpenOptions
  ): () => void;
};

/** The stack with `config` put under the first entry opened after it. */
function placeInOrder(stack: ModalConfig[], config: ModalConfig): ModalConfig[] {
  const at = stack.findIndex((entry) => entry.order > config.order);
  if (at === -1) return [...stack, config];
  return [...stack.slice(0, at), config, ...stack.slice(at)];
}

const ModalContext = React.createContext({
  modals: [] as ModalConfig[],
  openModal: (() => () => {}) as OpenModalFn,
  closeModal: (_id: string) => {},
  closeAllModals: () => {}
});

export const useModals = () => {
  return React.useContext(ModalContext);
};

/**
 * What a mounted modal knows about itself. `onClose` and `layer` come through context for a modal
 * not on the stack, so a registry component renders elsewhere without changing.
 */
interface ModalSettings {
  id: string;
  onClose?: () => void;
  layer?: 'stack' | 'top';
}

const ModalSettingsContext = React.createContext<ModalSettings>({
  id: ''
});

export const useModalSettings = () => {
  return React.useContext(ModalSettingsContext);
};

export const ModalSettingsProvider: React.FC<React.PropsWithChildren<ModalSettings>> = ({
  id,
  onClose,
  layer,
  children
}) => {
  const value = React.useMemo(() => ({ id, onClose, layer }), [id, onClose, layer]);
  return <ModalSettingsContext.Provider value={value}>{children}</ModalSettingsContext.Provider>;
};

/** What turns `openModal('id', props)` into an element — `resolveRegistryModal`, in the app. */
export type ModalResolver = (id: string, props: Record<string, unknown>) => React.ReactNode | null;

let installedResolver: ModalResolver | null = null;

/**
 * Install the app's resolver. Naming the catalog in `trpc.tsx` would make every window await all
 * modals and Monaco, so `workspace/modals/install.tsx` installs it. A prop still wins, for tests.
 */
export function installModalResolver(resolver: ModalResolver): void {
  installedResolver = resolver;
}

/** Loads a registry modal before it opens; null keeps the open synchronous. */
export type ModalLoader = (id: string) => Promise<void> | null;

let installedLoader: ModalLoader | null = null;

/** The first frame of a window is the whole window: `openModal` waits for the load. */
export function installModalLoader(loader: ModalLoader): void {
  installedLoader = loader;
}

/** Test-only: back to no resolver and no loader. */
export function __resetModalResolverForTest(): void {
  installedResolver = null;
  installedLoader = null;
}

/**
 * Replaces a modal that threw, on the modal scrim; the app behind is fine. Closing clears the
 * stack, since the crashed modal may have covered others.
 */
const ModalCrashFallback: React.FC<{ onClose: () => void }> = ({ onClose }) => (
  <div
    className="fixed inset-0 z-modal flex items-center justify-center p-4"
    style={{ backgroundColor: 'color-mix(in srgb, black 45%, transparent)' }}
  >
    <div
      role="alertdialog"
      aria-label="This window could not be opened"
      data-testid="modal-crash-fallback"
      className="max-w-sm w-full rounded-lg border p-4 flex flex-col gap-2"
      style={{
        backgroundColor: 'var(--color-background-secondary)',
        borderColor: 'var(--color-border)'
      }}
    >
      <h2 className="text-sm font-semibold" style={{ color: 'var(--color-foreground)' }}>
        This window could not be opened
      </h2>
      <p className="text-xs leading-relaxed" style={{ color: 'var(--color-foreground-secondary)' }}>
        Something went wrong while rendering it. The rest of the app is unaffected — close this and
        try again, or export diagnostics from Help if it keeps happening.
      </p>
      <button
        type="button"
        onClick={onClose}
        autoFocus
        className="self-end mt-1 px-3 py-1.5 text-xs font-medium rounded-lg cursor-pointer"
        style={{ backgroundColor: 'var(--color-action)', color: 'var(--color-action-text)' }}
      >
        Close
      </button>
    </div>
  </div>
);

export const ModalProvider: React.FC<React.PropsWithChildren<{ resolveModal?: ModalResolver }>> = ({
  resolveModal,
  children
}) => {
  const [modals, setModals] = React.useState<ModalConfig[]>([]);
  /** Windows waiting for their load, with their latest open's token; a close drops the entry. */
  const pendingOpens = useRef(new Map<string, symbol>());
  /** The count of opens so far, which gives each open its `order`. */
  const openCount = useRef(0);

  const closeModal = (id: string) => {
    pendingOpens.current.delete(id);
    setModals((prev) => prev.filter((modal) => modal.id !== id));
  };

  const place = (config: ModalConfig) => {
    setModals((prev) => placeInOrder(prev, config));
  };

  /** A registry open: at once, or after the window's load when it loads on its first open. */
  const openRegistry = (
    id: string,
    props: Record<string, unknown>,
    order: number,
    live: () => boolean
  ): (() => void) => {
    const load = installedLoader?.(id) ?? null;
    if (load) {
      const token = Symbol(id);
      pendingOpens.current.set(id, token);
      const latest = () => {
        if (pendingOpens.current.get(id) !== token) return false;
        pendingOpens.current.delete(id);
        return true;
      };
      load.then(
        () => {
          if (latest() && live()) openRegistry(id, props, order, live);
        },
        (error: unknown) => {
          if (!latest() || !live()) return;
          // The failure takes the window's own id, so its Close is the window's close.
          const reason = error instanceof Error ? error.message : String(error);
          const retry = () => {
            closeModal(id);
            openModal(id as keyof ModalPropsMap, props as never);
          };
          place({ id, order, content: <ModalLoadFailure reason={reason} onRetry={retry} /> });
        }
      );
      return () => closeModal(id);
    }
    const content = (resolveModal ?? installedResolver)?.(id, props) ?? null;
    if (!content) {
      console.error(`Modal "${id}" is not registered. Did you add it to the registry?`);
      return () => {};
    }
    place({ id, content, props, order });
    return () => closeModal(id);
  };

  const openModal: OpenModalFn = ((...args: unknown[]) => {
    openCount.current += 1;
    const order = openCount.current;
    if (typeof args[0] === 'string') {
      // Registry-based: openModal('modal-id', { ...props }, options?)
      const options = args[2] as RegistryOpenOptions | undefined;
      return openRegistry(
        args[0],
        (args[1] as Record<string, unknown> | undefined) ?? {},
        order,
        options?.live ?? (() => true)
      );
    }
    // Legacy: openModal({ id, content })
    const { id, content } = args[0] as { id: string; content: React.ReactNode };
    place({ id, content, order });
    return () => closeModal(id);
  }) as OpenModalFn;

  const closeAllModals = () => {
    pendingOpens.current.clear();
    setModals([]);
  };

  const lastModal = modals.length > 0 ? modals[modals.length - 1] : null;

  /**
   * Publish the top entry so the controller tree owns one controller per mounted modal. A layout
   * effect, so it exists before the modal's own layout effects.
   */
  useLayoutEffect(() => {
    publishTopModal(lastModal?.props ? { id: lastModal.id, props: lastModal.props } : null);
  }, [lastModal?.id, lastModal?.props]);

  return (
    <ModalContext.Provider value={{ modals, openModal, closeModal, closeAllModals }}>
      {children}
      {/*
        `ModalProvider` mounts above the app's `ErrorBoundary`, so without this a modal's throw
        blanks the whole window. Keyed by modal id, so the error does not outlive its modal.
      */}
      <ErrorBoundary
        key={lastModal?.id ?? '#none'}
        fallback={<ModalCrashFallback onClose={closeAllModals} />}
      >
        <ModalSettingsProvider id={lastModal?.id || ''}>{lastModal?.content}</ModalSettingsProvider>
      </ErrorBoundary>
    </ModalContext.Provider>
  );
};

/** Replaces a window whose modules did not load; Escape closes it, Retry loads again. */
function ModalLoadFailure({ reason, onRetry }: { reason: string; onRetry: () => void }) {
  const { id } = useModalSettings();
  const { closeModal } = useModals();
  return (
    <Modal title="This window did not load" size="sm" data-testid="modal-load-failure">
      <ModalContent>
        <p className="text-xs leading-relaxed text-foreground-secondary">
          The app could not load this window: {reason}. Retry loads it again. If it still fails,
          restart Monghoul.
        </p>
      </ModalContent>
      <ModalFooter onCancel={() => closeModal(id)} cancelLabel="Close">
        <Button data-testid="modal-load-retry" onClick={onRetry} variant="primary" size="sm">
          Retry
        </Button>
      </ModalFooter>
    </Modal>
  );
}

export type ModalSize = 'sm' | 'md' | 'lg' | 'xl';

/**
 * One width scale: every size is `w-full` with a gutter. Under 25rem the edge drops to 8px, where
 * the form has already stacked below the 24rem `modal` container floor.
 */
const MODAL_EDGE = 'mx-4 max-[25rem]:mx-2';
const MODAL_WIDTHS: Record<ModalSize, string> = {
  sm: `w-full max-w-md ${MODAL_EDGE}`,
  md: `w-full max-w-2xl ${MODAL_EDGE}`,
  lg: `w-full max-w-4xl ${MODAL_EDGE}`,
  xl: `w-full max-w-6xl ${MODAL_EDGE}`
};

export const Modal: React.FC<
  React.PropsWithChildren<{
    title: string;
    /**
     * A quieter line under the title, such as `Model Context Protocol`. Not in `aria-labelledby`.
     */
    subtitle?: string;
    size?: ModalSize;
    fullHeight?: boolean;
    /** Whether Escape, backdrop and close dismiss it; `false` while a long task runs. */
    dismissable?: boolean;
    /**
     * For a dialog not on the stack: confirm and password prompts mount above `ModalProvider`, so
     * a stack close would do nothing.
     */
    onClose?: () => void;
    /**
     * `top` is the confirm and password prompt layer; a registry modal inherits it from context.
     */
    layer?: 'stack' | 'top';
    headerExtra?: React.ReactNode;
    'data-testid'?: string;
  }>
> = ({
  title,
  subtitle,
  size = 'md',
  fullHeight = false,
  dismissable = true,
  onClose,
  layer,
  headerExtra,
  children,
  ...rest
}) => {
  const settings = useModalSettings();
  const { id } = settings;
  const { closeModal } = useModals();
  // Prop first, then what the host put in context (an overlay modal), then the stack.
  const contextClose = settings.onClose;
  const dismiss = useCallback(() => {
    const close = onClose ?? contextClose;
    if (close) close();
    else closeModal(id);
  }, [onClose, contextClose, closeModal, id]);
  const resolvedLayer = layer ?? settings.layer ?? 'stack';
  const mouseDownOnBackdrop = useRef(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  /**
   * Captured during the first render: by the mount effect a child's `autoFocus` has already moved
   * focus into the modal.
   */
  const previousFocusRef = useRef<Element | null>(document.activeElement);
  const titleId = useId();

  const widthClass = `${MODAL_WIDTHS[size]}${fullHeight ? ' h-[calc(100vh-6rem)]' : ''}`;

  // Focus trap: save previous focus, restore on unmount
  useEffect(() => {
    const dialog = dialogRef.current;
    /*
     * Leave focus alone if a child already claimed it; otherwise prefer a real input, then the
     * dialog itself, never the close button.
     */
    if (dialog && !dialog.contains(document.activeElement)) {
      const preferred = dialog.querySelector<HTMLElement>(
        '[data-modal-initial-focus], input:not([disabled]), select:not([disabled]), textarea:not([disabled])'
      );
      (preferred ?? dialog).focus();
    }
    return () => {
      (previousFocusRef.current as HTMLElement)?.focus?.();
    };
  }, []);

  /*
   * Escape through the app dispatcher's claims, newest first (`keybindings/escapeClaims.ts`). A
   * layout effect, so a popup opening in the same commit claims above it. A locked modal takes
   * the key and does nothing, or the fallback would close every modal.
   */
  const escapeStateRef = useRef({ dismissable, dismiss });
  escapeStateRef.current = { dismissable, dismiss };
  useLayoutEffect(
    () =>
      claimEscape(() => {
        if (escapeStateRef.current.dismissable) escapeStateRef.current.dismiss();
        return true;
      }),
    []
  );

  // Escape to dismiss, and the Tab/Shift+Tab focus cycle.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      /*
       * Only without a keybinding dispatcher, as in a component test. Scoped to the dialog, never
       * `document`, where the confirm and password layers listen too.
       */
      if (e.key === 'Escape') {
        if (!dismissable) return;
        e.preventDefault();
        e.stopPropagation();
        dismiss();
        return;
      }
      if (e.key !== 'Tab') return;
      const focusableEls = dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      if (focusableEls.length === 0) return;
      const first = focusableEls[0]!;
      const last = focusableEls[focusableEls.length - 1]!;

      if (e.shiftKey) {
        if (document.activeElement === first) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    dialog.addEventListener('keydown', handleKeyDown);
    return () => dialog.removeEventListener('keydown', handleKeyDown);
  }, [dismissable, dismiss]);

  return (
    // The dimmer is decoration; the click-outside dismiss below is a convenience duplicating the
    // Escape handler on the dialog.
    // biome-ignore lint/a11y/noStaticElementInteractions: a decorative dimmer. role=presentation satisfies the other two rules but this one counts the element as static regardless, so the click-outside-to-dismiss idiom cannot be made clean here -- only stated. The keyboard equivalent is the dialog's own Escape handler.
    <div
      role="presentation"
      /*
       * `overflow-y-auto` so a tall dialog scrolls; `items-start` so a tall child is not cut at
       * both
       * ends. The horizontal axis stays clipped.
       */
      className={`fixed inset-0 flex items-start justify-center ${
        resolvedLayer === 'top' ? 'z-modal-top' : 'z-modal'
      } backdrop-blur-sm pt-12 overflow-y-auto overflow-x-hidden`}
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.3)' }}
      onMouseDown={(e) => {
        mouseDownOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (dismissable && e.target === e.currentTarget && mouseDownOnBackdrop.current) dismiss();
        mouseDownOnBackdrop.current = false;
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        /* Focusable but not tabbable, so a click on the body keeps focus and Escape inside. */
        tabIndex={-1}
        /*
         * An edge and a shadow, because a dialog floats over the whole app (`.wiki/guides/ui-guide.md`).
         * `@container/modal` lets form primitives stack below the modal floor.
         */
        className={`@container/modal rounded-lg shadow-md border ${widthClass} overflow-hidden transform max-h-[calc(100vh-6rem)] flex flex-col mb-12`}
        style={{
          backgroundColor: 'var(--color-background-tertiary)',
          borderColor: 'var(--color-border)'
        }}
        {...rest}
      >
        <div
          className="px-4 py-2.5 border-b flex items-center justify-between flex-shrink-0 backdrop-blur-sm sticky top-0 z-10"
          style={{
            backgroundColor: 'var(--color-background-tertiary)',
            borderColor: 'var(--color-border)'
          }}
        >
          <div className="min-w-0">
            {/* A long title truncates in a narrow window; `title` recovers the full text. */}
            <h2
              id={titleId}
              className="text-sm font-semibold truncate"
              title={title}
              style={{ color: 'var(--color-foreground)' }}
            >
              {title}
            </h2>
            {subtitle && (
              <p
                className="text-10 leading-tight mt-px truncate"
                title={subtitle}
                style={{ color: 'var(--color-foreground-tertiary)' }}
                data-testid="modal-subtitle"
              >
                {subtitle}
              </p>
            )}
          </div>
          {headerExtra && <div className="flex items-center gap-2 ml-auto mr-2">{headerExtra}</div>}
          {/* Disabled while locked, so a locked task ends only through its own Cancel. */}
          <button
            type="button"
            onClick={dismiss}
            disabled={!dismissable}
            className="rounded p-1 transition-colors duration-200 bg-transparent text-foreground-tertiary enabled:hover:bg-hover enabled:hover:text-foreground-secondary disabled:opacity-50 disabled:cursor-not-allowed"
            aria-label="Close modal"
          >
            <IoClose size={18} />
          </button>
        </div>
        <div className="flex-1 flex flex-col min-h-0" style={{ color: 'var(--color-foreground)' }}>
          {children}
        </div>
      </div>
    </div>
  );
};
