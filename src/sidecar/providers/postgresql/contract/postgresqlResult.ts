/**
 * PostgreSQL's part of the SQL result contract: the strict column schema with the type OID and the
 * source column, the result schema built with it, and the columns and type categories the read
 * executor builds from the driver's fields. The neutral schema, the stored copy and the builders
 * are `sql/run/sqlResultSchema.ts`. It reads no PostgreSQL package, so the sidecar may reach it.
 */

import { SQL_MAX_COLUMNS } from '@shared/providers/sql/sqlLimits';
import type { SqlCategory, SqlColumn, SqlResult } from '@shared/providers/sql/sqlResult';
import z from 'zod';
import {
  CATEGORIES,
  ResultMetadataLimitError,
  sqlResultSchemaOf
} from '../../sql/run/sqlResultSchema';

const columnSchema = z.strictObject({
  id: z.string(),
  ordinal: z.number().int().nonnegative(),
  name: z.string(),
  typeOid: z.number().int().nonnegative(),
  typeName: z.string(),
  format: z.literal('postgres-text'),
  category: z.enum(CATEGORIES),
  source: z
    .strictObject({
      relationOid: z.string().regex(/^[1-9][0-9]*$/),
      // A system column (a negative number) has no source; see `columnsOf`.
      attributeNumber: z.number().int().positive()
    })
    .optional()
});

/** The strict schema of a PostgreSQL result: the SQL schema with PostgreSQL's columns. */
export const postgresqlResultSchema: z.ZodType<SqlResult> = sqlResultSchemaOf(
  z.literal('postgresql'),
  columnSchema
);

/** The OIDs of the built-in types whose category the OID alone gives. */
const CATEGORY_OF_OID = new Map<number, SqlCategory>([
  [16, 'boolean'],
  [20, 'integer'],
  [21, 'integer'],
  [23, 'integer'],
  [1700, 'decimal'],
  [700, 'float'],
  [701, 'float'],
  [1082, 'date'],
  [1083, 'time'],
  [1266, 'time'],
  [1114, 'timestamp'],
  [1184, 'timestamp'],
  [1186, 'interval'],
  [114, 'json'],
  [3802, 'json'],
  [17, 'binary'],
  [25, 'text'],
  [1043, 'text'],
  [1042, 'text'],
  [19, 'text'],
  [18, 'text']
]);

/** The two vector types: `int2vector` and `oidvector`. */
const VECTOR_OIDS = new Set([22, 30]);

/**
 * The category of a type: its OID for a built-in type, else `pg_type.typcategory` (`A` array,
 * `S` string), else `other`. A domain or an enum is `other`: its text is shown as it is.
 */
export function categoryOf(typeOid: number, typcategory?: string): SqlCategory {
  const known = CATEGORY_OF_OID.get(typeOid);
  if (known) return known;
  // `int2vector` and `oidvector` are in category A, but their text is `1 2 3`, not an array.
  if (VECTOR_OIDS.has(typeOid)) return 'other';
  if (typcategory === 'A') return 'array';
  if (typcategory === 'S') return 'text';
  return 'other';
}

/** A field as the driver describes it. */
export interface ResultField {
  name: string;
  dataTypeID: number;
  tableID: number;
  columnID: number;
}

/** What the type lookup knows of one type OID. */
export interface TypeInfo {
  name: string;
  typcategory?: string;
}

/** The columns of a result, in order, with ordinal IDs; over `SQL_MAX_COLUMNS` is refused. */
export function columnsOf(
  fields: readonly ResultField[],
  types: ReadonlyMap<number, TypeInfo>
): SqlColumn[] {
  if (fields.length > SQL_MAX_COLUMNS) throw new ResultMetadataLimitError('columns');
  return fields.map((field, ordinal) => {
    const type = types.get(field.dataTypeID);
    const column: SqlColumn = {
      id: `c${ordinal}`,
      ordinal,
      name: field.name,
      typeOid: field.dataTypeID,
      // An unknown type name falls back to its OID and keeps the value.
      typeName: type?.name ?? String(field.dataTypeID),
      format: 'postgres-text',
      category: categoryOf(field.dataTypeID, type?.typcategory)
    };
    if (field.tableID > 0 && field.columnID > 0) {
      column.source = { relationOid: String(field.tableID), attributeNumber: field.columnID };
    }
    return column;
  });
}
