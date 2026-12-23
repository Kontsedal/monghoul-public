/**
 * The Text tab of a string value: one row a line, with real line
 * breaks and tabs, and each escape in the binary colour. The rows are virtual, and a long line is
 * cut in segments of 2,000 tokens, so a value of 1 MiB draws only the rows in view.
 */
import type { RedisValueToken } from '@shared/providers/redis/redisBytesText';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useRef } from 'react';

const ROW_PX = 18;
/** The space above the first row and below the last, so no row sits on the box's border. */
const PAD_PX = 8;

export function RedisValueText({ rows }: { rows: readonly RedisValueToken[][] }) {
  const scroller = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_PX,
    paddingStart: PAD_PX,
    paddingEnd: PAD_PX,
    overscan: 20
  });
  return (
    <div
      ref={scroller}
      className="h-full min-h-0 overflow-auto font-mono text-xs"
      data-testid="redis-value-text"
    >
      <div
        style={{
          height: `${virtual.getTotalSize()}px`,
          position: 'relative',
          minWidth: 'max-content'
        }}
      >
        {virtual.getVirtualItems().map((item) => (
          <div
            key={item.key}
            className="absolute left-0 px-3 whitespace-pre text-foreground"
            style={{ top: item.start, height: ROW_PX }}
            data-testid="redis-value-line"
          >
            {(rows[item.index] ?? []).map((token, at) =>
              token.escape ? (
                <span
                  key={at}
                  data-escape="true"
                  style={{ color: 'var(--color-mongo-type-binary)' }}
                >
                  {token.text}
                </span>
              ) : (
                token.text
              )
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
