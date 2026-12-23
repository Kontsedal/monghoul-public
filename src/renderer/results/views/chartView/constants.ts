/**
 * The chart editor's choices of aggregation, date interval and limit. The chart types, their
 * slots and their options are the kind registry's (`@shared/chart/chartKinds`).
 */
import type { ChartAggregation, DateInterval } from '@shared/types';

/**
 * How the values of a bucket combine. `none` reads "Value": a grouped result's value, drawn as it
 * is, so the strip reads "Value of revenue". A count of a field shows only for a config that has
 * one; the row count is the value picker's.
 */
export const AGGREGATION_OPTIONS: {
  value: ChartAggregation;
  label: string;
  description: string;
}[] = [
  { value: 'sum', label: 'Sum', description: 'Add the values' },
  { value: 'avg', label: 'Average', description: 'The mean of the values' },
  { value: 'min', label: 'Min', description: 'The smallest value' },
  { value: 'max', label: 'Max', description: 'The largest value' },
  { value: 'none', label: 'Value', description: 'Each row’s value, for a grouped result' },
  { value: 'count', label: 'Count', description: 'The rows that hold the field' }
];

export const DATE_INTERVALS: { value: DateInterval; label: string }[] = [
  { value: 'hour', label: 'Hour' },
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
  { value: 'quarter', label: 'Quarter' },
  { value: 'year', label: 'Year' }
];

/** The top N choices of the limit. A saved limit not in the list is offered too. */
export const LIMIT_CHOICES = [5, 10, 20, 50];
