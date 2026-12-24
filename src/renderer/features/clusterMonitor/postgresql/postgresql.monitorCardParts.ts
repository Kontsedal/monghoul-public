/**
 * The parts every PostgreSQL card is built from: the readers that print a value
 * the server did not report as `NOT_REPORTED`, the "Not available" notice of a section, and the
 * card of one or more sections. Split from `postgresql.monitorCards.ts` for the 800-line cap.
 */

import type { MonitorUnavailable } from '@shared/providers/monitor/monitorWire';
import {
  formatBytes,
  formatNumber,
  formatRate,
  formatSeconds,
  getSparkData,
  readKey,
  readOptional
} from '../clusterMonitor.helpers';
import type {
  MetricCardSpec,
  MetricItemSpec,
  MetricNoticeSpec,
  MetricRowSpec,
  MonitorCardInput,
  MonitorIcon,
  MonitorModel
} from '../monitorModel';
import {
  type PostgresqlMonitorModel,
  type PostgresqlMonitorSections,
  rateSpark
} from './postgresql.monitorModel';

export type Input = MonitorCardInput<PostgresqlMonitorSections>;

/** What a value the server did not report prints. */
export const NOT_REPORTED = '—';

/** How many rows a list in a card shows. The card says how many it left out. */
export const LIST_ROWS = 8;

export const reader =
  (name: string) =>
  (model: MonitorModel<object>): number =>
    readKey(model, name);

/** The words of a "Not available" notice when the server gave no hint. */
export function hintOf(u: MonitorUnavailable): string {
  if (u.hint) return u.hint;
  if (u.reason === 'privilege') return 'The connected role cannot read this.';
  if (u.reason === 'version') return 'This PostgreSQL version does not report this.';
  if (u.reason === 'missing') return 'The server does not have this.';
  return 'The server did not answer this read. The next sample tries again.';
}

/** The notice of the first unavailable section of `sections`, or `null`. */
export function noticeFor(
  model: PostgresqlMonitorModel,
  key: string,
  sections: readonly string[],
  title = 'Not available'
): MetricNoticeSpec | null {
  const u = model.unavailable.find((entry) => sections.includes(entry.section));
  return u ? { kind: 'notice', key: `${key}-unavailable`, title, hint: hintOf(u) } : null;
}

/** A row's readers over one sample: a missing value prints `NOT_REPORTED`. */
export function readers({ model, samples, sparkTs, rates }: Input) {
  const has = (name: string) => readOptional(model, name) !== null;
  return {
    /**
     * A per-second rate of a counter, with its sparkline. A rate with no valid interval (the
     * first sample, a gap, a reset) prints `NOT_REPORTED`, and its line starts after the last
     * invalid interval.
     */
    rate(key: string, label: string, name: string, tooltip: string, bytes = false): MetricRowSpec {
      if (!has(name)) return { kind: 'row', key, label, value: NOT_REPORTED, tooltip };
      const value = rates?.[name];
      const spark = rateSpark(samples, name);
      return {
        kind: 'row',
        key,
        label,
        value: value === undefined ? NOT_REPORTED : bytes ? formatBytes(value) : formatRate(value),
        tooltip,
        ...(spark.data.length > 0
          ? { sparkData: spark.data, sparkTimestamps: spark.timestamps }
          : {})
      };
    },
    /** A value that holds at one instant, with its sparkline. */
    gauge(
      key: string,
      label: string,
      name: string,
      tooltip: string,
      format: (n: number) => string = formatNumber
    ): MetricRowSpec {
      const value = readOptional(model, name);
      if (value === null) return { kind: 'row', key, label, value: NOT_REPORTED, tooltip };
      return {
        kind: 'row',
        key,
        label,
        value: format(value),
        tooltip,
        sparkData: getSparkData(samples, reader(name)),
        sparkTimestamps: sparkTs
      };
    },
    /** A value with no sparkline: a setting, a total or a length of time. */
    plain(
      key: string,
      label: string,
      name: string,
      tooltip: string,
      format: (n: number) => string = formatNumber,
      none = NOT_REPORTED
    ): MetricRowSpec {
      const value = readOptional(model, name);
      return { kind: 'row', key, label, value: value === null ? none : format(value), tooltip };
    }
  };
}

export function card(
  key: string,
  tier: 'lead' | 'band',
  title: string,
  icon: MonitorIcon,
  tooltip: string,
  items: MetricItemSpec[]
): MetricCardSpec {
  return { key, tier, title, icon, tooltip, items };
}

/** A card of one or more sections: the notice when the server could not give one of them. */
export function sectionCard(
  model: PostgresqlMonitorModel,
  sections: readonly string[],
  spec: Omit<MetricCardSpec, 'items'>,
  items: () => MetricItemSpec[]
): MetricCardSpec {
  const notice = noticeFor(model, spec.key, sections);
  return { ...spec, items: notice ? [notice] : items() };
}

export const bytesOf = (n: number) => formatBytes(n);
export const msOf = (n: number) => formatSeconds(n / 1000);

/** A time as "5m ago", or `never`. */
export function ago(iso: string | null, now: number): string {
  if (!iso) return 'never';
  const seconds = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (Number.isNaN(seconds)) return NOT_REPORTED;
  return `${formatSeconds(seconds)} ago`;
}
