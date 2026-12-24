/**
 * The footer of a value read in parts: how much of the value the inspector holds and
 * Load more. A table puts the same parts after its pager's count, so the count shows in one place
 * only. A string has no pager, so it takes the small footer here, in the pager's colours. At a cap
 * Load more goes, and a muted note says where the rest is. The count is a polite status, so a
 * screen reader hears what Load more added.
 */
import {
  footerOf,
  footerText,
  type RedisInspectorState,
  type RedisValueFooterInfo
} from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { Button } from '@renderer/primitives/form/button';

interface LoadMoreProps {
  state: RedisInspectorState;
  /** A next page can be read now. */
  canLoadMore: boolean;
  onLoadMore(): void;
}

/** Load more, off with "Loading…" while it reads, and the cap note when Load more is off. */
function Tail({
  info,
  state,
  canLoadMore,
  onLoadMore
}: LoadMoreProps & { info: RedisValueFooterInfo }) {
  const loading = state.phase === 'more';
  return (
    <>
      {canLoadMore || loading ? (
        <Button
          variant="secondary"
          size="2xs"
          disabled={loading}
          onClick={onLoadMore}
          data-testid="redis-value-more"
        >
          {loading ? 'Loading…' : 'Load more'}
        </Button>
      ) : null}
      {info.capNote ? (
        <span className="truncate min-w-0" title={info.capNote}>
          {info.capNote}
        </span>
      ) : null}
    </>
  );
}

/**
 * What a table's pager takes for the key's own value: whether it has more, the key's size as its
 * total, and Load more after the count. Only `hasMore` for a value that is not `ok`.
 */
export function tableFooterOf(props: LoadMoreProps) {
  const info = footerOf(props.state);
  if (!info) return { hasMore: false };
  return {
    hasMore: info.partial,
    ...(info.total === null ? {} : { total: { count: info.total, noun: info.noun } }),
    trailing: (
      <>
        <Tail info={info} {...props} />
        {/* The pager is not a live region: this says what Load more added. */}
        <span role="status" className="sr-only">
          {footerText(info)}
        </span>
      </>
    )
  };
}

/** The footer of a value that is not a table, while it is read in parts. */
export function RedisValueFooter(props: LoadMoreProps) {
  const { state } = props;
  const info = footerOf(state);
  // A string read in parts keeps its footer after the last page, so the count says it is whole.
  const inParts = state.value?.shape === 'string' && state.value.chunks.length > 1;
  if (!info || (!info.partial && !inParts)) return null;
  return (
    <div
      className="border-t flex items-baseline gap-2 min-w-0 px-2 py-0.5 text-11 tabular-nums"
      style={{
        borderColor: 'var(--color-section-resultViewer-paginationBorder)',
        backgroundColor: 'var(--color-section-resultViewer-paginationBackground)',
        color: 'var(--color-foreground-tertiary)'
      }}
      data-testid="redis-value-footer"
    >
      <span role="status" className="whitespace-nowrap py-0.5">
        {footerText(info)}
      </span>
      <Tail info={info} {...props} />
    </div>
  );
}
