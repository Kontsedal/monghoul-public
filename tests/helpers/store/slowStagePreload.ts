/**
 * A preload for a child sidecar that adds one slow stage to the end of the stage list, for
 * `tests/integration/storage/startupMigration.integration.test.ts`.
 *
 * The stage blocks the process for three seconds, as a long rebuild does, and then records the
 * time it ended in `kv`. The test compares that time with the time the `STORE_MIGRATING` line of
 * the stage reached it, which proves the line leaves the process before the stage blocks it. The
 * plugin works as in `failingStagePreload.ts`.
 */
import { plugin } from 'bun';

const SLOW_STAGE = `
STAGES.push({
  id: 'm97-test-slow',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    Bun.sleepSync(3000);
    sqlite
      .query("INSERT INTO kv (key, value) VALUES ('test.slowStageEndedAt', ?)")
      .run(String(Date.now()));
    return undefined;
  }
});
`;

plugin({
  name: 'monghoul-slow-stage',
  setup(build) {
    build.onLoad(
      { filter: /[\\/]platform[\\/]storage[\\/]migrationStages\.ts$/ },
      async (args) => ({
        contents: `${await Bun.file(args.path).text()}\n${SLOW_STAGE}`,
        loader: 'ts'
      })
    );
  }
});
