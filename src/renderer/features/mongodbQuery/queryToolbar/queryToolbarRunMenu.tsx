import { Menu, type MenuSection } from '@renderer/components/menu';
import { useState } from 'react';
import { MdArrowDropDown } from 'react-icons/md';
import type { QueryToolbarController } from './queryToolbar.view.types';

export const RUN_MENU_TEXT = {
  runAll: 'Run all statements',
  auto: 'Auto-commit',
  manual: 'Manual commit',
  autoWaits: 'Commit or roll back the open transaction first.',
  stop: 'Stop at the first error',
  continue: 'Continue after an error',
  continueOff: 'In Manual commit, Run all stops at its first error.',
  chevron: 'Run options: Run all, the commit mode, and what Run all does after an error',
  chevronManual:
    'Run options. Manual commit is on: a write waits in the transaction until you commit it.'
} as const;

/**
 * The chevron joined to a SQL draft's Run and its menu: Run all, the commit
 * mode and Run all's On error choice. One primary action stays on the row, as on a MongoDB tab;
 * the rest waits behind the chevron until the user asks for it.
 */
export function QueryToolbarRunMenu({
  menu
}: {
  menu: NonNullable<QueryToolbarController['runMenu']>;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  const pick = (action: () => void) => () => {
    action();
    close();
  };
  const manual = menu.commit?.manual === true;
  const sections: MenuSection[] = [
    {
      id: 'Run',
      items: [
        {
          id: 'run-all',
          label: RUN_MENU_TEXT.runAll,
          disabled: menu.runAllDisabled,
          onClick: pick(menu.onRunAll)
        }
      ]
    }
  ];
  const { commit } = menu;
  if (commit) {
    sections.push({
      id: 'Commit',
      title: 'Commit',
      items: [
        {
          id: 'commit-auto',
          label: RUN_MENU_TEXT.auto,
          checked: !commit.manual,
          ...(commit.open && commit.manual
            ? { disabled: true, disabledReason: RUN_MENU_TEXT.autoWaits }
            : {}),
          onClick: pick(() => commit.onChange(false))
        },
        {
          id: 'commit-manual',
          label: RUN_MENU_TEXT.manual,
          checked: commit.manual,
          onClick: pick(() => commit.onChange(true))
        }
      ]
    });
  }
  sections.push({
    id: 'On error',
    title: 'On error',
    items: (['stop', 'continue'] as const).map((onError) => ({
      id: onError,
      label: RUN_MENU_TEXT[onError],
      checked: (manual ? 'stop' : menu.onError) === onError,
      ...(manual && onError === 'continue'
        ? { disabled: true, disabledReason: RUN_MENU_TEXT.continueOff }
        : {}),
      onClick: pick(() => menu.onErrorChange(onError))
    }))
  });
  return (
    <>
      <button
        type="button"
        data-testid="query-run-menu"
        onClick={(e) => setAnchor(e.currentTarget)}
        title={manual ? RUN_MENU_TEXT.chevronManual : RUN_MENU_TEXT.chevron}
        aria-label={manual ? RUN_MENU_TEXT.chevronManual : RUN_MENU_TEXT.chevron}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        className="relative h-6 w-4 rounded-r-md transition-colors duration-200 flex items-center justify-center shrink-0 border-none bg-action text-action-text enabled:hover:bg-secondary"
        style={{
          borderLeft: '1px solid color-mix(in srgb, var(--color-action-text) 30%, transparent)'
        }}
      >
        <MdArrowDropDown size={14} />
        {/* One quiet mark while Manual commit is on; the title says what it means. */}
        {manual && (
          <span
            data-testid="query-run-menu-manual"
            aria-hidden="true"
            className="absolute top-0.5 right-0.5 size-1 rounded-full bg-action-text"
          />
        )}
      </button>
      <Menu
        open={anchor !== null}
        anchorEl={anchor}
        onClose={close}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        sections={sections}
      />
    </>
  );
}
