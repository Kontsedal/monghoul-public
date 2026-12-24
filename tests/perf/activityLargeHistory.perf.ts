/**
 * A measurement, not a gate: the activity reads over a large history. It seeds 100,000 rows, 30,000
 * of them children, and a reconnect storm of 2,000 children under one run, then times the first
 * page of the roots, the counts, a child list and the facets, and prints SQLite's plan for the
 * children summary. Run with `bun tests/perf/activityLargeHistory.perf.ts`.
 */
import { performance } from 'node:perf_hooks';
import { OperationLogsModel } from '@sidecar/operations/operationLogsModel';
import { OperationLogsRepository } from '@sidecar/operations/operationLogsRepository';
import { UIStateModel } from '@sidecar/workspace/uiState/uiStateModel';
import { UIStateRepository } from '@sidecar/workspace/uiState/uiStateRepository';
import { cleanupTestDatabase, createTestDatabase } from '../helpers/database';

const ROWS = 100_000;
const CHILDREN = 30_000;
const STORM = 2_000;

const { db, sqlite, path } = createTestDatabase('activity-large-history');
const model = new OperationLogsModel(
  new OperationLogsRepository(db),
  new UIStateModel(new UIStateRepository(db))
);

const insert = sqlite.prepare(
  `INSERT INTO operation_logs (id, status, origin, created_at, provider_id, operation_id,
    parent_operation_id, activity_version, category, action, source, target_snapshot,
    started_at, finished_at, duration_ms, activity_metadata)
   VALUES (?, ?, ?, ?, 'postgresql', ?, ?, 1, ?, ?, ?, ?, ?, ?, 3, ?)`
);
const target = JSON.stringify({ kind: 'saved', version: 1, profileId: null, label: 'Shop' });
const metadata = JSON.stringify({
  version: 1,
  capture: { request: 'unavailable', response: 'unavailable' }
});
const start = 1_700_000_000;
sqlite.transaction(() => {
  const roots = ROWS - CHILDREN;
  for (let n = 0; n < roots; n++) {
    const at = start + n;
    insert.run(
      `r${n}`,
      n % 10 === 0 ? 'error' : 'success',
      'user',
      at,
      `q${n}`,
      null,
      'query',
      'execute',
      'editor',
      target,
      at,
      at,
      metadata
    );
  }
  for (let n = 0; n < CHILDREN; n++) {
    // The storm: the newest run holds 2,000 reconnects; the rest spread over the roots.
    const parent = n < STORM ? `q${roots - 1}` : `q${(n * 7) % roots}`;
    const at = start + roots + n;
    insert.run(
      `c${n}`,
      n % 3 === 0 ? 'error' : 'success',
      'system',
      at,
      `a${n}`,
      parent,
      'connection',
      n < STORM ? 'reconnect' : 'open',
      'background',
      target,
      at,
      at,
      metadata
    );
  }
})();

function time<T>(label: string, read: () => T): T {
  const begun = performance.now();
  const value = read();
  console.log(`${label}: ${(performance.now() - begun).toFixed(1)} ms`);
  return value;
}

time('first page of roots (50)', () =>
  model.listActivities({ filter: {}, window: undefined, pageSize: 50 })
);
time('first page of roots (200)', () =>
  model.listActivities({ filter: {}, window: undefined, pageSize: 200 })
);
time('counts', () => model.activityCounts({ filter: {}, window: undefined }));
time('counts of failed connections', () =>
  model.activityCounts({
    filter: { mode: 'all', categories: ['connection'], states: ['error'] },
    window: undefined
  })
);
time('children of the storm run (200)', () =>
  model.listActivities({
    filter: { parentOperationId: `q${ROWS - CHILDREN - 1}` },
    window: undefined,
    pageSize: 200
  })
);
time('facets', () => model.activityFacets({ filter: {}, window: undefined }));
console.log(
  'plan of the children summary:',
  JSON.stringify(
    sqlite
      .query(
        `EXPLAIN QUERY PLAN SELECT l.parent_operation_id, count(*) FROM operation_logs l
          WHERE l.parent_operation_id IN ('q1', 'q2') GROUP BY l.parent_operation_id`
      )
      .all()
  )
);
sqlite.close();
cleanupTestDatabase(path);
