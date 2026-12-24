import { describe, expect, it } from 'bun:test';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { createClickhouseMutationExecutor } from '@sidecar/providers/clickhouse/writes/clickhouseMutationExecutor';
import { createPostgresqlMutationExecutor } from '@sidecar/providers/postgresql/writes/postgresqlMutationExecutor';
import type { ExecutorOutcome } from '@sidecar/providers/run/queryRunTypes';
import { TelemetryEvents } from '@sidecar/telemetry';
import { spyTelemetry } from '@tests/helpers/telemetrySpy';

/**
 * The telemetry of a SQL grid apply: one `mutation:applied` a batch from each engine's executor,
 * with the engine, the outcome and buckets only. The error's text can quote a value of the draft,
 * so it never goes; the code gives the category.
 */

const outcome = (status: ExecutorOutcome['status'], fields: Partial<SqlResult>) =>
  ({ status, result: fields as SqlResult }) as ExecutorOutcome<SqlResult>;

const executors = [
  ['postgresql', createPostgresqlMutationExecutor({} as never)],
  ['clickhouse', createClickhouseMutationExecutor({} as never)]
] as const;

describe('mutation:applied', () => {
  for (const [provider, executor] of executors) {
    it(`${provider}: a committed batch names its engine and its bucketed row count`, () => {
      const telemetry = spyTelemetry();
      try {
        executor.track({} as never, outcome('success', { affectedRows: '120' }), 40);
        expect(telemetry.tracked).toEqual([
          [
            TelemetryEvents.MUTATION_APPLIED,
            { provider, success: true, duration_bucket: '<100ms', doc_count_bucket: '100-1k' }
          ]
        ]);
      } finally {
        telemetry.restore();
      }
    });

    it(`${provider}: a failed or stopped batch sends the category of its code, never its text`, () => {
      const telemetry = spyTelemetry();
      try {
        const error = { code: 'ROW_CONFLICT', message: 'value "secret-x"', retryable: false };
        executor.track({} as never, outcome('error', { error }), 2000);
        executor.track({} as never, outcome('cancelled', {}), 10);
        expect(telemetry.tracked).toEqual([
          [
            TelemetryEvents.MUTATION_APPLIED,
            { provider, success: false, duration_bucket: '1s-5s', error_category: 'other' }
          ],
          [
            TelemetryEvents.MUTATION_APPLIED,
            { provider, success: false, duration_bucket: '<100ms', error_category: 'cancelled' }
          ]
        ]);
        expect(JSON.stringify(telemetry.tracked)).not.toContain('secret-x');
      } finally {
        telemetry.restore();
      }
    });
  }
});
