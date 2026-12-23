import { Menu, type MenuItem, type MenuSection } from '@renderer/components/menu';
import { Button } from '@renderer/primitives/form/button';
import type {
  PlanHistoryItem,
  PlanHistoryView
} from '@renderer/results/views/explainView/explainView.types';
import { memo, useState } from 'react';
import { MdExpandMore, MdHistory } from 'react-icons/md';

/** A row's words: `Plan 2 · 14:02 · 10.4 ms · Analyze`. */
const rowText = (item: PlanHistoryItem) =>
  [`Plan ${item.position}`, item.time, item.measure, item.mode].filter(Boolean).join(' · ');

/** The menu's sections: the plans to show, the latest marked, and the plans to compare with. */
function historySections(history: PlanHistoryView): MenuSection[] {
  const { items, shownId, latestId, baseline } = history;
  const newestFirst = [...items].reverse();
  const plans: MenuItem[] = newestFirst.map((item) => ({
    id: `plan-${item.id}`,
    label: rowText(item),
    radio: true,
    checked: item.id === shownId,
    ...(item.id === latestId ? { hint: 'Latest' } : {}),
    onClick: () => history.show(item.id)
  }));
  const others = newestFirst.filter((item) => item.id !== shownId);
  const compare: MenuItem[] = others.map((item) => ({
    id: `compare-${item.id}`,
    label: rowText(item),
    radio: true,
    checked: baseline?.id === item.id,
    onClick: () => history.compareWith(item.id)
  }));
  if (baseline) {
    compare.push({
      id: 'compare-stop',
      label: 'Stop comparing',
      onClick: () => history.compareWith(null)
    });
  }
  return [
    { id: 'plans', title: 'Show', items: plans },
    ...(compare.length > 0 ? [{ id: 'compare', title: 'Compare with', items: compare }] : [])
  ];
}

/**
 * The history menu of the plan header: `Plan 3 of 5 · 14:02 · 10.4 ms`. It shows when the
 * tab has two plans or more. Its open state is UI-local, as the Copy menu's.
 */
export const PlanHistoryMenu = memo(function PlanHistoryMenu({
  history
}: {
  history: PlanHistoryView;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const shown = history.items.find((item) => item.id === history.shownId);
  if (history.items.length < 2 || !shown) return null;
  return (
    <>
      <Button
        variant="ghost"
        size="xs"
        className="min-w-0"
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        title={`The plans of this tab: ${shown.label}`}
        data-testid="plan-history-menu"
      >
        <MdHistory size={12} aria-hidden />
        <span className="truncate font-mono tabular-nums">{shown.label}</span>
        <MdExpandMore size={12} aria-hidden />
      </Button>
      <Menu
        sections={historySections(history)}
        anchorEl={anchor}
        open={anchor !== null}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        // 224: a 240 px window less its 8 px margins, so the menu never runs past the edge.
        minWidth={224}
      />
    </>
  );
});
