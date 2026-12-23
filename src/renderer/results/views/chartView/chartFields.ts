/**
 * The fields of a result as the chart reads them, from the result profile.
 *
 * `chartFieldList` maps each `FieldProfile` of `@shared/chart/chartProfile` to a `FieldMetadata`, in the
 * profile's column order: the editor reads a field's type from it (`isDateField`), and the chart
 * view collects the field kinds from the list. `chartFieldKinds` collects the fields
 * the chart reads in a special way: epoch numbers as dates, and numeric text as numbers. Both are
 * pure. The declared column types of a provider's documents are the one piece of state here.
 */
import type {
  ColumnType,
  FieldProfile,
  FieldType,
  ResultProfile
} from '@shared/chart/chartProfile';
import type { ChartFieldKind, ChartFieldKinds, FieldMetadata } from './types';

/** The `FieldMetadata` type of each profile type the chart can draw. */
const METADATA_TYPE: Partial<Record<FieldType, FieldMetadata['type']>> = {
  number: 'numeric',
  date: 'date',
  boolean: 'boolean',
  string: 'categorical'
};

/**
 * The `FieldMetadata` type of a field, or `undefined` for a field the chart cannot draw: an object, an
 * array, or a field with no value. A mixed field takes the type of its largest kind group, and a
 * tie goes to the group first in this list: number, date, boolean, text, then object or array.
 */
function metadataType(field: FieldProfile): FieldMetadata['type'] | undefined {
  if (field.type !== 'mixed') return METADATA_TYPE[field.type];
  const s = field.shares;
  const groups: [FieldMetadata['type'] | undefined, number][] = [
    ['numeric', s.number + s.numericText],
    ['date', s.date],
    ['boolean', s.boolean],
    ['categorical', s.string],
    [undefined, s.object + s.array]
  ];
  let best = groups[0]!;
  for (const group of groups) if (group[1] > best[1]) best = group;
  return best[0];
}

/** How the chart reads the field: as epoch dates, or as numbers from text. */
function kindOf(field: FieldProfile): ChartFieldKind | undefined {
  const numericText = field.shares.numericText > 0;
  if (!field.epochUnit && !numericText) return undefined;
  return {
    ...(field.epochUnit && { epochUnit: field.epochUnit }),
    ...(numericText && { numericText: true as const })
  };
}

/**
 * One field of the profile as a `FieldMetadata`, or `undefined` for a field the chart cannot draw.
 * The counts are over the profile's sample, which is every row up to 5,000 rows.
 */
export function fieldMetadataOf(
  field: FieldProfile,
  sampleSize: number
): FieldMetadata | undefined {
  const type = metadataType(field);
  if (type === undefined) return undefined;
  const kind = kindOf(field);
  return {
    path: field.path,
    type,
    ...(kind && { kind }),
    stats: {
      nullCount: Math.round(field.nullShare * sampleSize),
      uniqueCount: field.distinctCount,
      ...(field.numbers && { min: field.numbers.min, max: field.numbers.max }),
      ...(type === 'date' &&
        field.dates && {
          dateRange: [new Date(field.dates.min), new Date(field.dates.max)] as [Date, Date]
        })
    }
  };
}

/** The fields the chart can draw, in the profile's column order. */
export function chartFieldList(profile: ResultProfile): FieldMetadata[] {
  return profile.fields.flatMap((field) => fieldMetadataOf(field, profile.sampleSize) ?? []);
}

/** The fields the chart reads in a special way, by path. */
export function chartFieldKinds(fields: readonly FieldMetadata[]): ChartFieldKinds {
  return new Map(
    fields.flatMap((field) => (field.kind ? [[field.path, field.kind] as const] : []))
  );
}

/**
 * The column types a SQL result declares, by the documents array the chart receives. The types
 * go with the array, so the profile can never read the types of one result with the rows of
 * another, and the chart controller reads both in one pass.
 */
const declaredTypes = new WeakMap<readonly unknown[], Readonly<Record<string, ColumnType>>>();

/** Declare the column types of a provider's chart documents, by field name. */
export function declareChartColumnTypes(
  documents: readonly unknown[],
  types: Readonly<Record<string, ColumnType>>
): void {
  declaredTypes.set(documents, types);
}

/** The column types declared for these documents, or `undefined`: the profile reads the values. */
export function declaredChartColumnTypes(
  documents: readonly unknown[]
): Readonly<Record<string, ColumnType>> | undefined {
  return declaredTypes.get(documents);
}
