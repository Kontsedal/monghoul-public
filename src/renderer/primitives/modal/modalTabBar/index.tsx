import { cva } from 'class-variance-authority';
import type React from 'react';
import { useRef } from 'react';
import type { IconType } from 'react-icons';

export interface ModalTab {
  key: string;
  label: string;
  /** Absent in a compact bar of many tabs, such as a script's results. */
  icon?: IconType;
  /** The tab's tooltip, when the label is a short form of its name. */
  title?: string;
  /** Show a small colored dot indicator (e.g. active feature) */
  indicator?: boolean;
  /** Show error dot instead of primary dot */
  hasError?: boolean;
  /** Optional data-testid for E2E testing */
  testId?: string;
}

interface ModalTabBarProps {
  tabs: ModalTab[];
  activeTab: string;
  onTabChange: (tab: string) => void;
  /**
   * Names the tab set for assistive tech — "Connection settings", "Settings sections".
   *
   * Optional, but pass one.
   */
  ariaLabel?: string;
  /**
   * `compact`: one row of tabs at their own width that scrolls sideways, for a result area that
   * can hold many tabs (a script's results). `default` fills and wraps.
   */
  size?: 'default' | 'compact';
}

/**
 * The selected tab takes the full-strength foreground, not the primary colour.
 *
 * Primary is the app's action and state colour. A tab strip is navigation, and the fill plus the
 * ring already say which tab is showing, so primary would add nothing the others do not say.
 *
 * The strip is also the most compact thing that still reads as a control: a navigation control
 * must not be louder than what it navigates.
 */
const tabButton = cva(
  'flex items-center justify-center gap-1.5 font-medium rounded-md transition-[color,background-color,box-shadow]',
  {
    variants: {
      active: {
        true: 'bg-background text-foreground shadow-[0_1px_3px_rgba(0,0,0,0.08),0_0_0_1px_var(--color-border)]',
        false: 'bg-transparent text-foreground-secondary hover:bg-hover'
      },
      size: {
        default: 'flex-1 px-3 py-1.5 text-xs',
        compact: 'shrink-0 px-2 py-0.5 text-11 whitespace-nowrap'
      }
    },
    defaultVariants: { active: false, size: 'default' }
  }
);

/**
 * The tab strip inside a modal or drawer (General, Security, Advanced). `tablist`, `tab` and
 * `aria-selected` tell a screen reader it is a set and which one shows; a roving tabindex makes
 * only the selected tab reachable by Tab, with Left, Right, Home and End between them, as the ARIA
 * tabs pattern asks. No `aria-controls`: it must name a real `role="tabpanel"`, and callers render
 * their own content, so an id that does not exist would fake the link.
 */
export const ModalTabBar: React.FC<ModalTabBarProps> = ({
  tabs,
  activeTab,
  onTabChange,
  ariaLabel,
  size = 'default'
}) => {
  const refs = useRef<Map<string, HTMLButtonElement>>(new Map());

  /**
   * Arrow keys move the selection AND the focus together, which is the "automatic activation"
   * half of the pattern — right for a tab strip whose panels are already mounted and cheap to
   * swap, as these are.
   */
  const handleKeyDown = (event: React.KeyboardEvent, index: number) => {
    const last = tabs.length - 1;
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = index === last ? 0 : index + 1;
    else if (event.key === 'ArrowLeft') next = index === 0 ? last : index - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    if (next === null) return;
    event.preventDefault();
    const target = tabs[next];
    if (!target) return;
    onTabChange(target.key);
    refs.current.get(target.key)?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      /* Wraps. Three tab labels are wider than a narrow modal, and a bar that does not wrap
         hides its last tab. */
      className={
        size === 'compact'
          ? 'flex flex-nowrap gap-0.5 p-0.5 min-w-0 overflow-x-auto rounded-lg border bg-background-secondary border-[var(--color-border-control)]'
          : 'flex flex-wrap gap-0.5 p-0.5 rounded-lg border bg-background-secondary border-[var(--color-border-control)]'
      }
    >
      {tabs.map((tab, index) => {
        const isActive = activeTab === tab.key;
        const Icon = tab.icon;

        return (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={isActive}
            /* The roving tabindex: only the selected tab is in the tab order, so Tab enters and
               leaves the set in one press and the arrows move within it. */
            tabIndex={isActive ? 0 : -1}
            ref={(el) => {
              if (el) refs.current.set(tab.key, el);
              else refs.current.delete(tab.key);
            }}
            onClick={() => onTabChange(tab.key)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            data-testid={tab.testId}
            title={tab.title}
            className={tabButton({ active: isActive, size })}
          >
            {Icon && <Icon size={14} className="shrink-0" />}
            {tab.label}
            {/* `aria-hidden` on both dots: each is a second rendering of something the tab's own
                content states, and an unlabelled dot announces as nothing useful. */}
            {tab.hasError && (
              <span aria-hidden className="w-1.5 h-1.5 rounded-full shrink-0 bg-error" />
            )}
            {tab.indicator && !tab.hasError && (
              <span aria-hidden className="w-1.5 h-1.5 rounded-full shrink-0 bg-primary" />
            )}
          </button>
        );
      })}
    </div>
  );
};
