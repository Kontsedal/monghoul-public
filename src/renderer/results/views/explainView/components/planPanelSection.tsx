import { useState } from 'react';
import { MdChevronRight, MdExpandMore } from 'react-icons/md';

const SECONDARY = { color: 'var(--color-foreground-secondary)' };

/**
 * A closed section of the panel: a full-width row, the whole row the target,
 * with its chevron, its name and a count of what it holds, a hairline above.
 */
export function PanelSection({
  name,
  count,
  children,
  testId
}: {
  name: string;
  count?: number;
  children: React.ReactNode;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-t" style={{ borderColor: 'var(--color-border)' }}>
      <button
        type="button"
        className="flex items-center gap-1.5 w-full py-2 text-left text-12 rounded-sm outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-border-focus"
        style={{ color: 'var(--color-foreground)' }}
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        {...(testId ? { 'data-testid': testId } : {})}
      >
        {open ? (
          <MdExpandMore size={14} aria-hidden style={SECONDARY} />
        ) : (
          <MdChevronRight size={14} aria-hidden style={SECONDARY} />
        )}
        <span className="min-w-0 truncate">{name}</span>
        {count !== undefined && <span style={SECONDARY}>{count}</span>}
      </button>
      {open && <div className="pb-3 pl-5">{children}</div>}
    </div>
  );
}
