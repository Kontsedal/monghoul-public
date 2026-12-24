import { Menu, type MenuItem, type MenuSection } from '@renderer/components/menu';
import { useState } from 'react';
import { MdArrowDropDown } from 'react-icons/md';
import type { QueryToolbarController } from './queryToolbar.view.types';

/**
 * The chevron joined to Explain and its menu: PostgreSQL's mode and options, ClickHouse's
 * kinds, or MongoDB's verbosity, as the controller's sections give them. Explain runs the
 * choice; a row of the menu only changes it, so PostgreSQL's rows keep the menu open for the next
 * one. A row that is off says why, as Run's menu does. The chevron stays on while Explain is off:
 * a choice runs nothing.
 */
export function QueryToolbarExplainMenu({
  menu
}: {
  menu: NonNullable<QueryToolbarController['explainMenu']>;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  // One choice of kinds closes the menu; a menu with options stays for the next pick.
  const keepOpen = menu.sections.some((section) =>
    section.items.some((item) => item.kind === 'option')
  );
  const sections: MenuSection[] = menu.sections.map((section) => ({
    id: section.id,
    title: section.title,
    items: section.items.map(
      (item): MenuItem => ({
        id: `explain-${item.id}`,
        label: item.label,
        hint: item.hint,
        hintBelow: true,
        checked: item.checked,
        // Beside on-off rows, a choice draws a dot in the mark's column, so every label lines up
        // so every label lines up; a menu of choices only keeps the chosen row's ground.
        ...(item.kind === 'option' ? { checkbox: true } : keepOpen ? { radio: true } : {}),
        ...(keepOpen ? { keepOpen: true } : {}),
        ...(item.disabledReason
          ? { disabled: true, disabledReason: item.disabledReason }
          : { onClick: () => menu.onPick(item.next) })
      })
    )
  }));
  return (
    <>
      <button
        type="button"
        data-testid="query-explain-menu"
        onClick={(e) => {
          menu.onOpen();
          setAnchor(e.currentTarget);
        }}
        title={menu.label}
        aria-label={menu.label}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        className="h-6 w-4 rounded-r-md transition-colors duration-200 flex items-center justify-center shrink-0 border-none text-foreground-tertiary bg-transparent hover:text-foreground-secondary hover:bg-hover"
      >
        <MdArrowDropDown size={14} />
      </button>
      <Menu
        open={anchor !== null}
        anchorEl={anchor}
        onClose={close}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        sections={sections}
        // 224: a 240 px window less its 8 px margins, so the menu never runs past the edge.
        minWidth={224}
      />
    </>
  );
}
