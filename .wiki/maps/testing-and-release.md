# Map: testing, gates and release

The test suites and what each one owns, the gates every change passes, the conventions they
enforce, and how a release is built and published. A red `layout:check` is on
[the UI map](ui.md). Each line is one page and the question it
answers. Back to [the router](../index.md).

## The suites

- [testing](../guides/testing.md): which suites exist, which claim does each own, and which page do I open?
- [testing-running](../guides/testing-running.md): how do I run the suites, and why is a run red or slow?
- [testing-writing](../guides/testing-writing.md): where does a new test go, and when may it read source?
- [testing-fixtures](../guides/testing-fixtures.md): which test servers exist, and how far can a login test go?
- [picked-files-in-tests](../guides/picked-files-in-tests.md): how does a test call a route that takes a picked file?
- [testing-coverage](../guides/testing-coverage.md): how do I find a real coverage gap, and what are the floors?
- [testing-ci](../guides/testing-ci.md): which jobs does CI run, and what does each gate check?
- [testing-packaged](../guides/testing-packaged.md): how do I test the compiled sidecar and a production build?
- [manual-testing](../guides/manual-testing.md): which flows can no automated suite reach, and how do I check them?
- [client-tests-stay-on-vitest](../decisions/client-tests-stay-on-vitest.md): why does the client suite run on Vitest and not on bun test?
- [tests-that-cannot-fail](../pitfalls/tests-that-cannot-fail.md): how do I find a green test that asserts nothing?
- [bridge-seam-testing](../pitfalls/bridge-seam-testing.md): what catches a bridge that stops pushing a value?
- [headless-tree-blind-spots](../pitfalls/headless-tree-blind-spots.md): what can a headless controller tree not see?
- [integration-reads-race-the-projection](../pitfalls/integration-reads-race-the-projection.md): why is the line after a refetch a race?
- [module-level-service-state-in-client-tests](../pitfalls/module-level-service-state-in-client-tests.md): which tests must reset services?
- [bun-module-mock-leakage](../pitfalls/bun-module-mock-leakage.md): why prefer `spyOn` to `mock.module` in `bun test`?
- [bun-rejects-matcher](../pitfalls/bun-rejects-matcher.md): why does `expect(p).rejects` hang under `bun test`?
- [vitest-reporter-hides-console](../pitfalls/vitest-reporter-hides-console.md): where did my `console.log` go in Vitest?
- [mongo-principals-outlive-dropdatabase](../pitfalls/mongo-principals-outlive-dropdatabase.md): why must a suite sweep its users and roles?
- [seeding-a-generator-is-not-seeding-the-data](../pitfalls/seeding-a-generator-is-not-seeding-the-data.md): why did a seeded run differ?
- [flaky-not-broken](../pitfalls/flaky-not-broken.md): what do I do with a red that does not come back?
- [ci-differs-from-the-local-check-run](../pitfalls/ci-differs-from-the-local-check-run.md): why does CI fail where my machine passes?
- [unreachable-else-arms-in-catch](../decisions/unreachable-else-arms-in-catch.md): why keep the dead else-arm in a controller's catch?

## Pictures and recordings of the real app

- [story-catalog](../guides/story-catalog.md): how do whole-app Storybook scenes work, and how does `bun run shot` take one?
- [visual-baselines](../guides/visual-baselines.md): how does the pixel gate work, and why is `visual:check` red?
- [scene-stills](../guides/scene-stills.md): how do I photograph the real app after I drive it?
- [demo-videos](../guides/demo-videos.md): how do I record the real app in use with `bun run video`?
- [demo-videos-stage](../guides/demo-videos-stage.md): what does a take run, and what must be installed?
- [demo-videos-scenes](../guides/demo-videos-scenes.md): how do I write a video scene?
- [demo-videos-selectors](../guides/demo-videos-selectors.md): why does a scene step miss or type wrong?
- [demo-videos-picture](../guides/demo-videos-picture.md): why does a recorded take look wrong?
- [demo-videos-catalog](../guides/demo-videos-catalog.md): which scene ids exist, and what does each show?
- [demo-videos-films](../guides/demo-videos-films.md): how do segments join into a film?
- [playwright-drives-the-video-harness](../decisions/playwright-drives-the-video-harness.md): why two browser drivers?
- [a-stale-capture-profile-blames-storybook](../pitfalls/a-stale-capture-profile-blames-storybook.md): why does every story fail at once?
- [a-screenshot-shows-what-not-why](../pitfalls/a-screenshot-shows-what-not-why.md): can a screenshot tell me why a view looks wrong?
- [demo-queries](../guides/demo-queries.md): how do I start the demo servers, and which demo page do I open?
- [demo-queries-mongodb](../guides/demo-queries-mongodb.md): which shop queries and scripts can I paste?
- [demo-queries-mongodb-datasets](../guides/demo-queries-mongodb-datasets.md): which queries give chart data?
- [demo-queries-postgresql](../guides/demo-queries-postgresql.md): how do I try PostgreSQL reads and roles?
- [demo-queries-postgresql-writes](../guides/demo-queries-postgresql-writes.md): how do I try writes and edits?
- [demo-queries-clickhouse](../guides/demo-queries-clickhouse.md): how do I try ClickHouse reads and writes?
- [demo-queries-redis](../guides/demo-queries-redis.md): how do I try the Redis key browser and console?

## Gates and conventions

- [gates-cover-the-whole-repo](../decisions/gates-cover-the-whole-repo.md): why does each gate run over the whole repository?
- [no-source-file-over-800-lines](../decisions/no-source-file-over-800-lines.md): why can a file not exceed 800 lines, and how do I split one?
- [naming](../guides/naming.md): how are files and folders named: casing, acronyms, suffixes?
- [code-smells](../guides/code-smells.md): which patterns make code look careless, and what do I do instead?
- [dependency-overrides](../decisions/dependency-overrides.md): why each override, and how do I triage an advisory?
- [a-verdict-from-the-middle-of-a-sweep](../pitfalls/a-verdict-from-the-middle-of-a-sweep.md): when is a dependency measurement a verdict?
- [shell-quoting-eats-escapes](../pitfalls/shell-quoting-eats-escapes.md): why not write a file through the shell?
- [npm-and-npx-cannot-run-from-this-root](../pitfalls/npm-and-npx-cannot-run-from-this-root.md): why does every `npx` here exit 1?

## Build and release

- [releasing](../guides/releasing.md): how do I cut a release, and what must the version, log and updater keep true?
- [release-log-style](../guides/release-log-style.md): how are release notes written, and what does `lint:release-log` check?
- [features-compact](../guides/features-compact.md): what is the short summary of the features?
- [features-split-by-engine](../decisions/features-split-by-engine.md): why do the engines have their own feature files?
- [env-vars-baked-at-compile-time](../pitfalls/env-vars-baked-at-compile-time.md): why does a key missing from the build script fail silently?
- [tauri-dev-does-not-restart-the-sidecar](../pitfalls/tauri-dev-does-not-restart-the-sidecar.md): why does `tauri dev` run old sidecar code?
- [vite-monaco-optimize-chunk](../pitfalls/vite-monaco-optimize-chunk.md): why does the dev renderer crash on Monaco's large files?
- [monaco-editor-worker-not-bundled](../pitfalls/monaco-editor-worker-not-bundled.md): why did the packaged app draw every diff blank?
