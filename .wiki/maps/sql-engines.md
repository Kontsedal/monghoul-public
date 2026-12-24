# Map: the SQL engines

PostgreSQL, ClickHouse and SQLite. The three share one SQL draft tab, one editor and one result
view, and PostgreSQL's pages carry the shared parts because it came first. Each line is one page
and the question it answers. Back to [the router](../index.md).

## PostgreSQL: connections and the driver

- [postgresql-connections](../modules/postgresql-connections.md): how does a PostgreSQL profile go from the form to a socket?
- [postgresql-driver](../modules/postgresql-driver.md): how are `pg` and `pg-cursor` wrapped, and how is a run cancelled?
- [pg-connect-hangs-under-bun](../pitfalls/pg-connect-hangs-under-bun.md): why must `connectClient` wrap `pg`'s `connect()`?
- [postgresql-leases](../modules/postgresql-leases.md): which client does user SQL run on, and who waits for a permit?
- [postgresql-sessions](../modules/postgresql-sessions.md): how does Manual commit hold one transaction open per tab?
- [providers-catalog-postgresql](../modules/providers-catalog-postgresql.md): what does the PostgreSQL catalog read for the tree?

## A SQL run, its editor and its result

- [postgresql-runs](../modules/postgresql-runs.md): which page covers which part of a SQL draft's run, editor and result?
- [postgresql-parser](../modules/postgresql-parser.md): how is a statement parsed and classed before it runs?
- [postgresql-runs-route](../modules/postgresql-runs-route.md): how does one PostgreSQL Run travel from the route to the tab?
- [postgresql-reads](../modules/postgresql-reads.md): how does a read statement run, stop and fail?
- [postgresql-result](../modules/postgresql-result.md): what is in a SQL result envelope, and how is it kept inside its limits?
- [postgresql-scripts](../modules/postgresql-scripts.md): how does Run all statements run a script on one connection?
- [postgresql-runs-completion](../modules/postgresql-runs-completion.md): where do the names in SQL completion come from?
- [postgresql-runs-hover](../modules/postgresql-runs-hover.md): how do functions, values, the hover and signature help work in a draft?
- [postgresql-runs-editor](../modules/postgresql-runs-editor.md): how do the date helper, Format and query parameters work?
- [postgresql-runs-results](../modules/postgresql-runs-results.md): what does a SQL draft show after a run: the shell, the grid?
- [postgresql-runs-result-views](../modules/postgresql-runs-result-views.md): how do JSON cells, the plan view and the chart work?
- [postgresql-runs-result-actions](../modules/postgresql-runs-result-actions.md): what can the user do with a SQL result: menus, filter, export?

## Plans

- [sql-plan-model](../modules/sql-plan-model.md): what is the plan model every engine shares, MongoDB's explain too?
- [plan-view-look](../modules/plan-view-look.md): which colour does each part of the plan view take, and why?
- [plan-time-view](../modules/plan-time-view.md): how does the Time view draw a plan as an icicle?
- [postgresql-plan-numbers-that-do-not-compare](../pitfalls/postgresql-plan-numbers-that-do-not-compare.md): which plan numbers are not alike?
- [postgresql-plan-text-and-the-table-it-names](../pitfalls/postgresql-plan-text-and-the-table-it-names.md): why can a plan not name the table?
- [clickhouse-explain-analyze-and-index-counts](../pitfalls/clickhouse-explain-analyze-and-index-counts.md): what do 26.3 and 26.8 answer?
- [sqlite-plan-lines-name-the-alias-only](../pitfalls/sqlite-plan-lines-name-the-alias-only.md): why is a SQLite plan line no table name?

## Writes and grid edits

- [postgresql-writes](../modules/postgresql-writes.md): what is a SQL write, and which rules do all writes share?
- [postgresql-writes-review](../modules/postgresql-writes-review.md): when does a write need a review, and how do the token and confirm work?
- [postgresql-writes-executor](../modules/postgresql-writes-executor.md): how does a write run: the receipt, the transaction, the outcome?
- [postgresql-writes-results](../modules/postgresql-writes-results.md): what do a person and an assistant see of a SQL write?
- [postgresql-edits](../modules/postgresql-edits.md): how does a SQL grid stage edits and apply them in one batch?
- [postgresql-edits-server](../modules/postgresql-edits-server.md): how does the sidecar capture row versions, prepare and apply?
- [postgresql-edits-draft](../modules/postgresql-edits-draft.md): what do the draft, the review dialog and the apply look like?
- [postgresql-edits-editor](../modules/postgresql-edits-editor.md): which editor does each cell value get, and what do the keys do?
- [sql-table-dialogs](../modules/sql-table-dialogs.md): how do Create Table, Add Column, Create Index and Maintenance build a statement?

## The SQL tree in the sidebar

- [sidebar-sql-tree](../modules/sidebar-sql-tree.md): how does the sidebar list a PostgreSQL or ClickHouse connection?
- [sidebar-sql-menus](../modules/sidebar-sql-menus.md): what do the menus, Browse, Reveal, pins and hover cards of a SQL row do?

## ClickHouse

- [clickhouse](../modules/clickhouse.md): which page covers which part of ClickHouse, and which rules do they share?
- [clickhouse-transport](../modules/clickhouse-transport.md): how does the sidecar send a statement over HTTP, and test a connection?
- [clickhouse-statements](../modules/clickhouse-statements.md): how is ClickHouse text split, classed and given SETTINGS and parameters?
- [clickhouse-reads](../modules/clickhouse-reads.md): how does a ClickHouse read run, retry and stop?
- [clickhouse-writes](../modules/clickhouse-writes.md): how does a ClickHouse write run, and how does a mutation wait?
- [clickhouse-edits](../modules/clickhouse-edits.md): which ClickHouse results can the grid edit, and how is the batch applied?
- [clickhouse-catalog](../modules/clickhouse-catalog.md): what does the tree list and describe for a ClickHouse profile?

## SQLite

- [sqlite](../modules/sqlite.md): which page covers which part of SQLite, and which rules do they share?
- [sqlite-host](../modules/sqlite-host.md): how does the host open a SQLite file, and why "database is locked"?
- [sqlite-queries](../modules/sqlite-queries.md): how does a SQLite statement get from the editor to a result?
- [sqlite-writes](../modules/sqlite-writes.md): how do a write statement, the tree's write actions and grid edits run?
- [sqlite-catalog](../modules/sqlite-catalog.md): what does the app read about a SQLite file's objects?
- [sqlite-data-tools](../modules/sqlite-data-tools.md): how do export, import, Generate Data, Schema and MCP work on SQLite?
