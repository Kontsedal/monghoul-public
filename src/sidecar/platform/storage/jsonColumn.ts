import { customType } from 'drizzle-orm/sqlite-core';
import { logger } from '../logger';

/**
 * A `TEXT` column holding JSON, decoded without the power to fail a boot. Drizzle's `text(name, {
 * mode: 'json' })` calls `JSON.parse` while it builds the row, before any repository or schema sees
 * the value, so invalid JSON throws out of the query. `MCPSettingsRepository.get()` runs on the
 * boot path, so one hand-edited column would stop the app with a parse error that names no column.
 *
 * A value that does not parse reads as `null`, logged with the column name. Every consumer handles
 * `null`, so corruption means "back to the default"; the NOT NULL ones state their fallback (see
 * `workspace/workspaceRepository.ts`). It is not a validator: anything that parses passes on as is.
 *
 * `toDriver` is `JSON.stringify`, as in drizzle, so the stored bytes are the same and a column can
 * switch spellings without a migration. `null` never reaches the mappers, so a nullable column
 * stores SQL `NULL`.
 */
export const jsonColumn = <TName extends string>(dbName: TName) =>
  customType<{ data: unknown; driverData: string }>({
    dataType: () => 'text',
    toDriver: (value) => JSON.stringify(value),
    fromDriver: (value) => parseJsonColumn(dbName, value)
  })(dbName);

/** What `accessJsonColumn` reads for a value no writer stores. No schema accepts it. */
const DAMAGED_JSON: unique symbol = Symbol('damaged JSON column');

/**
 * A JSON column that says what access a user granted. Unlike `jsonColumn`, damage does not read
 * as SQL `NULL`, because `NULL` there means "never set" and grants what an old install had. Text
 * that does not parse, and the JSON text `null`, read as `DAMAGED_JSON`: no writer stores either,
 * since a `null` value never reaches `toDriver`. The repository then reads the strictest value.
 */
export const accessJsonColumn = <TName extends string>(dbName: TName) =>
  customType<{ data: unknown; driverData: string }>({
    dataType: () => 'text',
    toDriver: (value) => JSON.stringify(value),
    fromDriver: (value) => {
      const parsed = parseJsonColumn(dbName, value, DAMAGED_JSON);
      return parsed === null ? DAMAGED_JSON : parsed;
    }
  })(dbName);

function parseJsonColumn(column: string, value: string, damaged: unknown = null): unknown {
  try {
    return JSON.parse(value);
  } catch (error) {
    logger.warn(
      { column, error: error instanceof Error ? error.message : String(error) },
      damaged === null
        ? 'Discarding a database column whose JSON does not parse; reading it as null'
        : 'An access column holds JSON that does not parse; reading it as damaged'
    );
    return damaged;
  }
}
