import type {
  MemberRowSpec,
  MembersCardSpec
} from '@renderer/features/clusterMonitor/monitorModel';
import { memo } from 'react';
import { MdHub } from 'react-icons/md';
import { MetricCard, ReplicaMember } from './metricCard';
import { MetricList, MetricNotice } from './metricsGrid.items';

const STATE_COLOR: Record<MemberRowSpec['tone'], string> = {
  primary: 'var(--color-primary)',
  ok: 'var(--color-success)',
  warn: 'var(--color-warning)',
  muted: 'var(--color-foreground-tertiary)'
};

const FACT_COLOR = {
  warn: 'var(--color-warning)',
  critical: 'var(--color-error)'
} as const;

/**
 * One member of an engine whose members are not a replica set: MongoDB's
 * `ReplicaMember` box and badge, with the engine's own facts under the name.
 */
function MemberRow({ row }: { row: MemberRowSpec }) {
  return (
    <div
      className="flex items-center gap-2 rounded px-2.5 py-2"
      style={{ backgroundColor: 'var(--color-background-tertiary)' }}
    >
      <div
        className="w-2 h-2 rounded-full shrink-0"
        aria-hidden="true"
        style={{
          backgroundColor:
            row.healthy === null
              ? 'var(--color-foreground-tertiary)'
              : row.healthy
                ? 'var(--color-success)'
                : 'var(--color-error)'
        }}
      />
      <span className="sr-only">
        {row.healthy === null ? 'Health not known' : row.healthy ? 'Healthy' : 'Unhealthy'}
      </span>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className="text-xs font-mono truncate"
            title={row.name}
            style={{ color: 'var(--color-foreground)' }}
          >
            {row.name}
          </span>
          {row.self && (
            <span
              className="text-10 px-1 py-0.5 rounded shrink-0"
              style={{
                backgroundColor: 'var(--color-primary-muted)',
                color: 'var(--color-primary)'
              }}
            >
              self
            </span>
          )}
        </div>
        {row.facts.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 mt-0.5">
            {row.facts.map((fact) => (
              <span
                key={fact.text}
                className="text-10 font-mono tabular-nums"
                style={{
                  color: fact.tone ? FACT_COLOR[fact.tone] : 'var(--color-foreground-tertiary)'
                }}
              >
                {fact.text}
              </span>
            ))}
          </div>
        )}
      </div>
      <span
        className="text-10 font-medium px-1.5 py-0.5 rounded shrink-0"
        style={{
          color: STATE_COLOR[row.tone],
          backgroundColor: 'var(--color-background-secondary)'
        }}
      >
        {row.state}
      </span>
    </div>
  );
}

/**
 * The server's members, full width beneath the band: for MongoDB the replica set.
 *
 * It is a sibling of the two tiers, not a card inside them: the tiers lay their cards out in
 * columns, and a column flow has no column-span, so a full-width card cannot live inside one.
 *
 * `null` when the server belongs to no set (the adapter's `members`).
 */
export const MembersCard = memo(function MembersCard({
  members,
  tone
}: {
  members: MembersCardSpec | null;
  /** A lag or replica chip warns. */
  tone?: 'warn' | 'critical' | undefined;
}) {
  if (!members) return null;

  return (
    <MetricCard
      title={members.title}
      icon={<MdHub size={14} />}
      tooltip={members.tooltip}
      anchor="members"
      {...(tone ? { tone } : {})}
    >
      <div className="grid grid-cols-1 @min-[640px]:grid-cols-2 @min-[1024px]:grid-cols-3 gap-2">
        {members.rows?.map((row) => (
          <MemberRow key={row.key} row={row} />
        ))}
        {members.members.map((member) => (
          <ReplicaMember
            key={member.name}
            name={member.name}
            stateStr={member.state}
            health={member.health}
            self={member.self}
            pingMs={member.pingMs}
            lagSeconds={member.lagSeconds}
          />
        ))}
      </div>
      {members.items?.map((item) =>
        item.kind === 'list' ? (
          <MetricList key={item.key} list={item} />
        ) : item.kind === 'notice' ? (
          <MetricNotice key={item.key} notice={item} />
        ) : null
      )}
    </MetricCard>
  );
});
