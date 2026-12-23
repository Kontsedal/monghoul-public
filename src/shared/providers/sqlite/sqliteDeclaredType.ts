/**
 * What a SQLite column's declared type says about its values. SQLite keeps the declared type as
 * written and stores a value of any class in any column, so the type text is a hint, read with
 * SQLite's own rule of a substring in any case.
 */

/**
 * A declared type that names a boolean: BOOL in it, in any case (`BOOLEAN`, `bool`). SQLite has no
 * boolean, so such a column holds 1 and 0. Generate Data, the table import and the grid's true and
 * false choice share this rule.
 */
export const isSqliteBooleanType = (declared: string): boolean =>
  declared.toUpperCase().includes('BOOL');
