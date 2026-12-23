/**
 * The small pieces the Schema modal's two tabs share: a type badge with its share, the index
 * badge, the presence cell and a value chip.
 *
 * Presence is drawn as a fact: exact counts and a grey bar, never rounded up to "required". A
 * sparse field is normal in MongoDB, so it gets no warning. The one warning is "mixed types",
 * which is a real problem.
 */
import { getMongoTypeBgCSS, getMongoTypeColorCSS } from '@renderer/theme';
import { type Presence, percentLabel, type TypeShare } from '@shared/schemaSummary';
import { MdVpnKey, MdWarning } from 'react-icons/md';

const typeColors = (type: string): React.CSSProperties => {
  const resolved = type.startsWith('array<') ? 'array' : type;
  return {
    backgroundColor: getMongoTypeBgCSS(resolved),
    color: getMongoTypeColorCSS(resolved)
  };
};

/** One type, with its share of the field's values when the schema has one. */
export const TypeBadge = ({ share, showShare }: { share: TypeShare; showShare: boolean }) => (
  <span
    className="inline-flex items-center gap-1 px-1.5 py-px rounded text-11 font-medium whitespace-nowrap"
    style={typeColors(share.type)}
  >
    {share.type}
    {showShare && share.share !== undefined && (
      <span className="opacity-75">{Math.round(share.share * 100)}%</span>
    )}
  </span>
);

/** "indexed", naming the indexes on hover. */
export const IndexBadge = ({ names }: { names: string[] }) => (
  <span
    className="inline-flex items-center gap-0.5 px-1 rounded border border-border text-10 leading-4 text-foreground-tertiary whitespace-nowrap"
    title={`Indexed by ${names.join(', ')}`}
  >
    <MdVpnKey size={10} aria-hidden="true" />
    indexed
  </span>
);

/** The one warning the tree shows. */
export const MixedBadge = () => (
  <span
    className="inline-flex items-center gap-0.5 px-1 rounded text-10 leading-4 whitespace-nowrap"
    style={{
      color: 'var(--color-warning)',
      border: '1px solid color-mix(in srgb, var(--color-warning) 45%, transparent)'
    }}
    title="This field holds more than one type of value"
  >
    <MdWarning size={10} aria-hidden="true" />
    mixed types
  </span>
);

/** "N values", in the info colour, for a field that offers values. */
export const ValuesBadge = ({ count }: { count: number }) => (
  <span
    className="px-1 rounded text-10 leading-4 whitespace-nowrap"
    style={{
      backgroundColor: 'color-mix(in srgb, var(--color-info) 15%, transparent)',
      color: 'var(--color-info)'
    }}
  >
    {count} {count === 1 ? 'value' : 'values'}
  </span>
);

/** Exact counts and a neutral bar. Whole when present everywhere, never rounded up to it. */
export const PresenceCell = ({
  presence,
  rows = false
}: {
  presence: Presence;
  /** A SQL column: its share of rows that are not NULL. */
  rows?: boolean;
}) => {
  const whole = presence.present >= presence.of;
  const width =
    presence.of > 0 ? Math.max(whole ? 100 : 2, (presence.present / presence.of) * 100) : 0;
  const label =
    presence.unit === 'items' && whole
      ? `${presence.of.toLocaleString()} items`
      : `${presence.present.toLocaleString()} / ${presence.of.toLocaleString()}`;
  return (
    <span
      className="flex items-center justify-end gap-2 shrink-0"
      title={
        rows
          ? `${percentLabel(presence.present, presence.of)} of rows are not NULL`
          : `${percentLabel(presence.present, presence.of)} of ${presence.unit === 'items' ? 'items' : 'documents'}`
      }
    >
      <span
        className={`font-mono text-11 whitespace-nowrap ${whole ? 'text-foreground-tertiary' : 'text-foreground-secondary'}`}
      >
        {label}
      </span>
      <span
        className="w-10 h-1 rounded-full overflow-hidden bg-background-tertiary"
        role="progressbar"
        aria-label="Present"
        aria-valuenow={presence.present}
        aria-valuemin={0}
        aria-valuemax={presence.of}
      >
        <span
          className="block h-full rounded-full"
          style={{
            width: `${width}%`,
            backgroundColor: 'var(--color-foreground-tertiary)',
            opacity: whole ? 0.55 : 0.9
          }}
        />
      </span>
    </span>
  );
};
