---
title: The PostgreSQL parser adapter, the statement allowlist and the PostgreSQL harness (src/sidecar/providers/postgresql/)
type: module
covers:
  - src/sidecar/providers/postgresql/statements/postgresqlParser.ts @13b4cad6fcfd
  - src/sidecar/providers/postgresql/statements/postgresqlClassify.ts @c1f0cb2706a2
  - src/sidecar/providers/postgresql/statements/postgresqlAnalysis.ts @b6010e74f5e0
  - src/shared/providers/sql/sqlAnalysis.ts @169083044072
  - src/sidecar/providers/sql/run/sqlSelection.ts @19f7c802d93c
  - src/shared/providers/postgresql/postgresqlAnalysis.ts @d9e2c2b0432c
  - src/sidecar/query/providerTabs/providerTabs.ts @4bbf81165bdf
  - scripts/harness/postgresql/harness.ts @a461a3d60637
  - tests/rules/acquisitionAudit.unit.test.ts @36108ae338f8
  - src/shared/providers/sql/statementPick.ts @02379dda444a
edges:
  - {type: related, target: providers.md}
  - {type: related, target: ../decisions/dependency-overrides.md}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/statements/__tests__/postgresqlParser.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/statements/__tests__/postgresqlClassify.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/statements/__tests__/postgresqlAnalysis.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/run/postgresqlCommandsRoute.integration.test.ts}
  - {type: tested-by, target: ../../tests/rules/acquisitionAudit.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The PostgreSQL parser adapter and the PostgreSQL harness

This page covers the PostgreSQL parser (`pgsql-parser` on a patched `libpg-query` WASM), the
statement allowlist that classifies each statement, and the analysis that the editor shows. The
parser never connects to a database. The PostgreSQL harness proves the embedded WASM in a packaged binary.

The trap: the parser gives UTF-8 byte offsets, the code point index of an error and the editor's
UTF-16 offsets as three different units. Mix them and a mark lands on the wrong character.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/postgresql/statements/postgresqlParser.ts` | The loader, `parsePostgresStatements`, the offset conversion and the failure error. |
| `src/sidecar/providers/postgresql/statements/postgresqlClassify.ts` | `classifyStatement`, `destructiveReasons` and `versionRefusal`: the allowlist. |
| `src/sidecar/providers/postgresql/statements/postgresqlAnalysis.ts` | `analyzePostgresqlSql`, `selectPostgresqlStatement` and `selectPostgresqlScript`. |
| `src/shared/providers/postgresql/postgresqlAnalysis.ts` | PostgreSQL's reason codes, the refusal texts and `PARSER_LOADED_MESSAGE`. |
| `src/shared/providers/sql/sqlAnalysis.ts` | `SqlAnalysis`: the shape every SQL engine answers. |
| `src/shared/providers/sql/statementPick.ts` | `statementUnderCaret` and `semicolonText`: the statement a run takes. |
| `src/sidecar/providers/sql/run/sqlSelection.ts` | `sqlSourceHash`, and the re-export of `statementUnderCaret`. |
| `src/sidecar/query/providerTabs/providerTabs.ts` | The route `analyzeSql`. |
| `scripts/harness/postgresql/harness.ts` | The harness that a packaged binary runs. |
| `tests/rules/acquisitionAudit.unit.test.ts` | The import rules for the PostgreSQL packages. |

## The packages and the patch

`package.json` pins `pgsql-parser` 18.4.10 and `libpg-query` 18.3.0 in `dependencies`, both exact.
`patchedDependencies` names `patches/libpg-query@18.3.0.patch`.

The stock glue of `libpg-query` starts the WASM when the package loads, and it reads the WASM from
`__dirname`. In a `bun build --compile` binary, `__dirname` is a path on the build machine, so the
stock load fails anywhere else. The patch changes `wasm/index.cjs` and `wasm/index.js`: it
deletes the one `instantiate();` call at import, so nothing loads until the first `loadModule` or
parse.

`libpg-query` 18.3 takes the WASM through `loadModule({ wasm })`, as bytes or as a compiled
module. It keeps the compiled module and builds every instance from it, a replacement too. The glue
replaces an instance after a call that throws out of the WASM, such as a stack overflow or an out of
memory.

## The loader

`postgresqlParser.ts` embeds the WASM with a `type: 'file'` import. `loadPostgresParser` reads
those bytes, imports `pgsql-parser` with a dynamic `import()`, and calls `loadModule({ wasm })`
with them. The glue compiles the bytes and starts an instance at once, so bytes that do not compile
and a module that does not start both reject `loadModule`. The report's `fromBytes` turns true after
that call. A test gives the real parser a valid module with no exports and sees the load fail,
which proves that the glue never falls back to its own file.

The sidecar does not load the parser at start. The first call to `loadPostgresParser` loads it, and
every later call shares that one promise. `createParserLoader(parts)` builds the same loader from
other parts, and a test uses it to reach the failure paths.

A failed load stays failed for the process. Every later call answers `PostgresParserUnavailableError`
with code `PROVIDER_UNAVAILABLE`. The cause is the binary, a missing or broken asset, so a retry
fails the same way. The patched glue also keeps its rejected promise. The message names the class
of the cause and no path. MongoDB stays usable.

## Offsets

The parser gives `stmt_location` and `stmt_len` as UTF-8 byte offsets. A syntax error gives
`cursorPosition` as a 0-based code point index. The editor uses UTF-16 offsets.

- `parsePostgresStatements` returns `byteStart`, `byteEnd`, `startUtf16` and `endUtf16`.
- `codePointToUtf16` converts the error position, and a surrogate pair counts as two units.
- The range is half open, and the `;` is outside it.
- An empty source answers no statement without a parse.
- Two kinds of text are refused before the parser sees them, each at its place. One is a NUL
  character, which would end the parser's C string early. The other is an unpaired surrogate, which
  has no UTF-8 form.

The parser's C code calls itself once for each level of the tree, on the engine's native stack. So
its depth limit depends on the platform: about 5 700 terms of `1+1+...` on macOS arm64. A deeper
statement answers `TOO_DEEP_MESSAGE` with no position, and the parser stays usable after it.
`libpg-query` 18.3 wraps the engine's `RangeError` in a `SqlError` "stack depth limit exceeded"
whose `cause` is the `RangeError`, and `isStackOverflow` reads both forms.

## The statement allowlist

`classifyStatement` reads the AST facts and answers the command tag, the class (`read`, `dml`, `ddl`
or `unsupported`), a reason code for a refusal, and `requiresDestructiveReview`.

- A row lock, an `INTO` or a data-modifying statement counts at any depth. A write in a CTE makes
  the whole request `dml`, and a lock in a subquery refuses it.
- EXPLAIN of an allowed read or write is a `read`, because it plans and runs nothing.
- An `analyze` option of EXPLAIN runs the statement, so it is allowed only over a read SELECT. Over
  any other statement it is refused as `explain-analyze`, whatever the option's value.
- A node the allowlist does not name is refused as `unlisted-ddl` or `unlisted-statement`.
- DDL that names the temporary schema (`pg_temp`, `pg_temp_<n>`) is refused, because it makes or
  changes a temporary object. A quoted `"PG_TEMP"` is an ordinary schema.
- CREATE TABLE takes column definitions and constraints only. LIKE, WITH options, a tablespace, an
  access method and ON COMMIT are refused.
- The walk over the tree keeps its own stack, so a statement thousands of levels deep cannot
  overflow the call stack.

SET and RESET of a safe list of settings are reads with a `session` fact. DO and CALL are `dml`
writes with the review reason `opaque-code`. The plan decides where each may run.
[postgresql-scripts](postgresql-scripts.md) has the list and the rules.

### The destructive flag

These set `requiresDestructiveReview`, which the write review reads:

- DROP, TRUNCATE, and an UPDATE or DELETE with no WHERE.
- The CASCADE drop behavior, and a foreign key's ON DELETE or ON UPDATE CASCADE.
- DROP COLUMN and ALTER COLUMN TYPE (`LOSSY_ALTER`), and DISABLE TRIGGER.
- A MERGE with a DELETE action or `NOT MATCHED BY SOURCE`. The second form has a PostgreSQL 17 gate.
- DO and CALL, and the forms in the next section that have a review reason.

`destructiveReasons` names each reason once, for the confirm (`PostgresqlDestructiveReason`).

### The commands allowed in a transaction

The allowlist runs routine development in a write's transaction:

- CREATE and ALTER SEQUENCE (persistent only), CREATE TYPE of an enum or a composite, and ALTER TYPE
  of an enum. Also CREATE DOMAIN, CREATE FUNCTION and PROCEDURE, CREATE TRIGGER and CREATE RULE.
- CREATE TABLE AS and CREATE MATERIALIZED VIEW of a persistent relation (`createTableAsClass`: the
  query is checked as a read's).
- CREATE VIEW (not temporary, no options) and CREATE OR REPLACE VIEW. ALTER VIEW, ALTER MATERIALIZED
  VIEW and ALTER SCHEMA with RENAME TO. A view's column rename stays refused.
- DROP of these objects, COMMENT on them (a rule's is refused), and RENAME of an index, a sequence,
  a type, a domain, a routine and a trigger.
- These ALTER TABLE actions too: statistics, identity, a constraint's timing, and a named trigger on
  or off.
- The maintenance that a transaction block allows (`maintenanceClass`): ANALYZE, REINDEX of one
  table or index, REFRESH MATERIALIZED VIEW and CLUSTER of one table.

These review reasons belong to these forms: `or-replace` for a view, a routine or a trigger,
`sequence-restart`, `refresh`, `rewrite` for CLUSTER, and `rule`. A rule gives `rule` only, replaced or
not, because the walk gives one reason per node.

The plan keeps a routine, a trigger and a rule to the user's own draft (`ROUTINE_NODES` in
`contextRefusal`, `ROUTINE_NOT_HERE_TEXT`), as it keeps DO and CALL. An assistant and a run on open
never make code that runs later. The function body is not parsed.
`postgresqlCommandsRoute.integration.test.ts` runs each form on PostgreSQL 18.

### The commands outside a transaction

The forms that a transaction block refuses are allowed with the fact `noTransaction`
(`outsideTransaction`): VACUUM, REINDEX ... CONCURRENTLY, REINDEX SCHEMA, REFRESH ... CONCURRENTLY,
CREATE INDEX CONCURRENTLY and DROP INDEX CONCURRENTLY. VACUUM FULL gives `rewrite` (`vacuumFull`
reads the `full` option and its value). A REINDEX of a database or its system catalogs and a CLUSTER
of every table stay refused as `maintenance`. [postgresql-writes](postgresql-writes.md) has the
runner for these forms and where the plan lets them run.

### The version gate

`versionRefusal(statement, serverVersion)` names the first form the server cannot run: MERGE inside
WITH, MERGE ... RETURNING and WHEN NOT MATCHED BY SOURCE need 17, and RETURNING WITH (OLD | NEW AS
...) needs 18. It also names an EXPLAIN option the server is too old for
(`postgresqlExplainVersionRefusal`). The analysis has no connection, so it applies no gate. The
executor gives the read a gate over the parsed statement for every class, because EXPLAIN of a gated
write is a read. The read asks the gate with the server's version after its session begins
([postgresql-runs](postgresql-runs.md)).

## The analysis and the statement a run takes

`analyzePostgresqlSql` answers the source hash (SHA-256 of the UTF-8 text), the statements and parse
errors of the whole text, and the statement a run takes. `selectPostgresqlStatement` gives the same
statement with its AST, for the execute route.

- A non-empty selection parses alone, so an error elsewhere does not stop it. Its ranges move back
  to buffer offsets, the byte ranges too.
- A selection must hold one statement. None is `EMPTY_QUERY` and two are `MULTIPLE_STATEMENTS`.
- With no selection, the caret takes the statement it is in, up to one place after its `;`, else the
  next statement, else the previous one.
- A parse error is one diagnostic from its position to the end of its line. The mark holds no line
  break and never half of a surrogate pair. An error at the end of a line or of the input marks the
  character before it, and a selection's mark stays inside the selection.
- A syntax error at a statement word (SELECT, INSERT, ...) that starts its line, after code with no
  `;`, adds `MISSING_SEMICOLON_HINT` (`explainedMessage`), because two statements with no semicolon
  parse as one. The hint stays only when the text before that word parses alone. Its message can
  quote the source, so it goes to the editor and never to a log.
- The first parse of the process logs `The PostgreSQL parser loaded` with `fromBytes`, which the
  packaged smoke reads.

`SqlAnalysis` is every SQL engine's shape. A reason code is the engine's own text, and PostgreSQL's
codes stay in its shared file. The source hash and the caret's rule are `sqlSourceHash` and
`statementUnderCaret`, which ClickHouse's tokenizer uses too (see [clickhouse](clickhouse.md) "The
statements"). The rule lives in `shared/providers/sql/statementPick.ts`, so the editor marks the
statement a run takes by the same rule. It reads the text by offset (`PickText`), and the editor
passes only the semicolons after its statements (`semicolonText`).

`selectPostgresqlScript` gives every statement of the selection, else of the whole text, with its
AST, for Run script ([postgresql-scripts](postgresql-scripts.md)). A parse error refuses the
script, and no statement is `EMPTY_QUERY`.

`providerTabs.analyzeSql` serves the analysis through the SQL provider table (the adapter's
`analysis`), so the route file imports no adapter. It is a mutation that writes nothing, because a query
puts its input in the URL. The sidecar refuses a URL over about 16 KiB, so the text goes in the
body. Its `providerId` names the engine, and it needs no profile. A parser that did not load answers
`PRECONDITION_FAILED` with the bounded message.

## The import rules

`tests/rules/acquisitionAudit.unit.test.ts` checks these rules:

- The adapters are the files of `providers/postgresql/` outside its `contract/` folder. Only they
  import a PostgreSQL package, and only `postgresqlParser.ts` imports `pgsql-parser` or
  `libpg-query`.
- The walk of every value import, re-export, dynamic import and `require` from `workerEntry.ts`
  reaches neither an adapter nor a PostgreSQL package. Nothing the worker entry reaches may import
  them.
- The walk from the sidecar's `src/sidecar/index.ts` reaches `pg`, `pg-cursor`, `pgsql-parser` and
  the WASM. The only files outside the adapters that import an adapter are
  `providers/connectionTestLog.ts` and `providers/providerRuntime.ts`.
- Both walks must resolve every local specifier.
- The PostgreSQL dependencies are the pinned set, each exact: `libpg-query`, `pg`, `pg-cursor` and
  `pgsql-parser`, and the two `@types` packages.

## The harness

`scripts/harness/postgresql/harness.ts` prints one JSON header line with the Bun version, the
platform, the package versions and the embedded WASM path. It then prints one `PASS`, `FAIL` or
`INFO` line per check, the parse checks and then the driver checks of
`scripts/harness/postgresql/driverChecks.ts`, and exits 1 on a failure. A packaged binary runs it
from a folder with no `node_modules`, which proves the embedded WASM outside the repository. The
embedded path is `B:/~BUN/root/libpg-query-<hash>.wasm` in a Windows binary and
`/$bunfs/root/libpg-query-<hash>.wasm` on Linux and macOS.

`knip.jsonc` names each engine's `scripts/harness/<engine>/harness.ts` as a production entry with
`!`, and adds `scripts/harness/{postgresql,clickhouse,redis}/**/*.ts` to the production project. In
production mode knip turns a plain entry pattern into an ignore pattern, so a plain `scripts/**`
pattern would hide the harnesses. The plain script patterns are `scripts/*.{ts,js,cjs,mjs}` and
`scripts/!(harness)/**/*.{ts,js,cjs,mjs}`, which leave `scripts/harness/` out. A new harness goes
into `scripts/harness/<engine>/` and gets its own entry line.

## How to change the common things

- **Allow a new statement.** Add its node to `classifyStatement`, set its class and its destructive
  or review reason, and add a case to `postgresqlClassify.unit.test.ts`. If the form needs a newer
  server, add it to `versionRefusal`. If the plan must limit the place, add it to `contextRefusal`.
- **Add a destructive reason.** Add the code to `PostgresqlDestructiveReason` and to
  `destructiveReasons`, and its label to `DESTRUCTIVE_REASON_LABELS`, which the confirm shows.
- **Bump `pgsql-parser` or `libpg-query`.** Change the exact pin in `package.json`, rewrite the
  patch file for the new version, update the pins in `acquisitionAudit.unit.test.ts`, and run the
  harness from a packaged binary.
- **Add a parse check to the harness.** Add one line to `scripts/harness/postgresql/harness.ts`. Its
  output holds the header and the check lines only, so it must not import `postgresqlAnalysis.ts`,
  which logs.

## Related

- [providers](providers.md): the provider registry
- [postgresql-scripts](postgresql-scripts.md): SET, DO and CALL, and Run script
- [postgresql-writes](postgresql-writes.md): the runner for commands outside a transaction
- [postgresql-runs](postgresql-runs.md): where the read applies the version gate
- [dependency-overrides](../decisions/dependency-overrides.md): the pins and the patch
