/**
 * The text of a chart's axes: the short labels of a date axis, the width and the rotation of a
 * category axis, and the names of the two value axes of a dual-axis chart.
 *
 * `buildChartOption` runs before ECharts measures anything, so the widths here are estimates from
 * the font size. ECharts still thins the ticks and hides an overlap by itself, so an estimate that
 * is a little wrong costs a hidden label and never a label drawn on top of another one.
 */
import type { DateInterval } from '@shared/types';

/** Short English month names, the same in every locale, as the database map prints them. */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The labels `formatDateByInterval` writes, one pattern per interval. */
const BUCKET_PATTERNS: Record<DateInterval, RegExp> = {
  hour: /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):00$/,
  day: /^(\d{4})-(\d{2})-(\d{2})$/,
  week: /^(\d{4})-W(\d{2})$/,
  month: /^(\d{4})-(\d{2})$/,
  quarter: /^(\d{4})-Q([1-4])$/,
  year: /^(\d{4})$/
};

const monthName = (mm: string) => MONTHS[Number(mm) - 1] ?? mm;

/**
 * The short label of each date bucket, keyed by the full label: `1 Aug` for a day, `14:00` for an
 * hour, `Aug` for a month, `W31` for a week and `Q3` for a quarter.
 *
 * A short label drops the part the labels before it already said. So the year shows on the first
 * bucket and where it changes (`1 Jan 2027`), and an hour shows its day where the day changes
 * (`2 Aug` at midnight). A label that does not match the interval's format is left out, and the
 * axis then draws it as it is.
 *
 * The axis keeps the full labels as its data, so the tooltip still names the whole bucket.
 */
export const shortDateLabels = (labels: string[], interval: DateInterval): Map<string, string> => {
  const pattern = BUCKET_PATTERNS[interval];
  const short = new Map<string, string>();
  let previous: RegExpMatchArray | null = null;

  for (const label of labels) {
    const parts = label.match(pattern);
    if (!parts) {
      previous = null;
      continue;
    }
    // `a` and `b` are the month and the day, the week, or the quarter, by the interval.
    const [, year = '', a = '', b = '', hour = ''] = parts;
    const first = previous === null;
    const newYear = first || previous?.[1] !== year;
    const withYear = (text: string) => (newYear ? `${text} ${year}` : text);

    switch (interval) {
      case 'hour': {
        const newDay =
          first || previous?.[1] !== year || previous?.[2] !== a || previous?.[3] !== b;
        const day = `${Number(b)} ${monthName(a)}`;
        // The year of an hour axis is in the tooltip. On the axis it only marks the change.
        const dayText = !first && newYear ? `${day} ${year}` : day;
        short.set(
          label,
          !newDay ? `${hour}:00` : !first && hour === '00' ? dayText : `${dayText} ${hour}:00`
        );
        break;
      }
      case 'day':
        short.set(label, withYear(`${Number(b)} ${monthName(a)}`));
        break;
      case 'week':
        short.set(label, withYear(`W${a}`));
        break;
      case 'month':
        short.set(label, withYear(monthName(a)));
        break;
      case 'quarter':
        short.set(label, withYear(`Q${a}`));
        break;
      default:
        short.set(label, label);
    }
    previous = parts;
  }
  return short;
};

/** The width of a text in pixels, estimated: an average glyph is about 0.6 of the font size. */
const estimateTextWidth = (text: string, fontSize: number): number => text.length * fontSize * 0.6;

/** The widest of the labels, by `estimateTextWidth`, in one pass over a list of any length. */
const widestLabel = (labels: string[], fontSize: number): number => {
  let widest = 0;
  for (const label of labels) {
    const width = estimateTextWidth(label, fontSize);
    if (width > widest) widest = width;
  }
  return widest;
};

/** The space ECharts leaves between two labels before it calls them an overlap. */
const LABEL_GAP = 8;

/**
 * How a category axis draws labels that are not dates: flat when they fit side by side, at 45
 * degrees when they do not, and cut with an ellipsis at a width that gets smaller as the count
 * grows. The tooltip names the full category, so a cut label is never the only copy.
 *
 * The plot width is not known here, so it is the width of a small or a normal panel.
 */
export const categoryLabelLayout = (
  labels: string[],
  fontSize: number,
  isSmall: boolean
): { rotate: number; width: number } => {
  const cap = isSmall ? 90 : 120;
  const slot = (isSmall ? 240 : 480) / Math.max(1, labels.length);
  const widest = Math.min(widestLabel(labels, fontSize), cap);
  if (widest + LABEL_GAP <= slot) {
    return { rotate: 0, width: Math.min(cap, Math.floor(slot - LABEL_GAP)) };
  }
  const scale = labels.length <= 12 ? 1 : labels.length <= 30 ? 0.8 : 0.6;
  return { rotate: 45, width: Math.round(cap * scale) };
};

/**
 * The width of a horizontal bar's category labels: the longest label's, between a floor that
 * holds a short word and a cap that leaves the bars most of the panel.
 */
export const hbarLabelWidth = (labels: string[], fontSize: number, isSmall: boolean): number =>
  Math.round(Math.max(32, Math.min(widestLabel(labels, fontSize), isSmall ? 90 : 160)));

/** A common prefix shorter than this is left on the labels. */
const MIN_SHARED_PREFIX = 6;

/**
 * Where the labels of an axis may drop the start they share, or 0. Labels such as
 * `customer-0042` and `customer-0107` all cut to the same text at their end, so the axis drops
 * the shared start instead and draws `…-0042`. The cut keeps the last separator of the shared
 * start (a character that is not a letter or a digit), so the label keeps its own shape; with no
 * separator, the whole shared start goes. A shared start under 6 characters is kept.
 */
export function sharedPrefixCut(labels: readonly string[]): number {
  if (labels.length < 2) return 0;
  let prefix = labels[0] ?? '';
  for (const label of labels) {
    let i = 0;
    while (i < prefix.length && i < label.length && prefix[i] === label[i]) i++;
    prefix = prefix.slice(0, i);
    if (prefix.length < MIN_SHARED_PREFIX) return 0;
  }
  // No label may be the shared start alone: it would draw as an ellipsis and nothing else.
  if (labels.some((label) => label.length <= prefix.length)) return 0;
  let cut = prefix.length;
  for (let i = prefix.length - 1; i >= 0; i--) {
    if (!/[\p{L}\p{N}]/u.test(prefix[i] as string)) {
      cut = i;
      break;
    }
  }
  return cut;
}

/** A label with its shared start dropped: `…-0042`. */
export const withoutSharedPrefix = (label: string, cut: number): string =>
  cut > 0 ? `…${label.slice(cut)}` : label;

/**
 * The labels of a category axis, and the axis' own tooltip.
 *
 * A date axis draws the short labels flat and lets ECharts drop the ticks that do not fit. The
 * axis data stays the full bucket label, so the chart's tooltip names the whole bucket. Any other
 * axis follows `categoryLabelLayout`, or `hbarLabelWidth` down the side of a horizontal bar, drops
 * a long start its labels share, and shows the full text of a label on hover. ECharts escapes that
 * text.
 */
export const categoryAxisText = (
  labels: string[],
  base: { color: string; fontSize: number },
  isSmall: boolean,
  dateInterval: DateInterval | undefined,
  side: boolean
) => {
  const dates = dateInterval ? shortDateLabels(labels, dateInterval) : null;
  if (dates && dates.size > 0) {
    return {
      axisLabel: {
        ...base,
        rotate: 0,
        interval: 'auto' as const,
        hideOverlap: true,
        formatter: (value: string) => dates.get(value) ?? value
      }
    };
  }
  // Labels that share a long start keep the part that tells them apart (`sharedPrefixCut`).
  const cut = sharedPrefixCut(labels);
  const shown = cut > 0 ? labels.map((label) => withoutSharedPrefix(label, cut)) : labels;
  const layout = side
    ? { rotate: 0, width: hbarLabelWidth(shown, base.fontSize, isSmall) }
    : categoryLabelLayout(shown, base.fontSize, isSmall);
  return {
    axisLabel: {
      ...base,
      ...layout,
      overflow: 'truncate' as const,
      interval: 'auto' as const,
      hideOverlap: true,
      ...(cut > 0 && { formatter: (value: string) => withoutSharedPrefix(value, cut) })
    },
    tooltip: { show: true }
  };
};

/**
 * The name of one value axis of a dual-axis chart: the names of the series it carries, cut with
 * an ellipsis past `max` characters. The legend has the full names.
 */
export const valueAxisName = (names: string[], max: number): string => {
  const text = [...new Set(names)].join(', ');
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
};
