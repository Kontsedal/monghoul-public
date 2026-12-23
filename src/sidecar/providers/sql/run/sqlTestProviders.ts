/**
 * The IDs of test SQL providers: `test-` and a lowercase name, and only
 * one a test registered (`registerTestSqlProvider`). No production
 * process registers one. The codecs give such a provider the neutral request and result schemas.
 */
import { isTestSqlProviderId, type SqlProviderId } from '@shared/providers/sql/sqlRequest';
import z from 'zod';

export const testProviderIdSchema = z.custom<SqlProviderId>(
  (value) => typeof value === 'string' && isTestSqlProviderId(value),
  'is no registered test provider'
);
