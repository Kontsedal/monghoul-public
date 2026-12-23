# The question set

These are questions that a contributor or an agent asks, each with the page that answers it. They
test the router and the maps. Can a reader who starts at [index.md](../index.md) and follows links
reach the right page? How much does the reader read on the way?

## How to use it

Run the set before and after each change to the router or the maps, and when a line of
[misses.md](../misses.md) suggests a fix.

1. For each question, start at `index.md`. Pick the router item you would pick if you did not know
   the answer, then the map line, then the page. Do not search.
2. Write down each file you opened. The bytes read are the sum of their sizes.
3. Mark the question **reached** when the first map you opened listed the right page. Mark it
   **detour** when you reached it through another page or a second map, and **miss** when you did
   not reach it.
4. Add each detour and miss to [misses.md](../misses.md), then fix the router or the map, and run
   the set again.

## The questions

| # | Question | The page that answers it |
|---|---|---|
| 1 | Where does a query result get stored before the renderer sees it? | [a-result-reaches-the-renderer-only-through-storage](../pitfalls/a-result-reaches-the-renderer-only-through-storage.md) |
| 2 | How do I write a migration stage? | [db-stage-writing](../guides/db-stage-writing.md) |
| 3 | Why can a source file not exceed 800 lines? | [no-source-file-over-800-lines](../decisions/no-source-file-over-800-lines.md) |
| 4 | How does the renderer find the sidecar's port and token? | [renderer-sidecar-handshake](../flows/renderer-sidecar-handshake.md) |
| 5 | Why is `console.log` banned in the sidecar? | [console-log-in-sidecar](../pitfalls/console-log-in-sidecar.md) |
| 6 | How do I add a field to a tab so that it is saved? | [db-tab-fields](../guides/db-tab-fields.md) |
| 7 | Which test suite does a new test go in? | [testing-writing](../guides/testing-writing.md) |
| 8 | How do I add a new database engine? | [how-to-engine](../guides/how-to-engine.md) |
| 9 | What happens when an AI client calls a tool that the user set to Ask? | [mcp-approval](../flows/mcp-approval.md) |
| 10 | How does the app find and confirm a destructive MongoDB operation? | [write-protection](../modules/write-protection.md) |
| 11 | Why does olas `refetch()` reject where react-query resolved? | [olas-refetch-rejects](../pitfalls/olas-refetch-rejects.md) |
| 12 | What shape must a new modal have? | [modal-conventions](../guides/modal-conventions.md) |
| 13 | How does Manual commit keep a PostgreSQL transaction open? | [postgresql-sessions](../modules/postgresql-sessions.md) |
| 14 | How does the Redis key browser scan keys? | [redis-key-browser](../modules/redis-key-browser.md) |
| 15 | Why does my Tailwind utility have no effect? | [unlayered-css-beats-every-tailwind-utility](../pitfalls/unlayered-css-beats-every-tailwind-utility.md) |
| 16 | How do I cut a release? | [releasing](../guides/releasing.md) |
| 17 | Why does `tauri dev` run old sidecar code? | [tauri-dev-does-not-restart-the-sidecar](../pitfalls/tauri-dev-does-not-restart-the-sidecar.md) |
| 18 | Which z-index does a popover take? | [a-named-stacking-scale](../decisions/a-named-stacking-scale.md) |
| 19 | How does the Database Map find references in a MongoDB database? | [database-map-scan](../modules/database-map-scan.md) |
| 20 | How do AWS credentials reach the MongoDB driver? | [aws-credentials-go-through-a-provider](../decisions/aws-credentials-go-through-a-provider.md) |
| 21 | What does "operation" mean in this code? | [glossary](../glossary.md) |
| 22 | How is a SQL table exported to CSV? | [dataTransfer-sql-export](../modules/dataTransfer-sql-export.md) |
| 23 | How do I add a preference to the settings drawer? | [how-to-renderer](../guides/how-to-renderer.md) |
| 24 | How do I add a tRPC procedure, and how does another window learn of its write? | [how-to-sidecar](../guides/how-to-sidecar.md) |
| 25 | How do I run the tests of one engine? | [how-to](../guides/how-to.md) |
| 26 | Where is a saved password, and what happens on Linux with no keyring? | [password-storage](../modules/password-storage.md) |
| 27 | How do I add a column to the store? | [how-to-sidecar](../guides/how-to-sidecar.md) |
| 28 | A run ended as "Unknown outcome". What does it mean? | [query-run-coordinator](../modules/query-run-coordinator.md) |
| 29 | SQLite says "database is locked". What happens, and what does the user do? | [sqlite-host](../modules/sqlite-host.md) |
| 30 | `bun run layout:check` is red. What does it check? | [no-width-may-break-the-content](../decisions/no-width-may-break-the-content.md) |
| 31 | Where is the log of the installed app, and why does `LOG_LEVEL=debug` add nothing? | [run-and-debug](../guides/run-and-debug.md) |
| 32 | Which outside servers does the app call? | [outside-servers](../guides/outside-servers.md) |
