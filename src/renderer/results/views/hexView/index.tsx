/**
 * The Hex view of a byte value: 16 bytes a row with the
 * offset, the hex pairs and the ASCII column. The rows are virtual, so a value of 1 MiB draws only
 * the rows in view. A row is one line that does not wrap; the body scrolls sideways at a narrow
 * width.
 */
import { hexRowCount, hexRowOf } from '@renderer/results/views/hexView/hexRows';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useRef } from 'react';

const ROW_PX = 18;
/** The space above the first row and below the last, so no row sits on the box's border. */
const PAD_PX = 8;

export function HexView({ bytes }: { bytes: Uint8Array }) {
  const scroller = useRef<HTMLDivElement>(null);
  const rows = useVirtualizer({
    count: hexRowCount(bytes.length),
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
      data-testid="hex-view"
    >
      <div
        style={{
          height: `${rows.getTotalSize()}px`,
          position: 'relative',
          minWidth: 'max-content'
        }}
      >
        {rows.getVirtualItems().map((item) => {
          const row = hexRowOf(bytes, item.index);
          return (
            <div
              key={item.key}
              className="absolute left-0 flex gap-4 px-3 whitespace-pre"
              style={{ top: item.start, height: ROW_PX }}
              data-testid="hex-row"
            >
              <span className="text-foreground-tertiary">{row.offset}</span>
              <span className="text-foreground-secondary">{row.hex.join(' ').padEnd(47)}</span>
              <span style={{ color: 'var(--color-mongo-type-binary)' }}>{row.ascii}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
