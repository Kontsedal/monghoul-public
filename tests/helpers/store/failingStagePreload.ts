/**
 * A preload for a child sidecar that adds two stages to the end of the stage list, for
 * `tests/integration/storage/startupMigration.integration.test.ts`.
 *
 * The real sidecar then finds pending stages on a v2 store, writes its backup and runs them, with
 * no test hook in the app code. `bun --preload` loads this file before the app, and the plugin
 * appends the stages to `migrationStages.ts` as Bun loads it. The first stage creates a table and
 * commits; the second creates one and throws. So the store keeps the first stage, which a binary
 * without it does not know, and only the backup returns it to the release that started the run.
 */
import { plugin } from 'bun';

const FAILING_STAGE = `
STAGES.push({
  id: 'm98-test-commits',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    sqlite.exec('CREATE TABLE test_committed_stage (id INTEGER)');
    return undefined;
  }
});
STAGES.push({
  id: 'm99-test-failing',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    sqlite.exec('CREATE TABLE test_failing_stage (id INTEGER)');
    throw new Error('the test stage fails on purpose');
  }
});
`;

plugin({
  name: 'monghoul-failing-stage',
  setup(build) {
    build.onLoad(
      { filter: /[\\/]platform[\\/]storage[\\/]migrationStages\.ts$/ },
      async (args) => ({
        contents: `${await Bun.file(args.path).text()}\n${FAILING_STAGE}`,
        loader: 'ts'
      })
    );
  }
});
