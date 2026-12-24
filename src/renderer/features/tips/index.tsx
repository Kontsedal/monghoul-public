import { useQuery } from '@kontsedal/olas-react';
import { type ActionTip, TIP_MESSAGES, type TipKey } from '@renderer/features/tips/tipRegistry';
import { useUiReads } from '@renderer/hooks/useUiReads';
import { trpcClient } from '@renderer/platform/client';
import { Button } from '@renderer/primitives/form/button';
import { logger } from '@renderer/utils/logger';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { createPortal } from 'react-dom';
import { MdClose, MdLightbulbOutline } from 'react-icons/md';

interface TipContextValue {
  showTip: (key: TipKey) => void;
  offerTip: (tip: ActionTip) => boolean;
}

const TipContext = createContext<TipContextValue>({ showTip: () => {}, offerTip: () => false });

/** What the bar shows: a tip by its key, or a tip with buttons. */
type Shown = { kind: 'tip'; key: TipKey; message: string } | { kind: 'offer'; tip: ActionTip };

const TIP_DURATION = 12_000;

function TipBar({
  message,
  detail,
  actions,
  onDismiss,
  onExpire = onDismiss,
  closeLabel = 'Close'
}: {
  message: string;
  detail?: string | undefined;
  actions?: readonly { label: string; run(): void }[] | undefined;
  /** The close button. */
  onDismiss: () => void;
  /** The close button's name, when it does more than close. */
  closeLabel?: string;
  /** The countdown's end; the close button's action when absent. */
  onExpire?: () => void;
}) {
  const [progress, setProgress] = useState(100);
  // Hover and focus pause the countdown each on its own: leaving with the mouse keeps a focused
  // tip paused, and the time spent counts once.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const startRef = useRef(Date.now());
  const remainRef = useRef(TIP_DURATION);

  useEffect(() => {
    if (paused) return;
    startRef.current = Date.now();
    let raf: number;
    const tick = () => {
      const elapsed = Date.now() - startRef.current;
      const left = remainRef.current - elapsed;
      if (left <= 0) {
        onExpire();
        return;
      }
      setProgress((left / TIP_DURATION) * 100);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      // The countdown stops here only: what ran until now is spent.
      remainRef.current -= Date.now() - startRef.current;
    };
  }, [paused, onExpire]);

  return (
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: pause-on-hover over a rotating tip. The keyboard half is the paired onFocus/onBlur below; there is no interactive element for a "do not advance yet" gesture to be.
    // biome-ignore lint/a11y/noStaticElementInteractions: as above.
    <div
      className="tip-bar-in flex items-center gap-2.5 px-4 py-2.5 rounded-lg border backdrop-blur-md"
      style={{
        backgroundColor: 'color-mix(in srgb, var(--color-background-tertiary) 92%, transparent)',
        borderColor: 'var(--color-border)'
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      // Focus pauses too: the tip bar holds buttons, and React routes focus through
      // focusin/focusout, which bubble — so tabbing into it holds the tip open the way hovering
      // does. Without this the bar could advance out from under a keyboard user mid-read. A move
      // between two of its buttons is not a blur.
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <MdLightbulbOutline
        size={16}
        className="shrink-0"
        style={{ color: 'var(--color-primary)' }}
      />
      <span
        className="min-w-0 text-sm leading-relaxed [overflow-wrap:anywhere]"
        style={{ color: 'var(--color-foreground)' }}
      >
        {message}
        {detail && (
          <span className="block text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
            {detail}
          </span>
        )}
      </span>
      {actions && actions.length > 0 && (
        <span className="flex shrink-0 items-center gap-1.5">
          {actions.map((action, index) => (
            <Button
              key={action.label}
              size="xs"
              variant={index === 0 ? 'primary' : 'ghost'}
              onClick={action.run}
            >
              {action.label}
            </Button>
          ))}
        </span>
      )}
      <button
        type="button"
        onClick={onDismiss}
        aria-label={closeLabel}
        title={closeLabel}
        className="shrink-0 p-0.5 rounded transition-colors text-foreground-tertiary hover:text-foreground hover:bg-hover"
      >
        <MdClose size={14} />
      </button>
      {/* Progress bar */}
      <div
        className="absolute bottom-0 left-0 right-0 h-px rounded-b-lg overflow-hidden"
        style={{ opacity: 0.5 }}
      >
        <div
          className="h-full transition-none"
          style={{
            width: `${progress}%`,
            backgroundColor: 'var(--color-primary)'
          }}
        />
      </div>
    </div>
  );
}

const SHOW_DELAY = 2000;

/** A tip with buttons: its close button keeps the answer, as Not now does. */
const OFFER_CLOSE_LABEL = 'Close and do not offer again';

export const TipProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  // Both reads are olas-owned, off the root's `ui` subscriptions (`data/uiReads.ts`).
  const { data: tipsEnabled } = useQuery(useUiReads().tipsEnabled);
  const { data: serverDismissed } = useQuery(useUiReads().dismissedTips);

  const [currentTip, setCurrentTip] = useState<Shown | null>(null);
  const [localDismissed, setLocalDismissed] = useState<Set<string>>(new Set());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Merge server + local dismissed sets
  const dismissed = useMemo(() => {
    const set = new Set(localDismissed);
    if (serverDismissed) for (const id of serverDismissed) set.add(id);
    return set;
  }, [serverDismissed, localDismissed]);

  /**
   * Tips asked for before the two reads above have answered. The zoom hint asks on mount, which
   * is usually before the sidecar replies, and an ask dropped then is lost for the session. The
   * ask waits here, and the effect below runs it against the real setting and dismissed set.
   */
  const earlyAsks = useRef<TipKey[]>([]);
  const settingsKnown = tipsEnabled !== undefined && serverDismissed !== undefined;

  const showTip = useCallback(
    (key: TipKey) => {
      if (!settingsKnown) {
        if (!earlyAsks.current.includes(key)) earlyAsks.current.push(key);
        return;
      }
      if (!tipsEnabled) return;
      if (dismissed.has(key)) return;
      if (currentTip) return; // one at a time
      if (timerRef.current) return; // already pending

      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        // Re-check after delay (tip might have been shown/dismissed)
        setCurrentTip((prev) => {
          if (prev) return prev;
          return { kind: 'tip', key, message: TIP_MESSAGES[key] };
        });
      }, SHOW_DELAY);
    },
    [settingsKnown, tipsEnabled, dismissed, currentTip]
  );

  // The settings arrived: run what was asked early. The first one wins the slot, as two asks
  // made together always did.
  useEffect(() => {
    if (!settingsKnown || earlyAsks.current.length === 0) return;
    const asks = earlyAsks.current;
    earlyAsks.current = [];
    for (const key of asks) showTip(key);
  }, [settingsKnown, showTip]);

  /**
   * A tip with buttons: the same switch, the same one-at-a-time rule and the same delay
   * as a tip, and no dismissed set, because its caller keeps what an answer means.
   */
  const offerTip = useCallback(
    (tip: ActionTip): boolean => {
      if (!tipsEnabled || currentTip || timerRef.current) return false;
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setCurrentTip((prev) => prev ?? { kind: 'offer', tip });
      }, SHOW_DELAY);
      return true;
    },
    [tipsEnabled, currentTip]
  );

  // The countdown's end closes a tip with buttons and answers nothing.
  const handleExpire = useCallback(() => setCurrentTip(null), []);

  const handleDismiss = useCallback(() => {
    if (!currentTip) return;
    if (currentTip.kind === 'offer') {
      setCurrentTip(null);
      currentTip.tip.onClose();
      return;
    }
    const { key } = currentTip;
    setCurrentTip(null);
    setLocalDismissed((prev) => new Set(prev).add(key));
    // Persist through the vanilla client. The optimistic `localDismissed` above is the source of
    // truth, so nothing invalidates the read.
    trpcClient.uiState.dismissTip
      .mutate({ tipId: key })
      .catch((err: unknown) => logger.error('Failed to persist dismissed tip', err));
  }, [currentTip]);

  // Cleanup timer on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  return (
    <TipContext.Provider value={{ showTip, offerTip }}>
      {children}
      {currentTip &&
        createPortal(
          <div
            className="fixed z-tip flex justify-center px-4 pointer-events-none"
            /* Above whatever the toast stack is currently occupying — both claim bottom-centre,
               and the toast wins the z-order. `--toast-stack-height` is `0px` with no toasts up,
               so an undisturbed tip sits at its usual place. The 6px matches the gap
               between two stacked toasts. */
            style={{
              bottom: 'calc(32px + var(--toast-stack-height, 0px) + 6px)',
              left: 0,
              right: 0
            }}
          >
            {/* A status, so a screen reader reads the tip when it shows. */}
            <output
              aria-live="polite"
              data-testid="tip-bar"
              className="pointer-events-auto relative block max-w-[600px]"
            >
              {currentTip.kind === 'tip' ? (
                <TipBar message={currentTip.message} onDismiss={handleDismiss} />
              ) : (
                <TipBar
                  message={currentTip.tip.message}
                  detail={currentTip.tip.detail}
                  actions={currentTip.tip.actions.map((action) => ({
                    label: action.label,
                    run: () => {
                      setCurrentTip(null);
                      action.run();
                    }
                  }))}
                  onDismiss={handleDismiss}
                  onExpire={handleExpire}
                  closeLabel={OFFER_CLOSE_LABEL}
                />
              )}
            </output>
          </div>,
          document.body
        )}
    </TipContext.Provider>
  );
};

export function useTip(key: TipKey) {
  const { showTip } = useContext(TipContext);
  return useCallback(() => showTip(key), [showTip, key]);
}

/**
 * The unbound dispatcher, for `ServiceBridge` — an olas controller picks its own tip key at call
 * time, so it cannot use `useTip(key)`'s pre-bound form. The context itself stays unexported; this
 * is the only other way in.
 */
export function useShowTip(): (key: TipKey) => void {
  return useContext(TipContext).showTip;
}

/** The dispatcher of a tip with buttons, for `ServiceBridge`. */
export function useOfferTip(): (tip: ActionTip) => boolean {
  return useContext(TipContext).offerTip;
}

export type { TipKey };
