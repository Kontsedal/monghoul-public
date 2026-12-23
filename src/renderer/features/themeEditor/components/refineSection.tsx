import { useEffect, useState } from 'react';
import { MdExpandLess, MdExpandMore } from 'react-icons/md';

/** One collapsible section of the Customize step. */
export function RefineSection({
  title,
  defaultOpen = false,
  openKey = '',
  count,
  children
}: {
  title: string;
  defaultOpen?: boolean;
  /**
   * Opens the section each time it changes to a value that is not empty: the filter, which found
   * fields inside it. On every query change, so a section the user closed while a search held it
   * opens again for the next search.
   */
  openKey?: string;
  count?: number;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => {
    if (openKey !== '') setOpen(true);
  }, [openKey]);
  return (
    /*
     * `rounded-lg`: a bordered PANEL takes the 8px surface tier, above the 6px control tier and
     * the 4px mark tier of the controls inside it.
     */
    <div
      className="border rounded-lg overflow-hidden"
      style={{ borderColor: 'var(--color-border)' }}
    >
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        // A scene opens a section by its title (`Drawers/Theme Editor Type Colors`).
        data-testid={`theme-section-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
        className="w-full flex items-center justify-between px-3 py-2 text-xs font-medium transition-colors text-foreground bg-background-secondary hover:bg-hover"
      >
        <span className="flex items-center gap-1.5">
          {title}
          {count !== undefined && (
            <span
              className="text-10 font-mono"
              style={{ color: 'var(--color-foreground-tertiary)' }}
            >
              ({count})
            </span>
          )}
        </span>
        {open ? <MdExpandLess size={16} /> : <MdExpandMore size={16} />}
      </button>
      {open && (
        <div className="p-3" style={{ backgroundColor: 'var(--color-background-tertiary)' }}>
          {children}
        </div>
      )}
    </div>
  );
}
