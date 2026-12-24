import { RESULT_EDIT_REFUSAL_TEXT } from '@shared/providers/sql/sqlEdit';
import { describe, expect, it } from 'vitest';

/** The refusal texts of a SQL result's edit. */

describe('RESULT_EDIT_REFUSAL_TEXT', () => {
  it('says that a login with column grants only lacks a privilege, not a column in the query', () => {
    // The capture refuses when `has_table_privilege(oid, 'SELECT')` is false: the login reads
    // some columns only. The text names the login and the privilege, so it does not read as
    // "select every column".
    const text = RESULT_EDIT_REFUSAL_TEXT['no-select-privilege'];
    expect(text).toBe(
      'The login has SELECT on columns, not on the table. Editing needs the SELECT privilege on the whole table.'
    );
    expect(text).toMatch(/login/);
    expect(text).toMatch(/privilege/);
  });
});
