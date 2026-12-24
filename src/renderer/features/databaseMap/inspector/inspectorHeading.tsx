import type React from 'react';

/**
 * A section heading in the inspector: a group's name, so upper case with no tracking, and its
 * count set apart by weight rather than by a dimmer colour (`guides/ui-guide.md` principle 2).
 */
export function Heading({ children, count }: { children: React.ReactNode; count?: number }) {
  return (
    <div className="flex gap-1.5 pb-1 text-10 font-mono uppercase text-foreground-tertiary">
      <span className="font-semibold">{children}</span>
      {count !== undefined && <span>{count}</span>}
    </div>
  );
}
