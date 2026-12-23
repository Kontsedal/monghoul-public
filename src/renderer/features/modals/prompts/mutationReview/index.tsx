import type {
  MutationReviewChoice,
  MutationReviewView
} from '@renderer/platform/services/mutationReview';
import { logger } from '@renderer/utils/logger';
import type React from 'react';
import {
  Component,
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';

/**
 * The review of a grid batch: the provider that answers the caller, as the password prompt's
 * does, because the registry's modals cannot. It owns neither the draft nor the apply.
 *
 * The dialog itself (`mutationReviewDialog.tsx`) loads only while a review is open: the provider
 * sits in the boot tree (`trpc.tsx`), and the boot budget has no room for a dialog nobody opened.
 */

const MutationReviewDialog = lazy(() =>
  import('./mutationReviewDialog').then((m) => ({ default: m.MutationReviewDialog }))
);

/**
 * A dialog that fails to load or to draw answers Back, so the review settles and the tab can
 * close and run again; the draft stays.
 */
class ReviewBoundary extends Component<
  { onError: () => void; children: React.ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: Error): void {
    logger.error('The review dialog failed', error);
    this.props.onError();
  }

  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * The review without one change, for the moment after its Discard: the row leaves the table at
 * once, and the counts follow, while the caller prepares the rest again.
 */
function withoutChange(view: MutationReviewView, changeIndex: number): MutationReviewView {
  const gone = view.changes.find((change) => change.changeIndex === changeIndex);
  if (!gone) return view;
  const key = gone.kind === 'delete' ? 'deletes' : gone.kind === 'update' ? 'updates' : 'inserts';
  return {
    ...view,
    changes: view.changes.filter((change) => change !== gone),
    counts: { ...view.counts, [key]: Math.max(0, view.counts[key] - 1) }
  };
}

interface MutationReviewApi {
  show: (view: MutationReviewView) => Promise<MutationReviewChoice>;
  close: () => void;
}

const MutationReviewContext = createContext<MutationReviewApi>({
  show: () => Promise.resolve('back'),
  close: () => {}
});

export const useMutationReview = () => useContext(MutationReviewContext).show;
export const useCloseMutationReview = () => useContext(MutationReviewContext).close;

/**
 * The dialog stays MOUNTED from the first `show` to the last answer of one review. A
 * Discard or a Review again answers the caller, which prepares the batch again on the server and
 * shows it. A dialog that closed on that answer would vanish for the length of a round trip. So it
 * stays, marked as updating, with the discarded row already gone, and the next `show` replaces its
 * content in place. `close` ends it when the caller has nothing more to show.
 */
export const MutationReviewProvider: React.FC<React.PropsWithChildren> = ({ children }) => {
  const [view, setView] = useState<MutationReviewView | null>(null);
  const [updating, setUpdating] = useState(false);
  const resolveRef = useRef<((choice: MutationReviewChoice) => void) | null>(null);
  /** Back while the dialog was updating: the caller's next `show` answers Back unseen. */
  const dismissedRef = useRef(false);

  const show = useCallback((next: MutationReviewView): Promise<MutationReviewChoice> => {
    return new Promise<MutationReviewChoice>((resolve) => {
      // A second review while one is open ends the first as Back, so its caller never hangs.
      resolveRef.current?.('back');
      resolveRef.current = null;
      if (dismissedRef.current) {
        dismissedRef.current = false;
        resolve('back');
        return;
      }
      resolveRef.current = resolve;
      setView(next);
      setUpdating(false);
    });
  }, []);

  const close = useCallback(() => {
    dismissedRef.current = false;
    // A review someone is waiting on is not this call's to end.
    if (resolveRef.current) return;
    setView(null);
    setUpdating(false);
  }, []);

  const settle = useCallback((choice: MutationReviewChoice) => {
    const resolve = resolveRef.current;
    resolveRef.current = null;
    if (!resolve) {
      // Back while the dialog updates: it closes now, and the review on its way is not shown.
      dismissedRef.current = true;
      setView(null);
      setUpdating(false);
      return;
    }
    if (typeof choice === 'object') {
      setView((current) => (current ? withoutChange(current, choice.discard) : current));
      setUpdating(true);
    } else if (choice === 'again') {
      setUpdating(true);
    } else {
      setView(null);
      setUpdating(false);
    }
    resolve(choice);
  }, []);

  // A provider that unmounts with a review open answers Back, so the caller settles.
  useEffect(
    () => () => {
      resolveRef.current?.('back');
      resolveRef.current = null;
    },
    []
  );

  const api = useMemo(() => ({ show, close }), [show, close]);

  return (
    <MutationReviewContext.Provider value={api}>
      {children}
      {view && (
        <ReviewBoundary onError={() => settle('back')}>
          <Suspense fallback={null}>
            <MutationReviewDialog view={view} updating={updating} onSettle={settle} />
          </Suspense>
        </ReviewBoundary>
      )}
    </MutationReviewContext.Provider>
  );
};
