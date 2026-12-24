import type React from 'react';

interface BreadcrumbSegment {
  label: string;
  highlight?: boolean;
}

interface ModalBreadcrumbProps {
  segments: BreadcrumbSegment[];
}

export const ModalBreadcrumb: React.FC<ModalBreadcrumbProps> = ({ segments }) => {
  if (segments.length === 0) return null;

  return (
    <div className="pb-3 border-b border-border">
      {/* A long path wraps at its segments, and a long segment breaks, so a narrow modal shows
          all of it, down to 280 px. */}
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
        {segments.map((segment, index) => {
          const isLast = index === segments.length - 1;
          const shouldHighlight = segment.highlight ?? isLast;

          return (
            <span key={index} className="flex items-center gap-1.5">
              {index > 0 && <span className="text-foreground-tertiary">/</span>}
              <span
                className={
                  shouldHighlight
                    ? 'text-primary font-mono font-medium break-all'
                    : 'text-foreground-tertiary break-all'
                }
              >
                {segment.label}
              </span>
            </span>
          );
        })}
      </div>
    </div>
  );
};
