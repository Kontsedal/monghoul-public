/**
 * The PostgreSQL cards of the slow sections: the table statistics of the picked
 * database, the database sizes and pg_stat_statements. The server reads
 * each again only after its floor. Split from `postgresql.monitorCards.ts` for the 800-line cap.
 */

import { formatBytes, formatNumber } from '../clusterMonitor.helpers';
import type { MetricCardSpec, MetricItemSpec } from '../monitorModel';
import {
  ago,
  card,
  hintOf,
  type Input,
  LIST_ROWS,
  NOT_REPORTED,
  noticeFor,
  sectionCard
} from './postgresql.monitorCardParts';
import type { PostgresqlMonitorModel, PostgresqlMonitorSections } from './postgresql.monitorModel';

export function tablesCard(input: Input, now: number): MetricCardSpec {
  const { model, context } = input;
  const tables = model.sections?.tables ?? null;
  const fallback = tables?.database ?? model.sections?.server?.database ?? '';
  const value = context?.database ?? fallback;
  const options = context && context.databases.length > 0 ? context.databases : [value];
  const items: MetricItemSpec[] = [
    {
      kind: 'picker',
      key: 'database',
      label: 'Database',
      value,
      options: options.includes(value) ? options : [value, ...options]
    }
  ];
  const notice = noticeFor(model, 'tables', ['tables']);
  if (notice) {
    items.push(notice);
  } else if (!tables) {
    items.push({ kind: 'notice', key: 'tables-pending', title: 'Not read yet' });
  } else {
    items.push(
      {
        kind: 'row',
        key: 'count',
        label: 'Tables',
        value: formatNumber(tables.tables),
        tooltip: `User tables of ${tables.database}, read ${ago(tables.collectedAt, now)}. The monitor reads them again every 30 seconds.`
      },
      {
        kind: 'row',
        key: 'seqScans',
        label: 'Sequential scans',
        value: formatNumber(tables.seqScans),
        tooltip: 'Whole-table scans since the reset. Many on a big table can mean a missing index.'
      },
      {
        kind: 'row',
        key: 'indexScans',
        label: 'Index scans',
        value: formatNumber(tables.indexScans),
        tooltip: 'Index scans since the reset.'
      },
      {
        kind: 'list',
        key: 'top',
        heading: 'Most dead rows',
        columns: [
          { key: 'table', label: 'Table' },
          { key: 'dead', label: 'Dead', align: 'end' },
          { key: 'vacuum', label: 'Vacuumed', align: 'end' }
        ],
        rows: tables.top.slice(0, LIST_ROWS).map((table) => ({
          key: `${table.schema}.${table.name}`,
          cells: {
            table: `${table.schema}.${table.name}`,
            dead: formatNumber(table.deadRows),
            vacuum: ago(table.lastVacuum, now)
          }
        })),
        empty: 'No user table.',
        ...(tables.top.length > LIST_ROWS ? { more: `${tables.top.length - LIST_ROWS} more` } : {})
      }
    );
  }
  return card(
    'tables',
    'band',
    'Tables',
    'table',
    'The table statistics of one database (pg_stat_user_tables). Pick the database; the monitor reads it every 30 seconds at most.',
    items
  );
}

export function databasesCard(model: PostgresqlMonitorModel): MetricCardSpec {
  return sectionCard(
    model,
    ['databases'],
    {
      key: 'databases',
      tier: 'band',
      title: 'Databases',
      icon: 'database',
      tooltip:
        'The size of each database. The monitor reads the sizes every 60 seconds at most, because the read is costly on a big server.'
    },
    () => {
      const list = model.sections?.databases?.databases ?? [];
      if (!model.sections?.databases) {
        return [{ kind: 'notice', key: 'databases-pending', title: 'Not read yet' }];
      }
      const sized = [...list].sort((a, b) => (b.bytes ?? -1) - (a.bytes ?? -1));
      const total = list.reduce((sum, d) => sum + (d.bytes ?? 0), 0);
      return [
        {
          kind: 'row',
          key: 'total',
          label: 'Total size',
          value: formatBytes(total),
          tooltip: 'The size of the databases the role may connect to.'
        },
        {
          kind: 'list',
          key: 'sizes',
          columns: [
            { key: 'name', label: 'Database' },
            { key: 'size', label: 'Size', align: 'end' },
            { key: 'age', label: 'XID age', align: 'end' }
          ],
          rows: sized.slice(0, LIST_ROWS).map((d) => ({
            key: d.name,
            cells: {
              name: d.name,
              size: d.bytes === null ? NOT_REPORTED : formatBytes(d.bytes),
              age: formatNumber(d.xidAge)
            }
          })),
          empty: 'No database.',
          ...(sized.length > LIST_ROWS ? { more: `${sized.length - LIST_ROWS} more` } : {})
        }
      ];
    }
  );
}

/**
 * Whether pg_stat_statements is ready. When it is not, the steps the server sent:
 * Monghoul never creates or resets the extension.
 */
export function statementsCard(
  model: PostgresqlMonitorModel,
  sections: PostgresqlMonitorSections | undefined
): MetricCardSpec {
  const spec = {
    key: 'statements',
    tier: 'band' as const,
    title: 'pg_stat_statements',
    icon: 'statements' as const,
    tooltip:
      'The extension that records the run time of each statement. Monghoul reads it and never creates or resets it.'
  };
  const u = model.unavailable.find((entry) => entry.section === 'statements');
  if (u) {
    const title = u.reason === 'missing' ? 'Not enabled' : 'Not available';
    return { ...spec, items: [{ kind: 'notice', key: 'statements-off', title, hint: hintOf(u) }] };
  }
  const statements = sections?.statements ?? null;
  if (!statements) {
    return {
      ...spec,
      items: [{ kind: 'notice', key: 'statements-pending', title: 'Not read yet' }]
    };
  }
  return {
    ...spec,
    items: [
      { kind: 'row', key: 'status', label: 'Status', value: 'Ready' },
      { kind: 'row', key: 'version', label: 'Version', value: statements.version },
      { kind: 'row', key: 'schema', label: 'Schema', value: statements.schema }
    ]
  };
}
