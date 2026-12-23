/**
 * Hand-built result profiles for the chart suggestion tests (2.3.0 chart rework). A test sets the
 * facts a rule reads, so it checks one rule and not the profile's own reading.
 */
import type { FieldProfile, FieldRole, ResultProfile, ValueKind } from '@shared/chart/chartProfile';

export const DAY = 86_400_000;
export const HOUR = 3_600_000;
export const START = Date.UTC(2026, 0, 1);

const TYPE_OF_ROLE: Record<FieldRole, FieldProfile['type']> = {
  id: 'string',
  time: 'date',
  measure: 'number',
  dimension: 'string',
  freeText: 'string',
  array: 'array',
  other: 'mixed'
};

/** Every value kind at a share of 0. */
export const NO_SHARES: Readonly<Record<ValueKind, number>> = {
  number: 0,
  numericText: 0,
  boolean: 0,
  date: 0,
  string: 0,
  object: 0,
  array: 0,
  null: 0
};

/**
 * A field profile of one role with plain defaults; `more` overrides any of them. A measure is an
 * amount from 0 to 100; a time has 400 dates over 41 days.
 */
export function fp(path: string, role: FieldRole, more: Partial<FieldProfile> = {}): FieldProfile {
  return {
    path,
    order: 0,
    shares: { ...NO_SHARES },
    type: TYPE_OF_ROLE[role],
    nullShare: 0,
    distinctCount: 5,
    distinctShare: 0.5,
    labelLengthP90: 5,
    inexact: false,
    monotonicShare: 0,
    sequence: false,
    idLike: role === 'id',
    mixed: false,
    role,
    measureNamed: false,
    ...(role === 'measure' && {
      measureKind: 'amount',
      numbers: { min: 0, max: 100, hasNegative: false, whole: false, meanAbs: 50 }
    }),
    ...(role === 'time' && {
      distinctCount: 400,
      dates: { min: START, max: START + 41 * DAY, minuteAligned: false }
    }),
    ...more
  };
}

/** A result profile of these fields, in this column order. */
export function prof(fields: FieldProfile[], more: Partial<ResultProfile> = {}): ResultProfile {
  return {
    rowCount: 400,
    sampleSize: 400,
    sampled: false,
    pathsCapped: false,
    fields: fields.map((f, order) => ({ ...f, order })),
    preAggregated: false,
    groupKey: [],
    longForm: false,
    correlations: [],
    ...more
  };
}
