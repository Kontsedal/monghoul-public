/**
 * The PostgreSQL members card and lifetime totals: this server, its walsenders
 * or its WAL receiver, and the replication slots. Split from `postgresql.monitorCards.ts` for the
 * 800-line cap.
 */

import { formatBytes, formatNumber, formatSeconds, readOptional } from '../clusterMonitor.helpers';
import type { MemberRowSpec, MembersCardSpec, MetricItemSpec, MonitorTotal } from '../monitorModel';
import { bytesOf, LIST_ROWS, NOT_REPORTED, noticeFor } from './postgresql.monitorCardParts';
import type { PostgresqlMonitorModel } from './postgresql.monitorModel';

const lagTone = (seconds: number | null) =>
  seconds === null ? undefined : seconds > 30 ? 'critical' : seconds > 10 ? 'warn' : undefined;

export function membersCard(model: PostgresqlMonitorModel): MembersCardSpec | null {
  const replication = model.sections?.replication ?? null;
  const server = model.sections?.server ?? null;
  const notice = noticeFor(model, 'replication', ['replication']);
  const tooltip =
    'This server and its replication peers. Lag is how far a standby is behind the primary; a slot that loses its WAL breaks its standby.';
  if (notice) return { title: 'Replication', tooltip, members: [], items: [notice] };
  if (!replication) return null;
  const hasPeers =
    replication.role === 'standby' ||
    replication.senders.length > 0 ||
    replication.slots.length > 0 ||
    replication.hidden > 0;
  if (!hasPeers) return null;

  const rows: MemberRowSpec[] = [
    {
      key: 'self',
      name: server?.host ?? 'This server',
      state: replication.role === 'standby' ? 'STANDBY' : 'PRIMARY',
      tone: 'primary',
      healthy: true,
      self: true,
      facts: replication.role === 'standby' ? standbyFacts(replication) : []
    }
  ];
  replication.senders.forEach((sender, index) => {
    const facts: MemberRowSpec['facts'][number][] = [];
    if (sender.syncState) facts.push({ text: sender.syncState });
    if (sender.replayLagSeconds !== null) {
      facts.push({
        text: `lag ${formatSeconds(sender.replayLagSeconds)}`,
        ...toneOf(lagTone(sender.replayLagSeconds))
      });
    }
    if (sender.replayLagBytes !== null)
      facts.push({ text: `${formatBytes(sender.replayLagBytes)} behind` });
    rows.push({
      key: `sender-${index}`,
      name: sender.name || sender.address || 'walsender',
      state: sender.state ? sender.state.toUpperCase() : 'HIDDEN',
      tone: sender.state === null ? 'muted' : sender.state === 'streaming' ? 'ok' : 'warn',
      healthy: sender.state === null ? null : sender.state === 'streaming',
      self: false,
      facts
    });
  });
  const receiver = replication.receiver;
  if (receiver) {
    const name =
      receiver.senderHost !== null
        ? `${receiver.senderHost}${receiver.senderPort !== null ? `:${receiver.senderPort}` : ''}`
        : 'WAL receiver';
    rows.push({
      key: 'receiver',
      name,
      state: receiver.status ? receiver.status.toUpperCase() : 'HIDDEN',
      tone: receiver.status === null ? 'muted' : receiver.status === 'streaming' ? 'ok' : 'warn',
      healthy: receiver.status === null ? null : receiver.status === 'streaming',
      self: false,
      facts:
        receiver.lastMessageSeconds !== null
          ? [{ text: `last message ${formatSeconds(receiver.lastMessageSeconds)} ago` }]
          : []
    });
  }

  const items: MetricItemSpec[] = [];
  if (replication.slots.length > 0) {
    items.push({
      kind: 'list',
      key: 'slots',
      heading: 'Replication slots',
      columns: [
        { key: 'name', label: 'Slot' },
        { key: 'status', label: 'WAL', align: 'end' },
        { key: 'safe', label: 'Safe WAL', align: 'end' }
      ],
      rows: replication.slots.slice(0, LIST_ROWS).map((slot) => ({
        key: slot.name,
        cells: {
          name: `${slot.name} · ${slot.type}${slot.active ? '' : ' · inactive'}`,
          status: slot.walStatus ?? NOT_REPORTED,
          safe: slot.safeWalBytes === null ? NOT_REPORTED : formatBytes(slot.safeWalBytes)
        }
      })),
      empty: 'No slot.',
      ...(replication.slots.length > LIST_ROWS
        ? { more: `${replication.slots.length - LIST_ROWS} more` }
        : {})
    });
  }
  const hidden = noticeFor(model, 'replication-hidden', ['replicationDetails'], 'Details hidden');
  if (hidden) items.push(hidden);

  return {
    title: replication.role === 'standby' ? 'Replication: standby' : 'Replication: primary',
    tooltip,
    members: [],
    rows,
    ...(items.length > 0 ? { items } : {})
  };
}

/**
 * A standby's own facts: its replay backlog, toned by the time since its last
 * replayed transaction, and that time with no tone. On a quiet primary that time grows while the
 * standby is caught up, so it is not a lag by itself.
 */
function standbyFacts(
  replication: NonNullable<PostgresqlMonitorModel['sections']>['replication'] & object
): MemberRowSpec['facts'][number][] {
  const facts: MemberRowSpec['facts'][number][] = [];
  const backlog = replication.replayBacklogBytes;
  if (backlog !== null) {
    facts.push(
      backlog > 0
        ? {
            text: `${formatBytes(backlog)} to replay`,
            ...toneOf(lagTone(replication.replayDelaySeconds))
          }
        : { text: 'caught up' }
    );
  }
  if (replication.replayDelaySeconds !== null) {
    facts.push({
      text: `last transaction replayed ${formatSeconds(replication.replayDelaySeconds)} ago`
    });
  }
  return facts;
}

function toneOf(tone: 'warn' | 'critical' | undefined): { tone?: 'warn' | 'critical' } {
  return tone ? { tone } : {};
}

export function totals(model: PostgresqlMonitorModel): MonitorTotal[] {
  const value = (name: string, format: (n: number) => string = formatNumber) => {
    const n = readOptional(model, name);
    return n === null ? NOT_REPORTED : format(n);
  };
  const reset = model.sections?.statsReset ?? null;
  const since = reset ? ` since ${new Date(reset).toISOString().slice(0, 10)}` : '';
  return [
    { label: 'Commits', value: value('xactCommit'), tooltip: `Transactions committed${since}` },
    {
      label: 'Rollbacks',
      value: value('xactRollback'),
      tooltip: `Transactions rolled back${since}`
    },
    { label: 'Tuples returned', value: value('tupReturned'), tooltip: `Rows read${since}` },
    { label: 'Tuples inserted', value: value('tupInserted'), tooltip: `Rows inserted${since}` },
    { label: 'Tuples updated', value: value('tupUpdated'), tooltip: `Rows updated${since}` },
    { label: 'Tuples deleted', value: value('tupDeleted'), tooltip: `Rows deleted${since}` },
    {
      label: 'Temp bytes',
      value: value('tempBytes', bytesOf),
      tooltip: `Temporary file data${since}`
    },
    { label: 'WAL written', value: value('walBytes', bytesOf), tooltip: 'WAL since its reset' }
  ];
}
