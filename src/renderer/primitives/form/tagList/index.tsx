import type React from 'react';

interface TagListProps {
  items: string[];
  onRemove: (item: string) => void;
}

export const TagList: React.FC<TagListProps> = ({ items, onRemove }) => {
  if (items.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-2">
      {items.map((item) => (
        <span
          key={item}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md border bg-background-tertiary border-border-hover text-foreground"
        >
          {item}
          <button
            type="button"
            onClick={() => onRemove(item)}
            className="transition-colors text-foreground-secondary hover:text-error"
            title="Remove"
            aria-label="Remove from list"
          >
            ×
          </button>
        </span>
      ))}
    </div>
  );
};
