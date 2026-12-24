import { Menu, type MenuItem } from '@renderer/components/menu';
import { VIEW_LABELS, type ViewType } from '@renderer/results/values/resultTypes';
import { useMemo, useRef, useState } from 'react';
import { MdUnfoldMore } from 'react-icons/md';

interface CompactViewSelectProps {
  views: ViewType[];
  currentView: ViewType;
  onViewChange: (view: ViewType) => void;
}

/**
 * The view switcher of a narrow result panel: one button naming the current view, opening the
 * shared `Menu` of every view. `Menu` gives the keyboard (Enter or Space opens with focus on the
 * first view, arrows move, Escape returns focus; a pointer open leaves focus, per `focusOnOpen`).
 * Each view is a `checked` row, so a screen reader hears the current one.
 */
export function CompactViewSelect({
  views,
  currentView,
  onViewChange
}: CompactViewSelectProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  // A click that a key fired has `detail` 0, and a pointer click counts its clicks from 1.
  const [openedByKeyboard, setOpenedByKeyboard] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const items = useMemo(
    (): MenuItem[] =>
      views.map((view) => ({
        id: view,
        label: VIEW_LABELS[view],
        checked: view === currentView,
        onClick: () => onViewChange(view)
      })),
    [views, currentView, onViewChange]
  );

  return (
    <>
      <button
        type="button"
        ref={buttonRef}
        data-testid="result-view-select"
        onClick={(e) => {
          setOpenedByKeyboard(e.detail === 0);
          setOpen((v) => !v);
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        // The visible text is the current view, which alone does not say what the button does.
        aria-label={`Result view: ${VIEW_LABELS[currentView]}`}
        className="flex items-center gap-0.5 text-10 font-medium rounded py-0.5 px-1.5 transition-colors"
        style={{
          backgroundColor: open ? 'var(--color-hover)' : 'var(--color-background-tertiary)',
          color: 'var(--color-foreground-secondary)',
          border: '1px solid var(--color-border-control)',
          cursor: 'pointer'
        }}
      >
        {VIEW_LABELS[currentView]}
        <MdUnfoldMore
          size={12}
          aria-hidden="true"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        />
      </button>
      <Menu
        items={items}
        anchorEl={buttonRef.current}
        open={open}
        onClose={() => setOpen(false)}
        minWidth={120}
        focusOnOpen={openedByKeyboard}
      />
    </>
  );
}
