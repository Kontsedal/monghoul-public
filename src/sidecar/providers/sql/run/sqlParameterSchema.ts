/**
 * The strict schema of a request's bound values, shared by the engines' request
 * schemas: at most `SQL_PARAMETERS_MAX` entries, each name once, every entry named or none, and
 * the value limits in UTF-8 bytes. PostgreSQL names `1` to `100` (`$n`) and takes no NUL in a
 * value; a ClickHouse entry needs the name of its `{name:Type}`; a SQLite entry the placeholder as
 * written (`?1`, `:id`, `@id`, `$id`).
 */

import {
  SQL_PARAMETER_BYTES,
  SQL_PARAMETERS_BYTES,
  SQL_PARAMETERS_MAX
} from '@shared/providers/sql/sqlLimits';
import type { SqlParameter } from '@shared/providers/sql/sqlRequest';
import z from 'zod';

// `$1` to `$100`: the plan binds no higher number (`SQL_PARAMETERS_MAX`).
const POSTGRESQL_NAME = /^(?:[1-9][0-9]?|100)$/;
const CLICKHOUSE_NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;
// `?1` to `?999` (SQLite's default most), or a named placeholder with its prefix.
const SQLITE_NAME = /^(?:\?[1-9][0-9]{0,2}|[:@$][\p{L}_][\p{L}\p{N}_$]*)$/u;

export function sqlParametersSchema(
  engine: 'postgresql' | 'clickhouse' | 'sqlite'
): z.ZodType<SqlParameter[]> {
  const entry = z.strictObject({
    name: z.string().nullable().optional(),
    typeOid: z.number().int().nonnegative().nullable(),
    text: z.string().nullable()
  });
  return z
    .array(entry)
    .max(SQL_PARAMETERS_MAX)
    .superRefine((list, ctx) => {
      const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
      const named = list.filter((parameter) => parameter.name != null);
      if (named.length !== 0 && named.length !== list.length) {
        issue('every parameter must have a name, or none');
      }
      if (engine !== 'postgresql' && named.length !== list.length) {
        issue(`a ${engine === 'clickhouse' ? 'ClickHouse' : 'SQLite'} parameter must have a name`);
      }
      const names = named.map((parameter) => parameter.name as string);
      if (new Set(names).size !== names.length) issue('a parameter name must be unique');
      for (const name of names) {
        const ok =
          engine === 'postgresql'
            ? POSTGRESQL_NAME.test(name)
            : engine === 'sqlite'
              ? SQLITE_NAME.test(name) && name.length <= 128
              : CLICKHOUSE_NAME.test(name) && name.length <= 128;
        if (!ok) issue(`${JSON.stringify(name.slice(0, 40))} is not a parameter name`);
      }
      let total = 0;
      for (const parameter of list) {
        const bytes = Buffer.byteLength(parameter.text ?? '', 'utf8');
        total += bytes;
        if (bytes > SQL_PARAMETER_BYTES) {
          issue(`a parameter value must be at most ${SQL_PARAMETER_BYTES} bytes of UTF-8`);
        }
        if (engine === 'postgresql' && parameter.text?.includes('\u0000')) {
          issue('a parameter value must not contain a NUL character');
        }
      }
      if (total > SQL_PARAMETERS_BYTES) {
        issue(`the parameter values must be at most ${SQL_PARAMETERS_BYTES} bytes of UTF-8`);
      }
    });
}
