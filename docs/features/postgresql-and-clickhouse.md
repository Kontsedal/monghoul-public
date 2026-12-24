# 21. PostgreSQL and ClickHouse

This is part of the [feature specification](../../FEATURES.md). A § number names the same section in
every file of it.

Monghoul also connects to PostgreSQL and ClickHouse. This section says what a user can do with them. A requirement that says "SQL" applies to both engines.

## 21.1 What SQL shares with the rest of the app

- Sections 7 (tabs), 13 (themes) and 18 (keys) apply to SQL connections too, unless this section says otherwise.
- SQL writes, grid edits and the writes of SQLite and Redis are in every build, as every engine is.

## 21.2 Connection profiles

- The connection editor's Database type selector offers every engine when a connection is added (MongoDB, PostgreSQL, ClickHouse, SQLite and Redis), each with its icon. An existing connection shows its type as text with the icon, and the type cannot change.
- The SQL editor has a name and color row, the General, Security and Advanced tabs, and a collapsible What the Tree Shows section. Its buttons are Test Connection, which reads Cancel test while a test runs, and Create Connection or Save Changes.
- If another window changed or deleted the connection while the editor was open, the editor says so. Reload reads the connection again.
- **General:**
  - Host, Port, Database, Username and Password, and Save password. Host, Database and Username are required.
  - PostgreSQL's port is 5432 and its database `postgres` by default. ClickHouse's port is 8123 for plain HTTP and 8443 with TLS, and the port follows the TLS mode until the user types one. ClickHouse's user and database are `default` by default.
  - Paste URL takes a `postgresql://` or `postgres://` URL, or a `clickhouse://`, `http://` or `https://` URL, and fills the fields from it. The URL itself is not kept.
  - With Save password off, Monghoul keeps the password for the session only and asks for it after a restart. A typed password the server refuses is forgotten, so the next listing, Run or Connect asks again, and the prompt says the server refused it, with the server's words. A refusal that never checked the password, such as a `pg_hba.conf` line that rejects the host, keeps it and shows the server's error.
  - A saved password stays saved through a TLS edit. When an edit turns TLS off, or to a mode that checks no certificate, a warning under the TLS mode and beside Save password says that Monghoul sends the saved password over the weaker connection, and turning off Save password removes it. Clear of the password, a host on this computer, or a Reload that shows the stored profile is already as weak, ends the warning. The Redis form does the same.
- **Security:**
  - PostgreSQL's TLS mode is Verify full (the default), Require or Disable. Verify full checks the certificate chain and the host name, and Require encrypts but checks no certificate. A CA certificate file is optional under Verify full. With no file, Monghoul trusts the public certificate authorities it ships with, not the operating system's store.
  - ClickHouse's TLS mode is Verify with system CAs, Verify with a CA file, or Disable, which is plain HTTP. Verify with a CA file needs the CA file.
  - An SSH tunnel takes a server host, a port (22 by default), a username, and a password or a private-key file. It checks the SSH server's host key as a MongoDB tunnel does (§1.2), and the Security tab shows the saved key with Forget.
  - There is no client certificate option and no proxy option.
- **Advanced:**
  - Access mode is Read/write or Read-only. Read-only refuses every statement that changes data, with "This connection is read-only. Change its access mode to run a write." The role's own permissions still apply in both modes.
  - Connect timeout is 1 to 120 seconds, 10 by default. Query timeout is 1 to 600 seconds, 30 by default.
  - Result cap is 1 to 10,000 rows, 1,000 by default. It limits the rows a query returns, not the rows a statement changes.
  - Save query results, on by default, works as MongoDB's does (§1.1).
  - Auto-run on open runs a query the first time its tab opens from the tree or a saved query. Only a read runs.
  - Write Protection is one checkbox, "Confirm every write on this connection". It covers the whole connection. A dialog then asks before each statement that changes data, and before grid changes apply.
  - "Stage edits and write them on Apply", beside Write Protection, is on by default. With it off, a PostgreSQL grid edit is written when the user saves it (§21.9). ClickHouse shows it on and off-limits, because ClickHouse writes a change as a mutation with no transaction, so its grid edits always wait for Apply. A change of the setting keeps open results editable.
- **What the Tree Shows:**
  - What the Tree Shows is MongoDB's tree select (§1.3), with PostgreSQL's schemas and relations or ClickHouse's objects under each database.
  - PostgreSQL adds Show all object types, Always show schemas and Show system schemas. ClickHouse adds Show system databases, for `system` and `information_schema`.
- Test Connection uses its own connection and closes it, and it saves nothing. A success reads "Connected: PostgreSQL <version>, database <name>". A failure says why: a refused name or password, an unreachable server, or a server that did not answer in time.
- A ClickHouse user whose own `readonly` setting is on can connect and read. A write from such a user is refused with "The server user of this connection is read-only (its readonly setting), so it cannot write."
- When a PostgreSQL server ends Monghoul's sessions, as at a restart, the next query opens a new connection and runs. It does not fail on the old one, and Stop works on the new connection.
- There is no commit mode on the profile. Auto-commit and Manual commit are chosen per tab (§21.10).

## 21.3 The connection tree

- A PostgreSQL connection lists databases, then schemas, then the schema's tables, views, materialized views and foreign tables. A database with one schema shows that schema's objects directly, unless Always show schemas is on or the database's rule hides that schema. Hide and Show Again work on databases, schemas and relations, as on MongoDB (§2.1). With Show all object types on, sequences, functions, procedures and types show under an Other objects row in each schema.
- A ClickHouse connection lists databases, then each database's tables, views, materialized views and dictionaries in one list, one kind after another. ClickHouse has no schema level. A database with no objects says "No tables or views". The `system` and `information_schema` databases are hidden by default.
- Opening a table, a view or a ClickHouse object lists its columns, and then its indexes. ClickHouse shows its skip indexes.
  - A column row shows the column's type and its marks. PostgreSQL's marks are `PK`, `FK`, `not null`, `identity`, `generated` and `no read`. ClickHouse's marks are `PK`, `sorting key`, `partition key`, `sampling key`, `materialized`, `alias` and `ephemeral`.
  - The tree lists at most 200 columns, then says "200 of N columns. Open Details for all."
  - A login that may not read ClickHouse's skip indexes sees why in place of the list.
- A row's tooltip names its kind. PostgreSQL adds "about N rows" when the server keeps an estimate. ClickHouse adds the table engine, the row count and the size when the engine keeps them. The hover cards show the same facts.
- Browse, or a double-click on the row, opens a new SQL draft with a formatted SELECT of the object, and the draft runs once when it shows. PostgreSQL's SELECT names the readable columns and orders by the primary key, with no LIMIT, so the connection's result cap bounds it. ClickHouse's SELECT is `SELECT * FROM db.table LIMIT 100`.
- Open Details opens a window with the object's facts and the buttons Close, Refresh, Copy qualified name and Browse.
  - The header names the object once, without the quotes a plain lower-case name does not need, with its kind and the facts no section says, such as its rows and size. Copy qualified name still copies the quoted name.
  - An object with columns and a definition has two tabs. Structure lists the columns, then the keys and indexes; a table of eight columns or more has a search by name or type, which says how many of the columns match. Definition shows the whole CREATE text, or a view's query, with Copy in its head.
  - Every engine shows the columns in one table: Name, Type, Null, Default and Attributes. Attributes says in words what each engine marked its own way: the primary key, a foreign key and its target, a sorting or partition key, the storage, the codec, the comment, and a column the login may not read. A column with nothing in any row is left out.
  - PostgreSQL shows Columns, Indexes, Constraints, Definition for a view, Settings, and the CREATE text of a table or foreign table with Copy. A sequence, a type or a routine shows its own facts, such as its signature or its labels.
  - ClickHouse shows Engine (with the sorting, primary, partition and sampling keys), Columns, Skip indexes, Projections, Dictionary, Data flow and Definition.
  - A section the login may not read says why.
- Copy DDL copies the server's CREATE text of an object to the clipboard. A text over 1 MiB is cut, and the message says so. Copy DDL is a read, so it works on a read-only or write-protected connection.
- Connect, first in the connection's menu, opens the connection, as on a MongoDB connection, and Disconnect closes it. A connection that saves no password asks for it. An SSH server whose key the connection has not trusted asks to be trusted first. A password the server refuses is forgotten, so the next Connect asks again.
- **The table dialogs.** Create Table, and a table's New submenu (Column, Index, Table Like This), open a dialog that builds the statement from its fields and shows it as you type. Create runs it through the review of §21.8, and asks only when the review has reasons or the connection is write-protected. Open as Draft opens the same statement in a SQL draft and runs nothing. A schema, a view and a database have no Create row: write their CREATE in a SQL draft.
  - A type, a default, a condition and the other text fields take SQL as you write it, but one field cannot hold a semicolon, a comment, an open quote or brackets that do not pair, and a column's type, default or codec cannot hold a comma outside brackets. The field says so, and the statement keeps its last good text, dimmed, until the field is fixed.
  - Create Table starts with one `id` key column: a `bigint` identity on PostgreSQL, the `INTEGER` rowid key on SQLite, a `UInt64` on ClickHouse. Each column has a name, a type with suggestions, Null and, on PostgreSQL and SQLite, PK; its settings hold the default, PostgreSQL's identity, SQLite's autoincrement, ClickHouse's default kind, codec and comment, Unique and a reference. Enter in a column moves to the next row, or adds one after a named last row. Ctrl/Cmd+Enter creates. Closing Create Table or Add Column with changes asks first. With only required fields empty, Create stays on, and a click marks them; the line under the statement names the first one, such as "Column 4: Enter a name."
  - ClickHouse's Create Table has an Engine section: the engine (MergeTree by default), its parameters, Order by, and under "Partition, primary key, TTL, settings and comment" those five. Order by follows the first column's name, quoted when it needs quotes, until you edit it (a Nullable first column is not a key), and a key of two or more expressions, such as `id, ts`, is written in brackets. A pick from Order by's list completes the last part of the key and keeps the parts before it, and the list leaves out a column the key already holds. An empty Order by sorts by `tuple()`, and the field says that reads scan the whole table. An engine outside the MergeTree family, such as Log, Memory or Null, takes no keys.
  - Add Column shows one column with its settings open. ClickHouse adds the column's position: last, first or after a column. PostgreSQL notes what the statement does to a table with rows: it fails for a NOT NULL column with no default, and a default such as `gen_random_uuid()`, an identity or a UNIQUE column rewrites or indexes the table under a lock. SQLite's own limits are field problems: no primary key or UNIQUE column, no NOT NULL column without a default, and a constant default only: a literal, a blob such as `X'00'`, or one of them in brackets. On a STRICT table the column's type must be one a strict table takes. A virtual table, such as an FTS5 or R*Tree table, has no Column and no Index row in its menu, because SQLite does not alter one; Create Table Like This stays.
  - Create Index is MongoDB's Create Index window. A key is a column, or an expression when no listed column has its text, and the row says so. PostgreSQL adds the method, Include columns, Unique, a Where condition and Concurrently, which is on by default and off for a partitioned table. SQLite needs a name, and fills one from the keys until you type one. ClickHouse makes a skip index with its type, type parameters and granularity; Build for existing data runs MATERIALIZE INDEX after the index exists, as a mutation that asks first.
  - An index build and the maintenance rows run with the 60-minute limit of §21.11. Create Table, Add Column and Create Index show Stop once the statement went to the server. After a failed or stopped CONCURRENTLY build, Monghoul names any INVALID index the build left, as for a draft (§21.11).
  - A run that fails keeps the dialog open with the server's text. A read-only connection offers Open as Draft only, and the dialog says why. A new table is selected in the tree.
  - Create Table Like This opens Create Table with a table's columns, defaults, primary key and options, named `<table>_copy`, and says what it does not copy: the rows, indexes, foreign keys, checks and triggers (ClickHouse: skip indexes, projections, TTL, the sampling key and the settings). A PostgreSQL `nextval` default becomes an identity, so the copy does not share the sequence. A ClickHouse `Nullable` type is copied as its inner type with Null checked, and a Replicated engine as its plain engine, because the copy cannot share the source's Keeper path.
  - Copy as copies a table's SELECT, INSERT or UPDATE, or a view's SELECT, with each engine's parameters for the draft's values: `$1` on PostgreSQL, `:name` on SQLite, `{name:Type}` on ClickHouse. INSERT leaves out the columns that take no value. UPDATE finds the row by the primary key, and with no key its WHERE is a comment, so it cannot run as written.
  - Maintenance runs at once and toasts the time it took, with Stop when it runs over a second: Analyze, Vacuum and Vacuum and Analyze on a PostgreSQL table and materialized view; Optimize, Optimize FINAL and Optimize FINAL and Deduplicate on a ClickHouse table of the MergeTree family, where Deduplicate asks first; Analyze on a SQLite table.
- After a statement the app ran that changes objects, such as CREATE, ALTER or DROP, the tree lists the connection's open levels again by itself. A maintenance command (ANALYZE, VACUUM, REINDEX, CLUSTER, REFRESH MATERIALIZED VIEW, OPTIMIZE) changes no object, so the tree stays as it is. A list the app could not read again shows "Cached list" with Retry.
- The menus per row:
  - Connection: Connect or Disconnect, Refresh Databases, Refresh All, Cluster Monitor, Edit Connection, Delete Connection.
  - PostgreSQL database: Refresh Schemas, Create Table (in the `public` schema, which the dialog lets you change), Export Database, Database Map, Copy Name.
  - PostgreSQL schema: Copy Qualified Name, Refresh Metadata, Create Table, Rename and Drop Schema.
  - PostgreSQL table, view, materialized view and foreign table: Browse, Open Details, Import into Table and Generate Data (tables only), Export Table, Schema, Copy Qualified Name, Copy DDL, Copy as (SELECT on a view), Pin or Unpin, Refresh Metadata, Maintenance (tables and materialized views), Rename, New with Column, Index and Table Like This (tables; a materialized view has Create Index), Clear All Rows (tables only) and Drop. A foreign table has no Rename or Drop row.
  - PostgreSQL sequence, type and routine: Open Details, Copy Qualified Name (Copy Signature for a routine), Pin and Refresh Metadata.
  - ClickHouse database: Refresh Tables and Views, Export Database, Database Map, Copy Name, Create Table, Rename and Drop Database. Drop Database runs only on an empty database.
  - ClickHouse object: Browse, Open Details, Import into Table and Generate Data (tables only), Export Table and Schema (not for a dictionary), Copy Qualified Name, Copy DDL, Copy as (not for a dictionary), Pin or Unpin, Refresh Metadata, Maintenance (MergeTree tables), Rename, New with Column, Index (MergeTree tables) and Table Like This (tables only), Clear All Rows (tables only) and Drop.
  - A system schema or a system database offers no Rename, Drop, Import, table dialog or Maintenance row.
  - Clear and Drop stay in the menu on a read-only or write-protected connection. The connection then refuses the statement or asks first. A ClickHouse server user whose own readonly setting is 1 or 2 is refused before the confirm.
- SQL objects can be pinned. A pin of an object that is gone says "Resource unavailable". A pin's menu adds Copy Identifier and Reveal in Connection Tree.
- A SQL draft can be saved as a favorite. It opens as a draft of its engine, and Assign Connection lists only connections of the same database type.

## 21.4 Database Map, import, export and Schema

- **Database Map.** Database Map on a PostgreSQL or ClickHouse database opens the map of §9.6. It reads the database's tables from the catalog each time it opens, so it has no first scan to start. Its views are Map, Relations and Findings, and the status line counts the relations, the foreign keys and the other lines.
  - PostgreSQL draws each declared foreign key as a line. The other lines come from names and keys, as Confirmed, Verified, Likely, Possible or Dismissed.
  - ClickHouse has no foreign keys, so each line is a Likely line from the names. ClickHouse has no unique key, so a Scan never makes a line Verified. Only Confirm or Add makes a link.
  - Scan checks the likely lines against their values. It reads "Stop" while it runs and "Resume scan" after a stop.
  - A finding offers a draft that fixes it, such as Open CREATE INDEX for a foreign key with no index, Open ADD PRIMARY KEY, Open ALTER COLUMN or Open DROP INDEX. The draft does not run until the user runs it.
- **Import into Table.** A table's Import into Table reads a JSON, NDJSON, CSV, TSV or Excel `.xlsx` file into that table.
  - The Columns grid maps each file field to a column, or skips it. The first map matches names exactly, then without case. A column the import cannot write shows its reason. Start stays off until every problem under "Before the import:" is fixed.
  - The modes are Insert, Upsert on primary key, and Clear table, then insert. ClickHouse has no upsert and says so, and so does a PostgreSQL table whose primary key is deferrable.
  - A CSV file has an "Empty cell is NULL" option. A line of only spaces is skipped, as an empty line is, but a quoted empty value such as `""` is a row. A string in a JSON file goes to a json or jsonb column as a JSON string.
  - A read-only connection, a view, a PostgreSQL table with rewrite rules, a table that changed since the file was read, and a ClickHouse table engine other than MergeTree, Memory and Log are refused with a reason.
  - A write-protected connection asks "This import writes to protected scope. Continue anyway?". Clear table, then insert asks first on every connection, with the table's name.
  - While the review and the import run, the file, its options and the map do not change.
  - PostgreSQL writes batches of 500 rows, each in one transaction. ClickHouse writes batches of 5,000 rows with no transaction. The import stops at the first refused row and names the line of the file. A PostgreSQL batch the server refuses as a whole, such as one a statement trigger stops, names the lines of the batch.
  - ClickHouse removes a row past the table's TTL at the insert and still counts it, so for a table with a TTL the toast adds that the table can hold fewer rows than the count. A Stop that ends the import after Clear table emptied the table says that the table was cleared.
- **Export.** Export Table writes a table, a view or a materialized view as JSON, NDJSON, CSV, TSV or Excel, with an optional row limit, an optional WHERE condition in the engine's SQL, and gzip. For CSV, Escape Formulas puts a `'` before text a spreadsheet would run. Export Database writes one file per table.
- **Schema.** Schema on a table or a view opens the Schema window of §9.1 on a sample of rows. It shows each column's NULLs, distinct values and range. The sample follows the schema sample size preference (§19.4), and nothing is saved to disk.

## 21.5 Generate Data for SQL tables

- **Generate Data** on a PostgreSQL or ClickHouse table opens the Generate Data window of the MongoDB collection (§9.3), with the table's path, Count, Fields and Preview. A view and a PostgreSQL table with rewrite rules are refused.
- **Columns.** Each column of the table is one fixed row. A column cannot be added, removed or renamed. Labels mark Primary key, Unique, Foreign key to the parent table, Required and Default.
  - A column with a default, such as an identity key, starts turned off, so the server fills it. A generated column cannot be turned on.
  - A Required (NOT NULL) column keeps its Null % at 0. So does a Parent row column of a compound foreign key, and the window says why. Null % works with a Generator, Count up and a single-column Parent row.
- **Sources.** A column takes a Generator (Faker or a fixed list, as for MongoDB), Count up, or Parent row.
  - Count up writes 1, 2, 3 and on. On PostgreSQL a unique column starts after its largest value; another column, and every ClickHouse column, starts at 1. A sorting-key or unique integer column counts up by default.
  - Parent row picks a row of the parent table for each new row. A compound foreign key takes all its columns from the same parent row. A column held by two foreign keys that are both set to Parent row is refused before the run starts.
  - A unique text ends with a tag of the run and a number, a unique number counts up, and a unique date or timestamp column steps by its unit past the largest value. Another unique type, such as a time or an enum, can repeat, and a repeat stops the run with the server's message.
- **JSON and arrays.** A json or jsonb column, and an array column such as `text[]`, use MongoDB's object and array editors. The element type of an array is fixed by the column.
- **ClickHouse** columns of type Array, Map, Tuple, JSON, a geo type or an aggregate state are not generated. They stay out of the INSERT, and the server fills their default.
- **Before the run.** The window shows each reason a run cannot start, and Generate stays off until it is fixed. It notes the table's CHECK constraints, which Monghoul does not read. A row the server refuses, by a CHECK constraint, a trigger, row security or a partition rule, stops the run.
  - A read-only connection is refused. A write-protected connection asks first. A table that changed since the window opened is refused before the confirm, and Generate stays off and says to open the window again.
- **The run** writes in batches, as Import into Table does, and Stop ends it after the current batch. A unique or foreign-key clash stops the run with the server's message. Count is at most 100,000.
  - Each run writes one Generate row to the operation log (§14), with its row count or its error.

## 21.6 The SQL draft tab

- A PostgreSQL or ClickHouse query tab is a SQL draft. Its toolbar picks the database, and on PostgreSQL also the schema. It has Run with its menu, Stop, Explain and Format.
- The editor fits its code until the user drags the separator under it, and the tab keeps the dragged height, as a MongoDB tab does. While the result fills the tab, the separator is hidden.
- **Which statement runs.** Run takes the selection when there is one, and the button says "Run selection". With two statements or more and no selection, Run takes the statement at the cursor, and the button says "Run statement". Otherwise it says "Run". Several selections, as a multi-cursor or a column selection makes, turn Run off with the reason, as in a MongoDB tab; a Redis console does the same.
  - A tinted band marks the statement Run will take. A play button beside each statement runs that statement only. The play buttons hide in an editor narrower than 240 pixels and above 500 statements, and the band hides above 2,000 statements.
  - The first time Run takes the statement at the cursor, a tip says how to run another part.
- **Completion** reads the lists the tree already loaded and asks the server nothing as the user types.
  - It offers the columns of the relation after `alias.`, the relations, schemas and CTE names after FROM and JOIN, and the columns, aliases and CTEs in an expression. Each column shows its type and its PK, FK and NOT NULL marks.
  - After JOIN it offers up to 8 joins from the foreign keys and the Database Map.
  - It offers the engine's functions with their signatures, the columns of an INSERT, the targets of a SET, and `true`, `false`, NULL and DEFAULT.
  - Inside a string compared with an enum column, it offers that enum's labels: after `=`, `<>` and `IN (...)`, in a SET, and in the VALUES of an INSERT that names its columns. The labels are always offered. There is no switch for them.
- **Format** formats the selection, or the whole text, as one undo step, in the draft's own dialect: PostgreSQL, ClickHouse or SQLite. Only white space changes, so a string, a comment, a quoted name such as SQLite's `[my col]` and a parameter keep every character. A text over 100,000 characters or nested deeper than 100 levels is not formatted, and the message says to select one statement. Text that cannot be read is left as it is, with "Could not format the SQL". A new PostgreSQL, ClickHouse or SQLite draft from the tree opens formatted.
- **Run all statements** is in Run's menu and on Alt+X. It runs every statement of the selection, or of the whole draft, in order on one connection.
  - Monghoul checks the whole script first, so a statement it refuses stops the script before anything runs. A script runs at most 200 statements.
  - On error is Stop at the first error or Continue after an error. A Stop, an unknown write outcome or a lost connection ends the script, and the later statements are Skipped.
  - The result opens a Statements list with each statement's status, rows, time and message, and a Result tab for each grid it kept. It keeps at most 20 grids and 8 MiB. Open result and Show in query lead from a row to its grid and its text.
  - The grids of a script are read-only, with no export and no windows.
  - The script's time limit is the query timeout for each statement, at most 60 minutes in all.
  - A script that writes to a write-protected connection, or holds a destructive write, asks first. The question counts the statements and the writes, and the button is Run All Anyway.
- **Stop** cancels the running statement. PostgreSQL asks the server to cancel the statement. ClickHouse kills the query on the server, and when the user may not kill it, the run is cancelled in the app only. A ClickHouse write that the server refused for one of its settings is sent again without it, and a Stop, the time limit or a changed connection before that second send stops it, so nothing is written. After a COMMIT is sent, the button reads Committing and Stop is off.
- A connection runs at most four queries at a time, and PostgreSQL at most sixteen across all connections. A further run waits in a queue: the result panel says "Waiting for a slot" under the spinner at once, and "Running" once the query starts. Stop takes it out of the queue.
- **Explain** shows the plan of the statement as a table of steps, with findings above it. §5.5 describes the plan, its options and its findings.
- **Keys:** Mod+Enter or Mod+R runs, Mod+Shift+. stops, Mod+Shift+E explains, Alt+X runs all, and Mod+S formats. Review pending changes has no default key. Every one of them can be rebound (§18.4).
- **Query parameters.** A PostgreSQL draft uses `$1`, `$2` and so on, and a ClickHouse draft uses `{name:Type}`. While the text uses a parameter, a Query parameters strip above the editor has a Value for each one, and NULL where the type allows it.
  - Enter in the strip runs, and Escape returns to the editor. A run with a value missing says "Enter a value for $2." and moves to that field.
  - PostgreSQL reads each parameter's type from the server when the strip gets the focus, and sends no value to do so. A field then fits its type: true and false for a Boolean, a calendar for a date or a time, and the labels of an enum. A type the server could not give shows "type unknown", with the reason on hover.
  - A ClickHouse field takes its type from the text. A date and a time get a calendar.
  - A ClickHouse write that uses a parameter is refused.
- **ClickHouse statements.** A read may carry its own SETTINGS clause, except the settings Monghoul sets itself, such as `readonly` and the time limit. A FORMAT clause, INTO OUTFILE, ON CLUSTER, USE, KILL, a session SET, SYSTEM and access-control statements are refused with the reason, for example "Choose the database in the toolbar." for USE. ALTER TABLE runs UPDATE, DELETE, ADD INDEX, MATERIALIZE INDEX (alone in its statement) and ADD, DROP, MODIFY, RENAME or COMMENT COLUMN; DROP INDEX, CLEAR INDEX and the other ALTER forms are refused.

## 21.7 SQL results

- A read result shows in Table, JSON and Chart views.
- A cell holds the server's exact text, so a large integer and a numeric keep every digit. NULL shows as an italic NULL, and empty text shows blank.
- Dates follow the date display setting. A value with a time zone, such as a PostgreSQL `timestamptz` or a ClickHouse DateTime, shows as a MongoDB date, with the relative time beside it. A date or a timestamp with no zone shows its wall clock in the ISO or the local form, with every fraction digit the server gave, and keeps the server's text under Relative and Unix, which need a zone. A value with a zone shows whole seconds under Local, as a MongoDB date does. Find matches the text a date cell shows, a value with a zone included, so each match is highlighted; the relative time beside a value with a zone is not searched. The tooltip, a copy and an export keep the server's exact text.
- The connection's result cap ends a read, and the status line says "Returned N rows (limited)". A result also stops at 8 MiB, and a value over 1 MiB is cut. The line then says "Result size limit reached" or "Some values are truncated", and a cut cell has a cut badge.
- A read shows its rows in windows (PostgreSQL, ClickHouse and SQLite). When rows come before or after the window, a bar says which rows show, such as "Rows 1,001 to 2,000, more available", with Previous rows, Next rows and a Rows per fetch choice of 1,000, 5,000 or 10,000, which the tab keeps. Previous rows reads the rows before the window, at most one Rows per fetch, so it never reads the window's own rows again. A window whose first row is over the 8 MiB result size limit names that row, and Next rows goes on from the row after it. Count rows in the bar counts every row of the statement, a SELECT only, as a read of its own, and the bar then says "Rows 1,001 to 2,000 of 48,210 (counted 14:02)" for every window of that statement until the text changes; Count again counts once more. It never runs by itself, because it reads the whole statement, and it is not offered while the tab's transaction is open, because it reads outside it. Each window reads the statement again from its first row on the server, so there is no ceiling of rows; the deepest window starts at row 10,000,000. The grid's row numbers count from the window's first row, and Refresh Results, Retry, Reload rows and the read after Apply read the same window again. Each window runs the statement again, so rows can move between windows when it has no ORDER BY on a unique key. A sort of the grid sorts the window's rows only, and Next rows or Previous rows ends it. Pending grid changes are asked about before another window is read. When a window fails to load, for example at the time limit, on a lost connection or after Stop, the window that showed stays, with Previous rows and Next rows, and a strip above it says which rows did not load and which rows stay. A ClickHouse user with `readonly = 1` pages too: Monghoul skips the rows itself, up to 1,000,000.
- A click on a column header sorts the loaded rows only. A cut result says so with a "loaded rows sorted" badge.
- **Filter and sort from the result.** A cell's menu has Filter by This Value and Exclude This Value, or Filter by NULL and Exclude NULL. A header's menu has Sort Query Ascending and Sort Query Descending.
  - A filter adds its condition to the statement's own WHERE, or to its HAVING when the query groups. A sort puts the column first in ORDER BY. The edit is one undo step, and the statement runs again.
  - The value goes into a query parameter with its value filled in, and a NULL becomes `IS NULL` or `IS NOT NULL`.
  - A filter that cannot be written says why, for example "This value is cut, so it cannot filter." or "This filter would apply after the row limit. Edit the query by hand."
- The header menu is MongoDB's: Copy Column Name, Pin Column or Unpin Column, Fit Column Width, and Sort Ascending, Sort Descending and Clear Sort of the loaded rows.
- The cell and row menus offer Inspect Value, Copy Value, Copy Column Name, Select Row, Copy Row as JSON, Copy Row as TSV, Refresh Results, Open Table and Show Diff. A copy of a cut value says that it holds the start of the value.
- **Preview drawer.** Ctrl or Cmd+I opens MongoDB's preview drawer at the right of the grid. It lists each column of the focused row in order, with its name, its type and its exact value. The tab keeps the drawer open or closed and its width.
- **Export** writes JSON, CSV, TSV or Excel. The result's menu has Export Loaded Results, and the command palette has Export results; both open the export menu.
  - Loaded writes the rows on screen. A result with a window bar names this choice This window, on its first window too.
  - All rows runs the query again with no row cap and without its own LIMIT and OFFSET, and writes every row. It removes only the outer LIMIT, OFFSET and FETCH, so a limit inside a subquery or a CTE stays, and so does ClickHouse's `LIMIT n BY`. It only reads.
  - All rows is off for a write's result and while the tab has an open transaction.
  - In CSV, NULL and empty text are both empty fields.

## 21.8 Writes and their review

- A draft can run a write: INSERT, UPDATE, DELETE, MERGE, DDL and the other statements that change data. Run plans the statement first and gives it a class, read or write, and marks a statement that can drop data or change every row as destructive.
- An ordinary write on a connection that is not write-protected runs at once. A destructive write asks first, with "Destructive Write" and "This statement can drop data or change every row. Execute it anyway?". On a write-protected connection every write asks "This query writes to protected scope. Execute it anyway?", with Execute Anyway and Cancel.
- The dialog names the connection, the database and the schema the statement writes to, the reasons, and the exact statement with its parameters. A name with no schema is in the draft's schema, and when Monghoul cannot tell the schema, as for DO or CALL, the dialog names none. It says that result caps do not limit the rows a write changes.
- While a write still runs on the tab, a second write that needs a review is refused before the dialog opens: "A write still runs on this tab. Wait until it ends." A dialog left open for a long time does not make the write fail: Monghoul renews the confirmation, and asks again only when what the dialog showed has changed.
- PostgreSQL's reasons include a write with no WHERE ("every row (no WHERE)"), DROP, TRUNCATE, CASCADE, DROP COLUMN, ALTER COLUMN TYPE, a MERGE that deletes, OR REPLACE, the RESTART of a sequence, REFRESH of a materialized view, CLUSTER or VACUUM FULL, a RULE, DISABLE TRIGGER, and code Monghoul cannot read (DO, CALL).
- ClickHouse's reasons add a mutation (ALTER UPDATE, DELETE or MATERIALIZE INDEX), "which ClickHouse cannot undo", MODIFY COLUMN of a type, a TTL, an ALIAS, MATERIALIZED or EPHEMERAL, EXCHANGE TABLES, OPTIMIZE DEDUPLICATE and OPTIMIZE CLEANUP. A MODIFY COLUMN that changes only the column's comment, codec, default or settings needs no review. A WHERE that names no column, such as `WHERE toUInt8(1)`, or that compares a column with itself, such as `WHERE n = n`, counts as every row.
- A PostgreSQL write runs in its own transaction and commits once. A Stop after the COMMIT is sent changes nothing.
  - An error before the commit rolls the write back, and the result says "Changes rolled back".
  - When the COMMIT gets no answer, the result says "Write outcome unknown" and "The commit was not confirmed, so the write may be saved. Check the database before you run it again."
- A ClickHouse write has no transaction, so a write that was sent cannot be rolled back. An ALTER TABLE waits for its mutation. A mutation still running when the wait ends is reported as unknown, with the advice to check `system.mutations` before the write runs again. A write whose answer never comes is unknown too, and the result says that the server may still run it. A lightweight UPDATE or DELETE with no WHERE is refused.
- A run on a server that refuses the connection fails with the error code `CONNECTION_REFUSED`, and a connection that breaks after it opened fails with `CONNECTION_LOST`. The connection never opened, so a write on it was not sent: the result says "Write not sent", never "Write outcome unknown".
- A write's result says "N rows affected", or "Affected rows not counted" when the server gives no count. ClickHouse counts the rows of an INSERT only. A write with no rows shows a card with Affected Rows, Command and Time, marked Committed, or Completed for a command outside a transaction.
- The rows of a `RETURNING` clause show in the grid like a read's rows, and the result cap never stops the write. They cannot be edited.
- A saved write is never run again by itself. When its returned rows were not saved, the tab keeps the card with the count and Committed, says "Returned data is unavailable. Running again performs another write.", and offers Inspect database and Copy SQL.

## 21.9 Editing rows in the grid

- A SQL result can be edited in the grid when it is a SELECT of one table that names the rows by their key.
  - PostgreSQL: one table with plain columns or `*`, and only WHERE, ORDER BY, LIMIT and OFFSET. The table needs a primary key, and the result must hold every primary key column. A view, a foreign table, a partitioned or inherited table, a table with rules, a join, a CTE, a DISTINCT, a GROUP BY and a computed column cannot be edited.
  - ClickHouse: one table of the MergeTree family, named by its sorting key. A SELECT with FINAL, SAMPLE, PREWHERE, GROUP BY, HAVING or LIMIT BY cannot be edited.
  - ClickHouse: a table with a row policy cannot be edited, because a policy can hide rows that a change by the key reaches too. The grid says "The table has a row policy. It can hide rows that a change would reach too, so the rows cannot be edited here." When the server user may not read `system.row_policies`, the rows can be edited, and Review Changes warns that a row policy may hide rows that the changes reach too.
  - A cell that cannot be edited says why, for example "The table has no primary key, so a row cannot be found again." or "Add every primary key column to the SELECT to edit the rows." A key column, an identity or generated column, a partition key and a column the login may not change are refused the same way.
  - A result can be edited for 30 minutes, and a write in its database ends that. On ClickHouse a write in any database of the connection ends it, because a write can reach another database. After that the grid says so, and Run again reads it again.
- A double-click, F2, Enter or a typed character opens the editor on the cell. It is the same editor that MongoDB uses (§5.6): the field covers the cell, and a toolbar under it holds the type, Cancel and Stage. A Redis value with no type choice shows its field there in place of the type, such as "Value of token".
  - The type is Value, NULL when the column is nullable, and DEFAULT when the column has a default. A NOT NULL column with no default has no type choice.
  - Enter stages a one-line value, and Escape cancels. Tab and Shift+Tab stage the value and open the next or the previous editable cell. Alt+Enter grows the field into a text box, where Enter adds a line and Ctrl+Enter stages. Alt+Down opens the type list.
  - A Boolean is chosen with T and F or the arrows. An enum column lists its labels under the cell, and a date or time column opens a calendar. A column whose type is a PostgreSQL domain edits by its base type, through a domain over a domain too: a calendar for a date or a timestamp, true and false for a boolean, and the labels of an enum. The column keeps the name of the domain, and the server still applies the checks of the domain. On ClickHouse, a Date, Date32, DateTime and DateTime64 cell opens it too, and the value stays the wall clock with no time zone.
  - A click elsewhere stages the value. A value the column cannot hold is refused under the field, and Stage stays off until the value changes.
- A staged change is not written. The strip over the grid counts the pending changes and the new rows. Copy, export and the chart use the rows as the database returned them.
- **Stage edits off (PostgreSQL and SQLite, §21.2).** Each edit is written when the user saves it, with no Review: the editor's button is Save, and Enter saves. The write takes the same checks as Apply: the row must not have changed, the result must still be editable, and an open Manual-commit transaction makes it wait.
  - Write Protection asks before each write. Delete Row and Delete Selected Rows ask first, with the table and the count. The Insert Row form's button is Insert row, and it writes the row.
  - The cell shows that its change is being written. After the commit the grid reads the rows again. Until the new rows show, no edit starts, and the reason says to wait. Tab opens the next cell when the new rows show.
  - A write that fails keeps its change in the draft, and the strip and the outcome line say what happened, with Review, Apply and Discard. While the draft holds changes, new edits are staged into it, so the grid never mixes written and pending edits.
  - After a change of one cell, the "1 change committed." line offers Undo, which writes the old value back the same way. Undo shows when the old value was whole and the row is in the rows read again.
- The cell and row menus offer Edit Value, Set NULL, Set DEFAULT, Revert Cell Change, Delete Row, Undo Row Deletion, Delete Selected Rows, Insert Row, Review Changes, Copy Draft and Discard Changes. Insert Row opens a form where an empty field takes the column's default.
- One review holds at most 100 changes on PostgreSQL and 50 on ClickHouse, at most 1 MiB a value and 4 MiB in all.
- Review opens Review Changes. One line names the table, its database and the connection, one line says how the changes run, and one counts the deletes, updates and inserts. The changes show as one table, the way the grid showed them: the table's own columns in its order, less those no change touches, with the row's key first. A delete is a grey row of its values from the loaded result. An update's changed cell is tinted and shows the new value with the old one small above it; a cell it does not change is empty. An insert lists its values as New row 1, New row 2. A long value shows on one line, cut short, with the whole value on hover, and a value the result did not hold says "unavailable"; a cut value or bytes show as the grid shows them. The row's key column and the Discard column stay in place while a wide table scrolls sideways. Discard on a row takes that change out of the draft, and the review shows the rest in the same dialog: the row leaves the table at once, and Apply says Updating... until the rest is ready. Review again works the same way. Discarding the last change closes the review, and so does Back while it updates. The SQL and its parameters fold under one heading; each statement has Copy, which copies it exactly as it runs, and the parameters show as Parameter, Type and Value. A JSON value's update has Show Diff, which opens the Document Diff window with the old and the new value, one member a line. The footer says until when the review is valid; it is valid for 60 seconds, and an expired review offers Review again.
- PostgreSQL applies every change in one transaction. Triggers and foreign keys can change other rows. A row that changed since it was read stops the batch, and nothing is written: "This row changed or is no longer available, so nothing was applied." Reload rows reads the rows again and keeps the draft.
- ClickHouse has no transaction, so each stage commits on its own: deletes, then updates, then inserts. A read checks the rows before the first stage, and a read after the last stage finds what was applied. The review puts the consequences in one box: the stages commit one by one, ClickHouse cannot lock rows, a table over 10 GiB has each data part that holds a changed row rewritten, and unread row policies can hide rows a change reaches. How Monghoul checks the rows folds under the box.
- When a ClickHouse batch ends part of the way, each change shows its own status: Applied, Not applied or Unknown, with the server's detail. The head line counts them, for example "Each change: 2 applied, 1 unknown".
- After a commit, the strip says "N changes committed." and the grid reads the rows again. An unknown commit freezes the draft and says to check the database before applying again.
- A grid change commits on its own, so it waits while the tab has an open Manual-commit transaction.
- Closing, detaching or running again a tab with pending changes asks Pending Grid Changes first, with Discard Changes and Cancel.

## 21.10 Manual commit

- The Run menu of a PostgreSQL draft has Auto-commit and Manual commit. The choice belongs to the tab. ClickHouse has no transactions and no Manual commit.
- With Manual commit, the first write opens the tab's transaction. A read runs outside it. Each Run runs one statement in the transaction, and a failed statement rolls back to the point before it, so the transaction stays open.
- A band under the toolbar shows while the transaction is open: "Transaction open. No changes yet." or "Transaction open. N rows changed, not committed." Its buttons are Commit and Roll back. They are off while a statement runs.
- A write's result says "N rows affected, not committed yet" until the commit.
- The mode stays after a commit or a roll back, so the next write opens a new transaction. Auto-commit is off in the menu while a transaction is open.
- Run all runs the script in the tab's transaction and stops at its first error. Nothing is saved until the commit, and the locks hold until then.
- The commit says "Transaction committed: N rows changed". A failed COMMIT rolls back, and a COMMIT with no answer says "Commit outcome unknown".
- Every end other than Commit is a roll back. The transaction rolls back after 10 minutes with no statement, when the connection is lost or changes, when the tab closes, and when the app quits.
  - Closing a tab whose transaction wrote asks "Open transaction" with Roll back and Commit.
  - Quitting with such a transaction asks first, with Quit and roll back.
- A connection holds at most 2 open transactions. A tab with an open transaction cannot change its connection or its database.

## 21.11 Commands outside a transaction

- VACUUM, REINDEX SCHEMA and the CONCURRENTLY forms (CREATE INDEX, DROP INDEX, REINDEX and REFRESH MATERIALIZED VIEW) cannot run in a transaction. A PostgreSQL draft runs them on their own connection, with no transaction. Their card says Completed.
- Such a command runs alone, or in Run all with Auto-commit. With Manual commit and no open transaction, it runs alone too, and so does a script of reads and such commands. Inside an open transaction it is refused with "<command> cannot run inside a transaction."
- A command and a script that holds one get 60 minutes, or the connection's query timeout when that is longer. Stop cancels the command on the server.
- A failed VACUUM changes nothing. A failed or stopped CREATE INDEX CONCURRENTLY or REINDEX CONCURRENTLY is reported as unknown, because parts of it can remain. Monghoul then names any INVALID index the command left, with the DROP INDEX CONCURRENTLY statement that removes it.
- A connection through a pooler that changes the server process between statements cannot run these commands, and the draft says to use a direct connection.
- REINDEX DATABASE and REINDEX SYSTEM do not run in Monghoul.

## 21.12 Cluster Monitor

- A PostgreSQL or ClickHouse connection's root row has a Cluster Monitor entry too, with the same tab, intervals, pause, health strip, cards and Operations view as MongoDB's (§12). The header shows how long the server took to collect each sample, and says so when a sample takes more than half the interval.
- A card the connected role or user cannot read says "Not available" with the grant that reads it, such as "Grant it pg_monitor". The other cards still draw.
- The Operations view has Live and History on both engines, and a third mode of its own: Statements on PostgreSQL and Query log on ClickHouse. There is no profiler. History keeps the sessions or queries that took longer than 1 second, also after they end.
- On a narrow panel, Statements and Query log show each row as two short lines, as Live does: the database and the first line of the text, then the total time, marked "total", and the calls (Statements) or the duration and the time it ended (Query log). A click opens the same details. The count above the list says the order and a small menu there changes it.
- **PostgreSQL:**
  - The health strip rates Cache Hit, Connections, Max Lag, Blocked and Idle in Transaction.
  - The cards cover connections, transactions, the cache, locks and waits, tuples, temporary files, WAL, checkpoints, autovacuum, replication, the databases, the memory settings, `pg_stat_statements`, and the table statistics of a database chosen in the Tables card.
  - The Operations view lists the client sessions that run a statement or are idle in a transaction, at most 500, with what each waits for and the sessions that block it. A link opens the blocking session. The Idle in tx and Blocked switches narrow the list.
  - A role without `pg_monitor` or `pg_read_all_stats` sees its own sessions only, and the view says "Showing your own sessions only. Grant the connected role pg_monitor to see every session."
  - Cancel stops a running statement with the two-click arm. Terminate session in the row menu ends a session after a destructive confirmation, which says that the session's open transaction rolls back.
  - A read-only connection refuses Cancel and Terminate. A write-protected connection asks the protected confirmation first. The monitor never signals its own sessions, and a role that may not signal a session is told it needs `pg_signal_backend` or must own the session.
  - Statements lists `pg_stat_statements`: the first 200 statements by calls, total time, mean time, rows or blocks read, with each statement's text and numbers. When the extension is not enabled, the mode shows the steps to enable it. Monghoul never creates or resets the extension.
- **ClickHouse:**
  - On a server with a cluster, the monitor reads every replica and lists each one. A server with no cluster is one node. A user who may not read the other replicas sees the connected replica only, and the card says so.
  - The health strip rates Memory, Connections, Max Parts (the most parts in one partition against the "too many parts" limits), Replicas, Replica Delay and Running Queries. Replica Delay shows on a cluster only.
  - The cards cover queries, rows and bytes, memory, network, merges and mutations, parts, disks and the replicated tables that lag most.
  - The Operations view lists the queries that run now on every replica, with the replica of each. Kill takes two clicks and reaches the queries of the connected replica only.
  - Kill answers to read-only and write-protected connections as PostgreSQL's Cancel does. A user without the KILL QUERY grant can kill only its own queries, and is told so.
  - Query log lists the finished and failed queries of the last hour, the first 200 by duration, rows read or memory, with each query's error.
- On every engine the query text is shown as the server holds it, and it is never logged or sent. A cancel, a terminate or a kill writes no operation-log entry.

## 21.13 AI assistants on SQL connections

- An assistant reaches a PostgreSQL or ClickHouse connection through the same AI access as MongoDB (§16), and the same access scope applies. AI Access lists the SQL connections with their databases.
- On a SQL connection an assistant can list databases, schemas and objects (`resource_list`), describe a table's columns, keys and indexes (`resource_describe`), open a draft (`workspace_open`), edit a draft (`workspace_update`), run a statement (`query_execute`), read a plan (`query_explain`), and use the engine's Database Map tools. On PostgreSQL it can also pin and save a favorite. A MongoDB tool that names a SQL connection is refused.
- A ClickHouse read from an assistant runs as read-only and may not carry SETTINGS, FORMAT or INTO OUTFILE. A PostgreSQL read is a SELECT, an EXPLAIN or a SHOW.
- An assistant's write follows the AI Access permissions for reaching a database. A destructive write, a ClickHouse mutation, and any write to a write-protected connection always wait for the user's review. A read-only connection refuses an assistant's write.
- An assistant's statement runs on its own, never in the user's open transaction. It may not run SET, DO, CALL, BEGIN or COMMIT, or create a function, procedure, trigger or rule.
- An assistant may run a plain VACUUM or VACUUM ANALYZE as a write. VACUUM FULL, REINDEX SCHEMA and the CONCURRENTLY forms are refused with "An AI assistant may run a plain VACUUM or VACUUM ANALYZE only. Ask the user to run the rest."
- Under a database scope, a ClickHouse statement that names another database is refused, and so is a PostgreSQL `dblink` call. Under a list of some databases, a read that shows the queries of every database on the server (PostgreSQL's `pg_stat_activity` and `pg_stat_statements`, ClickHouse's `system.processes`, `SHOW PROCESSLIST`, `system.query_log`, `system.query_thread_log` and `system.text_log`) is refused to the assistant, as Redis refuses `INFO`.
- An approval holds the text and the parameter values the user saw. A tab, a favorite and the AI Activity trail show a parameter's name and never its value.
- A SQL draft under review has MongoDB's banner and card (§16): Run, Explain, their shortcuts and the margin buttons wait for Approve & Run, the connection, database and schema stay locked, and a declined or timed-out request offers Copy to new query. The card names the connection, the database and the schema, and its heading names the statement's class and command, such as "Run a write (UPDATE) on Analytics / shop".
- Approving a write to a write-protected SQL connection carries the ticked override to the run, as on MongoDB.
- In AI Activity, a SQL write whose outcome is unknown says "Outcome unknown".

## 21.14 Operation logs for SQL

- The Operation Logs window (§14) records SQL work too: each statement a draft runs, each write with its command, its affected rows and its outcome, each grid apply, each import into a table, and each drop or rename from the tree.
- A logged statement keeps its text with the secrets removed. PostgreSQL's role passwords are removed. ClickHouse's credentials in a table function or an engine that reaches another server, `IDENTIFIED BY`, `PASSWORD`, secret settings and the user and password in a URL are removed.
- A parameter's value is never logged. The entry keeps the parameter's name and type.
- A grid apply is logged with its statements and counts, and with no value.
- An import entry keeps the committed row count and the file's name, not its folder.
- With Save query results off, a failed statement keeps its error code, and its message becomes "The query failed (<code>)."
- A SQL entry opens as a draft of its engine. When the log holds more than one database type, a filter for the type shows.

## 21.15 SQL plans

- The plan of a PostgreSQL, ClickHouse or SQLite draft shows in the plan view every engine shares, which §5.5 describes with each engine's parts: the table, the step panel, the findings and their statements, the Explain options, the plan history and compare, and ClickHouse's Last run.
