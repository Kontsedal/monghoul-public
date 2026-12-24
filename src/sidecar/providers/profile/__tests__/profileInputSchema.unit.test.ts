import { describe, expect, it } from 'bun:test';
import { profileInputSchema } from '@sidecar/providers/profile/profileInputSchema';

/**
 * The profile input of any engine is chosen by `providerId`. A plain union of the three schemas
 * refused a PostgreSQL input with one `invalid_union` issue that held the issues of all three, so a
 * caller read MongoDB's `native` and ClickHouse's fields beside its own.
 */
describe('profileInputSchema', () => {
  it("refuses an engine's input with the issues of that engine's schema only", () => {
    for (const providerId of ['postgresql', 'clickhouse'] as const) {
      const result = profileInputSchema.safeParse({ providerId, name: 'Shop' });
      expect(result.success).toBe(false);
      const issues = result.error?.issues ?? [];
      expect(issues.map((issue) => issue.code)).not.toContain('invalid_union');
      const paths = issues.map((issue) => issue.path.join('.'));
      expect(paths).toContain('config');
      expect(paths).toContain('savePassword');
      expect(paths).not.toContain('native');
    }
    const mongo = profileInputSchema.safeParse({ providerId: 'mongodb', name: 'Shop' });
    const paths = (mongo.error?.issues ?? []).map((issue) => issue.path.join('.'));
    expect(paths).toContain('native');
    expect(paths).not.toContain('config');
  });

  it('refuses an unknown engine at its providerId', () => {
    const result = profileInputSchema.safeParse({ providerId: 'mysql', name: 'Shop' });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['providerId']);
  });
});
