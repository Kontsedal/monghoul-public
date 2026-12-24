import {
  FORMAT_FAILED_TITLE,
  FORMAT_TOO_DEEP_TEXT,
  FORMAT_TOO_LONG_TEXT,
  formatFailureDetail
} from '@renderer/features/sqlQuery/providerQuery.format';
import { describe, expect, it } from 'vitest';

/** The words of a SQL draft's Format failure. */

describe('formatFailureDetail', () => {
  it("says the size limit's way out, else the formatter's own line", () => {
    expect(FORMAT_FAILED_TITLE).toBe('Could not format the SQL');
    expect(formatFailureDetail('too-long', 'The text is too long to format.')).toBe(
      FORMAT_TOO_LONG_TEXT
    );
    expect(formatFailureDetail('too-deep', 'The text is nested too deep to format.')).toBe(
      FORMAT_TOO_DEEP_TEXT
    );
    expect(formatFailureDetail('parse', 'Parse error at line 3 column 5')).toBe(
      'Parse error at line 3 column 5'
    );
    expect(
      formatFailureDetail('changed', 'The formatter would change the code, so nothing was changed.')
    ).toBe('The formatter would change the code, so nothing was changed.');
  });
});
