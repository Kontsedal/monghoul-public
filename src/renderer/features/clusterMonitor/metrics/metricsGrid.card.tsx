import type {
  MetricBarSpec,
  MetricCardSpec,
  MetricGroupSpec,
  MetricItemSpec,
  MetricRowSpec,
  MonitorIcon
} from '@renderer/features/clusterMonitor/monitorModel';
import type { IconType } from 'react-icons';
import {
  MdCleaningServices,
  MdDescription,
  MdDns,
  MdFilterList,
  MdFlag,
  MdHub,
  MdInsertDriveFile,
  MdLock,
  MdMemory,
  MdNearMe,
  MdQueryStats,
  MdReceiptLong,
  MdSpeed,
  MdStorage,
  MdSwapVert,
  MdTableChart,
  MdTune
} from 'react-icons/md';
import { MetricCard, MetricRow, ThresholdBar } from './metricCard';
import { MetricList, MetricNotice, MetricPicker } from './metricsGrid.items';

/**
 * One card of the adapter's card spec.
 *
 * The spec carries the words and the numbers; this file carries every class string. The tier
 * components hand each card here, so a card from any engine is the same `MetricCard`, the same
 * rows and the same bars.
 */

const MONITOR_ICONS: Record<MonitorIcon, IconType> = {
  hub: MdHub,
  speed: MdSpeed,
  filter: MdFilterList,
  storage: MdStorage,
  memory: MdMemory,
  swap: MdSwapVert,
  document: MdDescription,
  cursor: MdNearMe,
  lock: MdLock,
  temp: MdInsertDriveFile,
  wal: MdReceiptLong,
  checkpoint: MdFlag,
  vacuum: MdCleaningServices,
  table: MdTableChart,
  database: MdDns,
  settings: MdTune,
  statements: MdQueryStats
};

/**
 * The three group spacings. `stack` and `ruledStack` are the global lock's two halves, `ruled` is
 * the cache card's tickets: its bars carry their own top margin, so the group has no `space-y`.
 */
const GROUP_CLASS: Record<MetricGroupSpec['layout'], string> = {
  stack: 'space-y-1',
  ruledStack: 'space-y-1 pt-1 border-t',
  ruled: 'pt-1 mt-1 border-t'
};

const RULE = { borderColor: 'var(--color-border)' };

function Row({ row }: { row: MetricRowSpec }) {
  return (
    <MetricRow
      label={row.label}
      value={row.value}
      subValue={row.subValue}
      tooltip={row.tooltip}
      sparkData={row.sparkData}
      sparkTimestamps={row.sparkTimestamps}
      emphasis={row.emphasis}
    />
  );
}

function Bar({ bar }: { bar: MetricBarSpec }) {
  return (
    <ThresholdBar
      label={bar.label}
      percent={bar.percent}
      display={bar.display}
      thresholds={bar.thresholds}
    />
  );
}

/** A card's picker changed, by the picker item's key. */
type OnPick = ((key: string, value: string) => void) | undefined;

function Item({ item, onPick }: { item: MetricItemSpec; onPick?: OnPick }) {
  if (item.kind === 'row') return <Row row={item} />;
  if (item.kind === 'bar') return <Bar bar={item} />;
  if (item.kind === 'notice') return <MetricNotice notice={item} />;
  if (item.kind === 'list') return <MetricList list={item} />;
  if (item.kind === 'picker') {
    return <MetricPicker picker={item} onPick={(value) => onPick?.(item.key, value)} />;
  }
  return (
    <div className={GROUP_CLASS[item.layout]} style={item.layout === 'stack' ? undefined : RULE}>
      <div className="text-10 font-mono mb-1" style={{ color: 'var(--color-foreground-tertiary)' }}>
        {item.heading}
      </div>
      {item.items.map((inner) =>
        inner.kind === 'row' ? (
          <Row key={inner.key} row={inner} />
        ) : (
          <Bar key={inner.key} bar={inner} />
        )
      )}
    </div>
  );
}

export function SpecCard({
  card,
  onPick,
  tone
}: {
  card: MetricCardSpec;
  onPick?: OnPick;
  tone?: 'warn' | 'critical';
}) {
  const Icon = MONITOR_ICONS[card.icon];
  return (
    <MetricCard
      title={card.title}
      icon={<Icon size={14} />}
      tooltip={card.tooltip}
      anchor={card.key}
      {...(tone ? { tone } : {})}
    >
      {card.items.map((item) => (
        <Item key={item.key} item={item} onPick={onPick} />
      ))}
    </MetricCard>
  );
}
