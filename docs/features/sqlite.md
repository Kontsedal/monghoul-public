# 22. SQLite

This is part of the [feature specification](../../FEATURES.md). A § number names the same section in
every file of it.

Monghoul opens SQLite database files. A SQLite connection is one file on this computer, and Monghoul reads and writes it directly, with no server. Everything section 21 says of SQL drafts, results, writes, grid edits, import, export, Generate Data, Schema, the Database Map, AI assistants and the operation logs applies to SQLite too, with the differences below.

## 22.1 The connection

- The connection editor's Database type selector offers SQLite. The General tab has one field, File, with Open file… and New file…. The file always comes from the system's file dialog, and a path cannot be typed. The dialogs offer `.db`, `.sqlite`, `.sqlite3` and `.db3` files.
  - Open file picks an existing database. New file picks a name, and the empty database is made when the connection is saved.
  - Editing a connection keeps its file unless the user picks another one. A file has no user name or password, so none is asked.
- **Advanced:** Access mode (Read/write or Read-only), Query timeout in seconds (1 to 600, 30 by default), Result cap, Save query results, Auto-run on open, Confirm every write on this connection, and Stage edits and write them on Apply, as for the other SQL engines (§21.2).
- Test Connection opens the file and says "Opened: SQLite <version>, <size>", or "A new database file is made when you save." for a new file. A file that is missing, damaged or not a database says so.
- Monghoul reads a file with up to four of its own background processes for each connection. A fifth query waits with "Waiting for a slot", and Stop takes it out of the queue. A process with no work ends after 60 seconds, and the connection's row then shows it as closed. Editing or deleting the connection, and quitting, end them at once.

## 22.2 The connection tree

- A SQLite connection lists the file's tables and views. There is no database or schema level. SQLite's own tables (`sqlite_…`) are not listed.
- A table opens to its columns, then an indexes row and a triggers row. A view opens to its columns. A column shows its declared type and its marks: `PK`, `FK`, `not null`, `generated`, and `hidden` for a virtual table's hidden column.
- A hover card over a table or a view shows its kind (with WITHOUT ROWID and STRICT), its columns, and a table's indexes and triggers. Over the connection it shows the file, the status, the limits and the access mode. SQLite keeps no row count or size the app can read cheaply, so the card shows neither.
- A double-click on a table or a view, or Browse, opens a new draft with `SELECT * FROM "name" LIMIT 100`, and it runs once. A table with no primary key reads `rowid, *`, so its rows can be edited. Enter opens a row to its columns.
- Open Details opens a window with the object's columns, keys, indexes, foreign keys, triggers and its CREATE text.
- The menus:
  - Connection: Connect or Disconnect, Create Table, Refresh Objects, Refresh All, Export Database, Database Map, Edit Connection, Delete Connection. Connect and Disconnect work as §21.3 says. Create Table opens the dialog of §21.3, with Strict and Without rowid under Table options.
  - Table: Browse, Open Details, Import into Table, Generate Data, Export Table, Schema, Copy Name, Copy DDL, Copy as, Pin or Unpin, Refresh Objects, Analyze, Rename, New with Column, Index and Table Like This, Clear All Rows and Drop Table.
  - View: Browse, Open Details, Export Table, Schema, Copy Name, Copy DDL, Copy as SELECT, Pin or Unpin, Refresh Objects and Drop.
  - Index and trigger: Open Details, Copy Name, Copy DDL, Pin or Unpin, Refresh Objects and Drop.
  - A pin's menu adds Reveal in Connection Tree, which opens the table that holds a pinned index or trigger.
- A statement that changes the file's tables lists the file again, so the tree shows a new or dropped object.
- There is no Cluster Monitor, no Manual commit and no database filter for SQLite.

## 22.3 SQL drafts and results

- A SQLite query tab is a SQL draft on the file's one database, `main`. It has Run with its menu, Stop, Explain and Format, as §21.6 says.
- A new SQLite draft opens formatted, as a PostgreSQL or ClickHouse one: Browse's `SELECT * FROM "name" LIMIT 100` puts each clause on its own line. A text the formatter cannot format safely opens as it was.
- **Which statements run.** Monghoul splits the text at real semicolons only, so a trigger's `BEGIN … END` body stays whole. It asks SQLite itself whether a statement reads or writes.
  - ATTACH and DETACH never run: a connection reads its own file only. BEGIN, COMMIT and ROLLBACK do not run alone, but may group the statements of Run all. `load_extension()`, VACUUM INTO and a PRAGMA that changes how the file opens are refused with the reason.
- **Query parameters.** A draft uses `?`, `?1`, `:name`, `@name` or `$name`, and the Query parameters strip has a Value for each one. A value that is a plain number binds as a number, and any other value as text. A statement that mixes named and numbered parameters is refused.
  - Filter by This Value and Exclude This Value fill a parameter of SQLite's form: the next `?n` when the statement numbers its parameters, else `:` and the column's name, with `_2` and up when the draft uses that name. A statement with a bare `?` gets the value written in the text. A value written in the text is a plain number as it is, or a string with `'` doubled.
- **Explain** shows SQLite's EXPLAIN QUERY PLAN as a plan table, with each step in plain words, as §5.5 says. It never runs the statement, and it does not run on a PRAGMA.
- **Stop** ends the background process that runs the statement, so the statement stops at once.
- **Results.** A value shows as SQLite stored it, because a SQLite column can hold a value of any type: a 64-bit integer keeps every digit, a REAL shows its shortest exact text, a BLOB shows as bytes, and a TEXT over 1 MiB is cut. A column's type in the header is its declared type.
  - Completion offers the file's tables, and the columns of the table a draft browses. The date helper writes SQLite's date text.
- **All rows** of the result's export runs the query again without its own LIMIT and OFFSET, as §21.7 says. A LIMIT inside brackets stays.

## 22.4 Writes and grid edits

- A write (INSERT, UPDATE, DELETE, or a statement that changes the tables) runs in its own transaction. An error SQLite gives rolls the write back. A write that a Stop ended after it was sent says that its outcome is unknown.
- The review of §21.8 asks first for a write that changes every row, including a WHERE that compares a column with itself, for DROP, DROP COLUMN and VACUUM, and for every write on a write-protected connection. A read-only connection refuses every write.
- **Grid edits.** A result of one table can be edited when it names its rows by the primary key or by `rowid`. SQLite keeps no row version, so Monghoul reads each row in full and checks it again before it writes. A row that another program changed, or a table whose columns changed, stops the whole batch, and nothing is written. Every change of a batch is applied in one transaction. A change to DEFAULT is refused, because SQLite sets a default only in a new row.
  - A column declared `DATE`, `DATETIME` or `TIMESTAMP`, in any case, opens the calendar of §21.9 in the cell and in Add row. It writes SQLite's date text, `YYYY-MM-DD` or `YYYY-MM-DD HH:MM:SS`, and a value with a `T` or a `Z` keeps them. A value the calendar cannot read, such as a number or a text with another offset, opens it on today and stays as typed until a day is picked. `TIME` has no calendar.
  - A column whose declared type has BOOL in it, in any case, offers true and false, which write 1 and 0. A cell that holds another value, such as `yes` or 2, edits as text and keeps it.

## 22.5 Import, export, Generate Data, Schema and the Database Map

- **Export.** Export Table writes a table or a view, and Export Database writes one file per table into a folder, and its progress names the connection. A value is written whole: a 64-bit integer keeps every digit, and a BLOB is written as bytes, as `\x` and its hex in CSV and Excel. A TEXT that is not valid UTF-8 shows the replacement character, and the export says how many values hold it. The WHERE condition is in SQLite's SQL and may not hold a parameter. For CSV, Escape Formulas puts a `'` before text a spreadsheet would run.
- **Import into Table.** The modes are Insert, Upsert on primary key, and Clear table, then insert. Each batch of 500 rows is one transaction, so a refused row writes nothing of its batch and keeps the batches before it.
  - Upsert is off for a table with no declared primary key and for a virtual table. Clear table, then insert is off when the clear would delete or change rows of other tables: a foreign key with ON DELETE CASCADE, SET NULL or SET DEFAULT names the table, and its table has rows.
  - A column takes the file's text, and its declared type decides how SQLite stores it. A BLOB column, and a column with no type or the type ANY, takes an exported BLOB (`\x` and its hex, or the bytes object of a JSON export) as bytes. A BOOLEAN column takes true and false as 1 and 0. A generated column takes no value, and an `INTEGER PRIMARY KEY` may stay out of the map, because SQLite gives a new row its number.
- **Generate Data.** A column's generator follows its declared type: a BOOLEAN gets 0 or 1, a DATE and a DATETIME SQLite's date text, a JSON column JSON. A BLOB column is not generated. Count up, Parent row and unique values work as §21.5 says.
- **Schema.** A table larger than the sample is sampled at random from the whole table, and the window shows its row count. A smaller table is read whole, and a view is read from its first rows.
- **Database Map.** Database Map on the connection opens the map of §9.6. A declared foreign key is a Verified line, and the other lines come from the column names. SQLite has unique keys, so a Scan can make a Likely line Verified. The one finding is a foreign key that no index leads with, with Open CREATE INDEX. A view over a dropped table shows with no columns, and the rest of the map is whole. A foreign key to a view or to a column the parent table does not have is a gap, not a line. The status line counts the tables, the views and the foreign keys.
  - A result's cells link to the rows the map's lines point to, as in PostgreSQL and ClickHouse: the link shows the parent row beside the value, and Open and Find references write a SQLite draft that runs nothing. SQLite names no table for a result column, so only a plain read of one table links, such as Browse or `SELECT * FROM orders WHERE ...`. A join, a group, an alias, an expression column, or a table or column named in another case than the file's gets no link.

## 22.6 AI assistants and logs

- An assistant reaches a SQLite connection as §21.13 says. It can list and describe the file's objects, open and edit drafts, run statements and use the SQLite map tools. The database is always `main`.
- An assistant never sees the file's path. A statement that would read it, such as `PRAGMA database_list`, is refused, also when the user edits the assistant's statement in a review. A result that holds the path, such as the rows of a view that selects it, shows `<file>` in its place to the assistant.
- An operation-log entry and an AI Activity row name the connection, never the file's path.
