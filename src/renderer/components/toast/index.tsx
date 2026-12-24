import { Button } from '@renderer/primitives/form/button';
import { cn } from '@renderer/utils/cn';
import type React from 'react';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  IoAlertCircleOutline,
  IoCheckmarkCircleOutline,
  IoClose,
  IoCloseCircleOutline,
  IoInformationCircleOutline
} from 'react-icons/io5';
import { MdSmartToy } from 'react-icons/md';

type ToastType = 'success' | 'error' | 'info' | 'warning';

/** `'mcp'` marks a toast an AI client caused, so it is never mistaken for the user's. */
type ToastSource = 'mcp';

/** A toast's action: its button label and what a click does. */
interface ToastAction {
  label: string;
  /** Runs once. A rejection or a throw shows an error toast with its message. */
  onClick: () => void | Promise<void>;
  /** The click leaves the toast up and the action may run again. */
  keepOpen?: boolean;
}

interface ToastOptions {
  source?: ToastSource;
  /** A machine string such as a driver error, set under the message rather than after a colon. */
  detail?: string;
  /** One button beside Dismiss. A toast with an action does not expire; Alt+Z runs the newest. */
  action?: ToastAction;
  /** A second button; with two, both go on a row under the message. */
  secondaryAction?: ToastAction;
  /** A keyed toast replaces the one with the same key; `dismiss(key)` removes it. */
  key?: string;
}

interface Toast {
  id: string;
  type: ToastType;
  message: string;
  duration: number;
  source?: ToastSource;
  detail?: string;
  action?: ToastAction;
  secondaryAction?: ToastAction;
  key?: string;
}

/** `duration` is optional at the call site; the options object may be given in its place. */
type DurationOrOptions = number | ToastOptions;

interface ToastContextValue {
  showToast: (
    message: string,
    type?: ToastType,
    duration?: DurationOrOptions,
    opts?: ToastOptions
  ) => void;
  success: (message: string, duration?: DurationOrOptions, opts?: ToastOptions) => void;
  error: (message: string, duration?: DurationOrOptions, opts?: ToastOptions) => void;
  info: (message: string, duration?: DurationOrOptions, opts?: ToastOptions) => void;
  warning: (message: string, duration?: DurationOrOptions, opts?: ToastOptions) => void;
  /** Take down the toast with this key, if one is on screen. */
  dismiss: (key: string) => void;
  /** Run the newest toast's action. False when no toast on screen has one. */
  runNewestAction: () => boolean;
}

/** Duration by type: an error gets twice a confirmation's time. No countdown bar. */
const DEFAULT_DURATION_MS: Record<ToastType, number> = {
  success: 4000,
  info: 4000,
  warning: 6000,
  error: 8000
};

/** The exit in ms; `main.css` repeats it and `toastExitTiming.client.test.ts` checks they match. */
export const TOAST_EXIT_MS = 200;

const ToastContext = createContext<ToastContextValue | undefined>(undefined);

export const useToast = () => {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return context;
};

/** For a view whose toast is optional, so it renders without a provider. */
export const useOptionalToast = (): ToastContextValue | undefined => useContext(ToastContext);

/** An action's error: its message, trimmed, or none. */
const actionErrorDetail = (error: unknown): string | undefined =>
  error instanceof Error && error.message.trim() ? error.message.trim() : undefined;

const ToastItem: React.FC<{
  toast: Toast;
  onClose: (id: string) => void;
  /** An action that threw or rejected: the provider shows it as an error toast. */
  onActionError: (label: string, error: unknown) => void;
  /** Hands the provider this toast's action runner, for the toast-action shortcut. */
  registerAction: (id: string, run: (() => void) | null) => void;
}> = ({ toast, onClose, onActionError, registerAction }) => {
  const [isExiting, setIsExiting] = useState(false);
  /** Held by a pointer over the toast, or by focus inside it. */
  const [isHeld, setIsHeld] = useState(false);
  const remainingRef = useRef(toast.duration);
  const startedAtRef = useRef(Date.now());

  const handleClose = useCallback(() => {
    setIsExiting(true);
    setTimeout(() => onClose(toast.id), TOAST_EXIT_MS);
  }, [toast.id, onClose]);

  /** Runs once: the ref guards a double click before re-render. `finally` closes the toast. */
  const actionUsedRef = useRef(false);
  const [actionUsed, setActionUsed] = useState(false);
  /** A `keepOpen` action runs on each click and leaves the toast up; the others run once. */
  const runAction = async (action: ToastAction | undefined = toast.action) => {
    if (!action) return;
    if (action.keepOpen) {
      try {
        await action.onClick();
      } catch (error) {
        onActionError(action.label, error);
      }
      return;
    }
    if (actionUsedRef.current) return;
    actionUsedRef.current = true;
    setActionUsed(true);
    try {
      await action.onClick();
    } catch (error) {
      onActionError(action.label, error);
    } finally {
      handleClose();
    }
  };
  // The latest runner, so the provider's shortcut always runs this render's closure.
  const runActionRef = useRef(runAction);
  runActionRef.current = runAction;
  const hasAction = toast.action !== undefined;
  useEffect(() => {
    if (!hasAction) return;
    registerAction(toast.id, () => void runActionRef.current());
    return () => registerAction(toast.id, null);
  }, [hasAction, toast.id, registerAction]);

  useEffect(() => {
    if (toast.duration <= 0 || isExiting) return;
    if (isHeld) {
      remainingRef.current -= Date.now() - startedAtRef.current;
      return;
    }
    startedAtRef.current = Date.now();
    const timer = setTimeout(handleClose, Math.max(0, remainingRef.current));
    return () => clearTimeout(timer);
  }, [toast.duration, isHeld, isExiting, handleClose]);

  /** Outline glyphs, so the sentence leads; the warning circle keeps the four marks one family. */
  const config = {
    success: { icon: <IoCheckmarkCircleOutline size={16} />, text: 'text-success' },
    error: { icon: <IoCloseCircleOutline size={16} />, text: 'text-error' },
    info: { icon: <IoInformationCircleOutline size={16} />, text: 'text-info' },
    warning: { icon: <IoAlertCircleOutline size={16} />, text: 'text-warning' }
  };

  const c = config[toast.type];
  /** Two actions go on a row under the message; one sits beside it. */
  const actionRow = toast.action !== undefined && toast.secondaryAction !== undefined;
  const hasDetail = Boolean(toast.detail) || actionRow;
  const actionButton = (action: ToastAction, variant: 'tint' | 'secondary', testId: string) => (
    <Button
      variant={variant}
      size="xs"
      data-testid={testId}
      disabled={!action.keepOpen && actionUsed}
      aria-keyshortcuts={action === toast.action ? 'Alt+Z' : undefined}
      onClick={() => void runAction(action)}
    >
      {action.label}
    </Button>
  );

  /** `alert` only for errors and warnings, so routine toasts do not interrupt a screen reader. */
  const role = toast.type === 'error' || toast.type === 'warning' ? 'alert' : 'status';

  return (
    /* The slot collapses from 1fr to 0fr on exit, so the toasts below slide up. */
    <div className={cn('toast-slot', isExiting && 'toast-slot--leaving')}>
      <div className="toast-slot__clip">
        {/* biome-ignore lint/a11y/noStaticElementInteractions: the element is NOT static -- it carries `role` -- but the role is computed from the toast type, so the rule cannot resolve it and reports the div as bare. */}
        {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: the handlers pause the dismiss timer while a pointer is over the toast or while focus is inside it. A status region is the right role for an announcement, and pausing is not an interaction with it -- the keyboard equivalent is focus, which is wired here, so no gesture is mouse-only. */}
        <div
          className={cn(
            'toast-item relative rounded-md w-full',
            /* The step that floating panels use: the surface step is the elevation. */
            'bg-background-tertiary border border-border',
            isExiting ? 'toast-exit' : 'toast-enter'
          )}
          role={role}
          data-testid={`toast-${toast.type}`}
          onMouseEnter={() => setIsHeld(true)}
          onMouseLeave={() => setIsHeld(false)}
          onFocus={() => setIsHeld(true)}
          onBlur={() => setIsHeld(false)}
        >
          <div
            className={cn(
              'grid gap-x-2.5 py-2.5 pl-3 pr-2.5',
              toast.action && !actionRow
                ? 'grid-cols-[16px_minmax(0,1fr)_auto_24px]'
                : 'grid-cols-[16px_minmax(0,1fr)_24px]',
              hasDetail ? 'items-start' : 'items-center'
            )}
          >
            <span className={cn('flex-shrink-0', hasDetail && 'mt-px', c.text)}>{c.icon}</span>

            <div className="min-w-0">
              <p
                className={cn(
                  'text-[13px] leading-[1.45] text-foreground',
                  // Weight arrives only WITH the split. A one-line confirmation set in medium is
                  // just a louder confirmation; against a detail line it is a heading.
                  hasDetail && 'font-medium'
                )}
              >
                {/* The robot marks an AI-caused toast, in a quiet colour: only the status mark
                    carries colour. */}
                {toast.source === 'mcp' && (
                  <span
                    className="inline-flex items-center align-[-2px] mr-1 text-foreground-secondary"
                    role="img"
                    aria-label="Sent by an AI client over MCP"
                    title="Sent by an AI client over MCP"
                    data-testid="toast-ai-marker"
                  >
                    <MdSmartToy size={12} />
                  </span>
                )}
                {toast.message}
                {/* The action, said: a screen reader hears that Undo can be done, and the
                    toast stays until it is done or dismissed. */}
                {toast.action && (
                  <span className="sr-only">
                    . {toast.action.label}
                    {toast.secondaryAction ? ` and ${toast.secondaryAction.label} are` : ' is'}{' '}
                    available.
                  </span>
                )}
              </p>

              {/* The machine's own words, set in the mono face so they read as quoted rather than
                  as our prose. */}
              {toast.detail && (
                <p
                  className="mt-0.5 font-mono text-[11.5px] leading-[1.4] text-foreground-secondary break-words"
                  data-testid="toast-detail"
                >
                  {toast.detail}
                </p>
              )}

              {actionRow && toast.action && toast.secondaryAction && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {actionButton(toast.action, 'tint', 'toast-action')}
                  {actionButton(toast.secondaryAction, 'secondary', 'toast-secondary-action')}
                </div>
              )}
            </div>

            {/* The action is the thing that happens next, so it takes the primary colour on a
                wash (`tint`), the main action of a band. It runs once and closes the toast. */}
            {toast.action && !actionRow && actionButton(toast.action, 'tint', 'toast-action')}

            {/* Always visible, for keyboard users and sticky toasts. */}
            <button
              type="button"
              onClick={handleClose}
              className="toast-close-btn grid h-6 w-6 place-items-center rounded transition-colors duration-150 text-foreground-tertiary hover:bg-hover hover:text-foreground"
              aria-label="Dismiss"
            >
              <IoClose size={14} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export const ToastProvider: React.FC<React.PropsWithChildren> = ({ children }) => {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  /** The action runners of the toasts on screen, by id, in the order they were shown. */
  const actionRunners = useRef(new Map<string, () => void>());
  const registerAction = useCallback((id: string, run: (() => void) | null) => {
    if (run) actionRunners.current.set(id, run);
    else actionRunners.current.delete(id);
  }, []);
  const runNewestAction = useCallback((): boolean => {
    const runners = [...actionRunners.current.values()];
    const newest = runners.at(-1);
    if (!newest) return false;
    newest();
    return true;
  }, []);

  const dismiss = useCallback((key: string) => {
    setToasts((prev) => prev.filter((toast) => toast.key !== key));
  }, []);

  const showToast = useCallback(
    (
      message: string,
      type: ToastType = 'info',
      duration?: DurationOrOptions,
      opts?: ToastOptions
    ) => {
      // The second argument takes either shape, so a call site that only wants `detail` does not
      // have to pass `undefined` past a duration it has no opinion about.
      const options = typeof duration === 'object' ? duration : opts;
      const asked = typeof duration === 'number' ? duration : DEFAULT_DURATION_MS[type];
      // A toast with an action does not expire by time: its button may take a pointer or many
      // Tab stops to reach.
      const ms = options?.action ? 0 : asked;
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((all) => {
        // A toast with a key replaces the one on screen with the same key.
        const prev = options?.key ? all.filter((t) => t.key !== options.key) : all;
        if (prev.length < 5) return [...prev, { id, type, message, duration: ms, ...options }];
        /* Over the cap, drop the oldest non-error, so a failure stays on screen. */
        const victim = prev.findIndex((t) => t.type !== 'error');
        const kept = victim === -1 ? prev.slice(1) : prev.toSpliced(victim, 1);
        return [...kept, { id, type, message, duration: ms, ...options }];
      });
    },
    []
  );

  /** A toast's action threw or rejected: say so, with its message under it. */
  const handleActionError = useCallback(
    (label: string, error: unknown) => {
      const detail = actionErrorDetail(error);
      showToast(`${label} failed`, 'error', detail ? { detail } : undefined);
    },
    [showToast]
  );

  const success = useCallback(
    (message: string, duration?: DurationOrOptions, opts?: ToastOptions) =>
      showToast(message, 'success', duration, opts),
    [showToast]
  );

  const error = useCallback(
    (message: string, duration?: DurationOrOptions, opts?: ToastOptions) =>
      showToast(message, 'error', duration, opts),
    [showToast]
  );

  const info = useCallback(
    (message: string, duration?: DurationOrOptions, opts?: ToastOptions) =>
      showToast(message, 'info', duration, opts),
    [showToast]
  );

  const warning = useCallback(
    (message: string, duration?: DurationOrOptions, opts?: ToastOptions) =>
      showToast(message, 'warning', duration, opts),
    [showToast]
  );

  /*
   * One column width, newest at the bottom. The stack publishes its height so the TipBar sits
   * above it (`features/tips/index.tsx`).
   */
  const stackRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = stackRef.current;
    if (!node) return;
    const publish = () => {
      const height = toasts.length === 0 ? 0 : node.getBoundingClientRect().height;
      document.documentElement.style.setProperty('--toast-stack-height', `${height}px`);
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(node);
    return () => observer.disconnect();
  }, [toasts.length]);

  return (
    <ToastContext.Provider
      value={{ showToast, success, error, info, warning, dismiss, runNewestAction }}
    >
      {children}
      {createPortal(
        <div
          ref={stackRef}
          className="fixed bottom-8 left-1/2 -translate-x-1/2 z-toast flex w-[360px] max-w-[calc(100vw-2rem)] flex-col items-stretch"
          data-testid="toast-container"
        >
          {toasts.map((toast) => (
            <ToastItem
              key={toast.id}
              toast={toast}
              onClose={removeToast}
              onActionError={handleActionError}
              registerAction={registerAction}
            />
          ))}
        </div>,
        document.body
      )}
    </ToastContext.Provider>
  );
};
