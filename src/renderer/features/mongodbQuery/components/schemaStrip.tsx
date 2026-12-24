/**
 * The query tab's schema strip: one line under the editor about the schemas of the collections
 * the code names.
 *
 * It sits in the layout, not over the editor's last lines. Every state can be dismissed, and
 * every state names the one thing to do about it.
 *
 * One line at a time, in the order a user cares about: a run they started, a schema that is
 * missing, one that may be out of date, a collection with nothing in it.
 */
import type { SchemaBannerState } from '@renderer/features/mongodbQuery/queryTab.types';
import { MdClose, MdInfoOutline } from 'react-icons/md';

const names = (list: readonly string[]) =>
  list.length <= 3 ? list.map((name) => `"${name}"`).join(', ') : `${list.length} collections`;

const StripButton = ({
  primary,
  onClick,
  children
}: {
  primary?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) => (
  <button
    type="button"
    onClick={onClick}
    className={`h-6 px-2.5 rounded text-11 whitespace-nowrap shrink-0 ${
      primary
        ? // The action pair, as `Button` primary: `text-action-text` is solved against
          // `--color-action`, not `--color-primary`.
          'bg-action text-action-text font-semibold hover:bg-secondary'
        : 'border border-[var(--color-border-control)] text-foreground-secondary hover:bg-hover'
    }`}
  >
    {children}
  </button>
);

const Dismiss = ({ onClick }: { onClick: () => void }) => (
  <button
    type="button"
    aria-label="Dismiss"
    title="Dismiss until the schema changes"
    onClick={onClick}
    className="w-6 h-6 shrink-0 flex items-center justify-center rounded text-foreground-tertiary hover:bg-hover"
  >
    <MdClose size={13} />
  </button>
);

const REASON: Record<'written' | 'grown' | 'old', string> = {
  written: 'Monghoul wrote to it since it was analyzed',
  grown: 'its document count moved since it was analyzed',
  old: 'it was analyzed over a week ago'
};

export function SchemaStrip({ banner }: { banner: SchemaBannerState }) {
  let content: React.ReactNode;

  if (banner.running.length > 0) {
    content = (
      <>
        <span className="flex-1 min-w-0 truncate" title={banner.running.join(', ')}>
          Analyzing {names(banner.running)}
          {banner.elapsedSeconds > 0 && (
            <span className="ml-1.5 text-foreground-tertiary">{banner.elapsedSeconds}s</span>
          )}
        </span>
        <StripButton onClick={banner.onCancel}>Cancel</StripButton>
      </>
    );
  } else if (banner.missing.length > 0) {
    const failed = banner.missing.map((name) => banner.failures[name]).find(Boolean);
    content = (
      <>
        <span className="flex-1 min-w-0 truncate" title={failed ?? banner.missing.join(', ')}>
          No schema for {names(banner.missing)} yet, so autocomplete is limited.
          {failed && (
            <span className="ml-1 text-foreground-tertiary">The last try failed: {failed}</span>
          )}
        </span>
        <StripButton primary onClick={() => banner.onAnalyze(banner.missing)}>
          Analyze
        </StripButton>
        {banner.missing.length === 1 && (
          <StripButton onClick={() => banner.onOpenSchema(banner.missing[0]!)}>
            Open schema
          </StripButton>
        )}
        <Dismiss onClick={() => banner.onDismiss(banner.missing)} />
      </>
    );
  } else if (banner.stale.length > 0) {
    const [first] = banner.stale;
    const list = banner.stale.map((entry) => entry.name);
    content = (
      <>
        <span className="flex-1 min-w-0 truncate" title={list.join(', ')}>
          The schema of {names(list)} may have changed
          {banner.stale.length === 1 && first ? `: ${REASON[first.reason]}` : ''}.
        </span>
        <StripButton onClick={() => banner.onAnalyze(list)}>Re-analyze</StripButton>
        {banner.stale.length === 1 && first && (
          <StripButton onClick={() => banner.onOpenSchema(first.name)}>Open schema</StripButton>
        )}
        <Dismiss onClick={() => banner.onDismiss(list)} />
      </>
    );
  } else if (banner.empty.length > 0) {
    content = (
      <>
        <span className="flex-1 min-w-0 truncate" title={banner.empty.join(', ')}>
          {names(banner.empty)} {banner.empty.length === 1 ? 'has' : 'have'} no documents, so there
          is nothing to analyze.
        </span>
        <Dismiss onClick={() => banner.onDismiss(banner.empty)} />
      </>
    );
  } else {
    return null;
  }

  return (
    <div
      data-testid="schema-strip"
      role="status"
      className="shrink-0 flex items-center gap-2 pl-3 pr-1.5 py-1 border-t border-border bg-background-secondary text-xs text-foreground-secondary"
    >
      <MdInfoOutline
        size={14}
        className="shrink-0"
        style={{ color: 'var(--color-info)' }}
        aria-hidden="true"
      />
      {content}
    </div>
  );
}
