import { describe, expect, it } from 'bun:test';
import {
  DESTRUCTIVE_REVIEW_TEXT,
  WRITE_NOT_AVAILABLE_TEXT
} from '@shared/providers/sql/sqlAnalysis';

/** The two texts the editor shows for a statement, word for word. */
describe('the texts of the SQL analysis', () => {
  it('says that only a read statement runs', () => {
    expect(WRITE_NOT_AVAILABLE_TEXT).toBe('Only a read statement runs here.');
  });

  it('says that Run asks for a confirm before a destructive statement', () => {
    expect(DESTRUCTIVE_REVIEW_TEXT).toBe(
      'This statement can drop data or change every row. Run asks you to confirm it.'
    );
  });
});
