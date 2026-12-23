/**
 * The connection unavailable bar. The tab's connection was deleted,
 * or its provider is not in this build, so the query cannot run. The tab keeps its code and last
 * result; the bar offers another connection of the same provider and a copy of the query.
 *
 * It attaches to the tab's member and renders nothing while the connection is there, so the query
 * tab view does not change shape for the common case.
 */
import { useValue } from '@kontsedal/olas-react';
import type { QueryTabApi } from '@renderer/features/mongodbQuery/queryTab.controller';
import { useTabMember } from '@renderer/hooks/useTabMember';
import { Button } from '@renderer/primitives/form/button';
import { Select } from '@renderer/primitives/form/select';

/** The bar's one sentence. */
export const UNAVAILABLE_TEXT = 'Connection unavailable. This query cannot run.';
/** The sentence for a draft with no connection. */
export const NO_CONNECTION_TEXT = 'No connection. Select one to run this query.';

export function ConnectionUnavailableBanner({
  tabId
}: {
  tabId: string;
}): React.JSX.Element | null {
  const api = useTabMember<QueryTabApi>(tabId);
  if (api === null) return null;
  return <ConnectionUnavailableBannerBound api={api} />;
}

/** Split out so the hooks below are never called conditionally. */
function ConnectionUnavailableBannerBound({ api }: { api: QueryTabApi }): React.JSX.Element | null {
  const unavailable = useValue(api.connectionUnavailable);
  const noConnection = useValue(api.noConnection);
  const options = useValue(api.connectionOptions);
  if (!unavailable) return null;
  return (
    <ConnectionUnavailableBar
      text={noConnection ? NO_CONNECTION_TEXT : UNAVAILABLE_TEXT}
      options={options}
      onSelect={api.selectConnection}
      onCopy={() => void api.copyQuery()}
    />
  );
}

/**
 * The bar itself, for every engine's editor: a PostgreSQL draft whose connection was deleted shows
 * the same one.
 */
export function ConnectionUnavailableBar({
  text,
  options,
  onSelect,
  onCopy
}: {
  text: string;
  options: Array<{ value: string; label: string; color?: string }>;
  onSelect: (connectionId: string) => void;
  onCopy: () => void;
}): React.JSX.Element {
  return (
    <div
      data-testid="connection-unavailable-banner"
      className="shrink-0 flex items-center gap-2 h-8 px-2 border-b text-11"
      style={{
        backgroundColor: 'color-mix(in srgb, var(--color-warning) 8%, var(--color-background))',
        borderColor: 'var(--color-border)',
        color: 'var(--color-foreground-secondary)'
      }}
    >
      <span role="status" className="flex-1 truncate" title={text}>
        {text}
      </span>
      {options.length > 0 && (
        <Select
          data-testid="connection-unavailable-select"
          options={options}
          onChange={onSelect}
          placeholder="Select connection"
          aria-label="Select connection"
          selectSize="sm"
          className="min-w-0 max-w-[40%]"
          searchable={options.length > 5}
        />
      )}
      <Button
        size="sm"
        variant="secondary"
        onClick={onCopy}
        data-testid="connection-unavailable-copy"
      >
        Copy query
      </Button>
    </div>
  );
}
