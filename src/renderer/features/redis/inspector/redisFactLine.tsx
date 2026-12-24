/**
 * The key's facts under its name, each one a chip: the TTL as it counts down, the size,
 * the memory and the encoding. The type is the badge before the name, so it is not here. The chips
 * wrap in a narrow panel. A fact the key does not have is left out. Each fact keeps its name for a
 * screen reader, and its full words in its `title`. The TTL can be the button that opens Set TTL:
 * it is the one chip with a button's ground and a clock, so it reads as the one that a
 * click changes. Set TTL is in the menus too.
 */
import {
  type InspectorRow,
  inspectorRows,
  type RedisInspectorState
} from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { Button } from '@renderer/primitives/form/button';
import { useId } from 'react';
import { MdSchedule } from 'react-icons/md';
import { RedisTtlValue } from './redisTtlValue';

/** The facts in the order the line shows them. The type is the head's badge. */
const ORDER = ['TTL', 'Size', 'Memory', 'Encoding'];

/** A fact's chip: a pill with a line, in the secondary text colour. */
const CHIP =
  'inline-flex items-center h-5 px-2 rounded-full border border-border text-11 text-foreground-secondary min-w-0';

/** The TTL as a button that opens Set TTL, off with its reason. */
export interface FactLineTtl {
  /** Why Set TTL does not run now, or null. */
  off: string | null;
  onOpen(): void;
}

function FactValue({
  row,
  isActive,
  ttl
}: {
  row: InspectorRow;
  isActive: boolean;
  ttl: FactLineTtl | undefined;
}) {
  const ids = useId();
  if (row.ttl) {
    if (!ttl) {
      return (
        <span className={CHIP}>
          <RedisTtlValue pttl={row.ttl.pttl} readAt={row.ttl.readAt} active={isActive} />
        </span>
      );
    }
    // A TTL the user cannot set is still a current fact: not dimmed as a disabled button.
    if (ttl.off !== null) {
      return (
        <span className={CHIP} title={ttl.off} data-testid="redis-fact-ttl">
          <RedisTtlValue pttl={row.ttl.pttl} readAt={row.ttl.readAt} active={isActive} />
        </span>
      );
    }
    return (
      <Button
        variant="secondary"
        size="2xs"
        // A pill of the chips' height, so the row keeps one line.
        className="h-5 rounded-full px-2 text-11 font-normal"
        title="Set TTL"
        // The name says what the button does, then the TTL as it ticks.
        aria-labelledby={`${ids}-action ${ids}-value`}
        onClick={ttl.onOpen}
        data-testid="redis-fact-ttl"
      >
        <span id={`${ids}-action`} className="sr-only">
          Set TTL,
        </span>
        <MdSchedule size={11} aria-hidden="true" />
        <RedisTtlValue
          pttl={row.ttl.pttl}
          readAt={row.ttl.readAt}
          active={isActive}
          id={`${ids}-value`}
        />
      </Button>
    );
  }
  return (
    <span className={CHIP} title={row.title ?? row.value}>
      <span className="truncate">{row.value}</span>
    </span>
  );
}

export function RedisFactLine({
  state,
  isActive,
  ttl
}: {
  state: RedisInspectorState;
  /** The tab shows: the TTL counts down only then. */
  isActive: boolean;
  /** Makes the TTL the button that opens Set TTL. */
  ttl?: FactLineTtl;
}) {
  // The facts show beside a note whose answer still carries the key's fact, but not beside an
  // `error` answer.
  if (
    state.fact?.state !== 'ok' ||
    state.readAt === undefined ||
    state.phase === 'reading' ||
    state.answer === 'error'
  ) {
    return null;
  }
  const rows = inspectorRows(state.fact, state.readAt)
    .filter((row) => ORDER.includes(row.label))
    .sort((a, b) => ORDER.indexOf(a.label) - ORDER.indexOf(b.label));
  return (
    // The line is not read out as it changes: the TTL ticks.
    <div
      aria-live="off"
      className="flex flex-wrap items-center gap-1.5 min-w-0"
      data-testid="redis-fact-line"
    >
      {rows.map((row) => (
        <span key={row.label} className="flex items-center min-w-0">
          <span className="sr-only">{row.label}:</span>
          <FactValue row={row} isActive={isActive} ttl={ttl} />
        </span>
      ))}
    </div>
  );
}
