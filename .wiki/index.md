# The wiki router

Start here with a question. Find the line below that matches it, open that one map, and pick the
page whose line asks your question. Each map lists every page of one area, one line a page.

New to the wiki? [README.md](README.md) says what it is and how to change a page. An agent follows
[AGENTS.md](AGENTS.md).

## I want to…

- **find out about an error message or something odd**, in the app or in development:
  [symptoms](guides/symptoms.md)
- **run the app from a clone, find its logs or its data, or open the web inspector**:
  [run and debug](guides/run-and-debug.md)
- **answer a security question**, such as which outside servers the app calls:
  [outside servers](guides/outside-servers.md)
- **add or change one thing**: a procedure, preference, shortcut, file format, modal, tab, column, theme
  token, Redis type, engine or dependency, or **run one engine's tests**: [how to](guides/how-to.md)
- **understand how the app is put together**, how it starts, or how the renderer talks to the
  sidecar: [the app's shape](maps/architecture.md)
- **change the store's schema**: a column, a table, a migration stage or a field of a tab. Or learn how
  passwords are kept: [storage and migrations](maps/storage.md)
- **work on a MongoDB connection, query, result or the query editor**, or on how a run of any engine
  stops and ends: [MongoDB](maps/mongodb.md)
- **work on PostgreSQL, ClickHouse or SQLite**: a SQL draft, a plan, a write, a grid edit:
  [the SQL engines](maps/sql-engines.md)
- **add or change an engine**, or work on the SSH tunnel and its host key, Redis, import and export. It also covers the Database Map,
  the Cluster Monitor or the operation logs: [providers, Redis and the shared features](maps/providers.md)
- **write or change renderer code**: controllers, olas, Run, the palette, the sidebar, results:
  [the renderer](maps/renderer.md)
- **design or judge a view**: modals, tabs, themes, layout at every width, CSS traps:
  [UI rules and smells](maps/ui.md)
- **work on MCP**, the AI access settings, or what an assistant may do: [MCP and AI access](maps/mcp.md)
- **add a test, pass a gate, take a screenshot, or cut a release**:
  [testing, gates and release](maps/testing-and-release.md)

## Other ways in

- **From a source file.** `bun run wiki:for -- <path>` prints the pages whose covers hold the file
  or a folder above it. Run it before you edit the file.
- **From a page.** `bun run wiki:inbound -- <page>` prints the maps and pages that link to it.
- **From a word.** [The glossary](glossary.md) defines the app's own terms.

## When the wiki fails you

If no map leads to an answer, or the page you reach is wrong or too long, add one line to
[misses.md](misses.md). A miss is how the maps get better. [maps/README.md](maps/README.md) holds
the fixed question set that checks the router and the maps after a change.
