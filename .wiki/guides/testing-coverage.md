---
title: Test coverage: reading a report, and the floors
type: guide
covers:
  - vitest.config.ts @6da8b8673df1
  - vitest.integration.config.ts @602500d97535
  - scripts/checks/server-coverage.ts @68ad62efcb91
  - scripts/lib/serverCoverage.ts @15ea5b301919
  - scripts/lib/coverageBadge.ts @a52b430407b3
  - .github/workflows/coverage.yml @383811019289
edges:
  - {type: part-of, target: testing.md}
last_verified: 2026-12-24
confidence: high
---

# Test coverage: reading a report, and the floors

How to find a real gap, and which floors fail a run. The map of the testing pages is
[testing](testing.md).

## Coverage is per suite: no single report is the gap

`bun run test:coverage` measures the unit tests and nothing else. It still prints a row for each file
that the suite imported, also when another suite owns the file. For example,
`src/sidecar/workspace/uiState/uiStateRepository.ts` reads as mostly uncovered there, and
`test:integration` covers all of it. Look for the file's tests in the other suites before you write one.

`src/shared/` misleads the most, because the renderer and the sidecar both use it. Look for the `.client`
tests in its `__tests__` folders before you believe a low number.

To find the real gaps, run all three with coverage and take the best number per file:

```sh
bun run test:coverage                                   # unit    → save the table
bun run test:integration:coverage                       # needs Docker
bun run test:client:coverage
```

The real coverage of a file can be higher than its best number. The two `bun test` suites often cover
different lines of one file, so a file can be partial in both tables and complete together. Compare the
two "Uncovered Line #s" columns before you write a test.

**Bun's "All files" row is an unweighted mean of the per-file percentages.** A 10-line helper
counts as much as a 600-line router, so the row can read more than 10 points above the
line-weighted number. For a per-area or weighted number, run
with `--coverage-reporter=lcov` and sum `LF` and `LH`. Bun writes no branch data, so a server
branch percentage does not exist. The report also lists the test helpers and any script a test
imports.

## The coverage floors

A floor is the lowest coverage a run may have. A run under a floor fails.

| Suite | Command | Floors in | Runs in CI |
|---|---|---|---|
| Client | `bun run test:client:coverage` | `vitest.config.ts` | on each pull request |
| Client integration | `bun run test:client:integration:coverage` | `vitest.integration.config.ts` | no, run it by hand |
| Unit and integration of the sidecar | `bun run coverage:server` | `AREA_FLOORS` in `scripts/lib/serverCoverage.ts` | each night |

### A run is under a floor

1. Read which folder and which measure the run names.
2. Find the lines that no test runs. For the sidecar, run
   `bun run coverage:server --base origin/main`. It lists the uncovered lines among the changed ones in
   the storage, connection, approval, write-guard, database-proxy and file-route code. It also lists each
   changed file that no test loaded.
3. Write the test. When you removed covered code, test the code that replaced it.
4. Do not lower the floor.

### Raise a floor

Two runs differ a little, because a timer or a server push can run a callback in one run only. So leave
room:

1. Run the suite with coverage twice, and take the lower number of each measure.
2. Cut it to a whole percent.
3. When the number is less than 0.3 above that whole percent, go one lower.
4. Write the result as the floor, when it is higher than the present one.

For example, two client runs give 87.6% and 87.2% of the lines. The lower one is 87.2. It is 0.2 above
87, so the floor is 86. With 87.6% and 87.5%, the floor is 87.

### What each suite counts

- A file in a suite's scope that no test loads counts as 0%.
- **The client suite** counts the renderer without its stories and test files.
- **The client integration suite** counts the logic files of the tree that `createAppRoot()` builds: the
  shell's controllers, `data/`, `workspace/` and `platform/`.
- **`coverage:server`** counts `src/sidecar/` and `src/shared/` for each area: a domain folder, the
  providers, and each engine. An area has three columns: the unit suite, the integration suite, and both
  merged. In the merged column a line counts as run when one of the suites ran it.
- Bun leaves a file that no test loads out of its report. The check estimates its lines from the source,
  and lists the file.
- **No report holds code that runs in a worker or a child process**: the SQLite host, the script worker
  and the data-transfer workers. Test their logic in the sidecar's process, as
  `sqliteHostEdits.unit.test.ts` does.

`coverage:server` keeps its reports in `coverage/server/<suite>/lcov.info`. `--unit` and `--integration`
take such files from an earlier run. The night's run is `.github/workflows/coverage.yml`. It is not a pull
request job, because it needs every database fixture in one run and cannot use `--parallel`. A fixture
that is down fails it.

### The badge

The README's badge is one number: the lines a test ran, over every line of `src/renderer/`,
`src/sidecar/` and `src/shared/`. The client suite counts for the first folder, and the unit and
integration suites merged count for the other two. `bun run coverage:badge` prints the number of each
folder too. The night's run writes it to `coverage.json` on the `badges` branch, and only when every
suite passed and every floor held. After a red night the badge keeps its last number.

### Two traps of a coverage run

- **A part that a view loads with `import()` must land before the test ends.** Otherwise the tests pass and
  the number changes from run to run. Load it in `beforeAll` and wait for what it draws, as
  `databaseMap.view.client.test.tsx` does.
- **Coverage slows the client tests.** `vitest.config.ts` then gives a test 30 seconds. A test that times
  the code skips itself through `COVERAGE_RUN` (`tests/helpers/client/coverageRun.ts`).
