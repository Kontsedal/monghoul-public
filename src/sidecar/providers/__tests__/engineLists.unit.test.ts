import { describe, expect, it } from 'bun:test';
import { readSources, sampleSource } from '@tests/helpers/sourceCode';

/**
 * The engine list audit. A list of engines that names two of the three SQL engines and not Redis
 * is easy to forget when an engine joins. This test finds every source file that does so, as a
 * quoted ID or as a `*_PROVIDER_ID` constant, so each such list is a decision:
 *
 * - `sql`: the file is the SQL engines' own, and Redis takes its own path (a reason says why).
 * - `joins`: Redis joins the list with the named feature, and the entry goes then.
 *
 * A new file with such a list fails until it is listed. A listed file that names Redis now, or no
 * longer names the two, fails too, so the list stays true.
 */

/** A file's verdict: the SQL engines' own, or the Redis feature that joins it. */
type Verdict = { sql: string } | { joins: string };

const SQL_OWN = 'a SQL engine module; Redis has no SQL text, statements or tables';
const SQL_TAB = "the SQL query tab's own part; the Redis tab is its own";
const SQL_TRANSFER = 'SQL table transfer; Redis export and import are their own routes';
const SQL_DIALECT = "a SQL dialect's text rule; SQLite reads with PostgreSQL's dialect";
const SQL_TABLE_DIALOGS =
  'the SQL table dialogs (2.1.0): tables, columns and indexes; Redis has none';
const TREE_SELECT =
  "the connection form's tree select: only MongoDB, PostgreSQL and ClickHouse have a database filter";

const AUDIT: Record<string, Verdict> = {
  'src/sidecar/workspace/uiState/treeVisibility.ts': {
    sql: "the tree's Hide and Show Again: only PostgreSQL and ClickHouse have a database filter"
  },
  'src/sidecar/providers/catalog/providerCatalogLog.ts': {
    sql: 'the native target of a SQL locator; a Redis or SQLite catalog row has no native target'
  },
  'src/sidecar/dataTransfer/export/sqlQueryExportRoute.ts': { sql: SQL_TRANSFER },
  'src/sidecar/dataTransfer/export/sqlResultExport.ts': {
    sql: "a SQL draft's result export; a Redis console's has its own route, redisResultExport.ts"
  },
  'src/sidecar/dataTransfer/export/sqlTableExport.ts': { sql: SQL_TRANSFER },
  'src/sidecar/dataTransfer/generate/sqlTableGenerateRouter.ts': {
    sql: 'Generate Data writes SQL rows'
  },
  'src/sidecar/dataTransfer/import/sqlTableImportRouter.ts': { sql: SQL_TRANSFER },
  'src/sidecar/mcp/activity/mcpArgsSummary.ts': {
    sql: 'the command arm is generic by isCommandProviderId; Redis takes it too'
  },
  'src/sidecar/providers/catalog/providerCatalogDdl.ts': { sql: 'the DDL text of a SQL object' },
  'src/sidecar/providers/catalog/providerCatalogPins.ts': {
    sql: "pin and unpin by ID; Redis's redisPin is in providerCatalogRedis.ts, and listPins joins its pins by method"
  },
  'src/sidecar/providers/sql/run/sqlProviderTable.ts': { sql: SQL_OWN },
  'src/sidecar/query/actions/providerMutations.ts': {
    sql: 'SQL grid writes; Redis writes are the console and the inspector'
  },
  'src/renderer/features/modals/collection/renameCollectionModal/index.tsx': {
    joins: 'Rename key'
  },
  'src/renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.treeOptions.tsx': {
    sql: "a SQL form's tree options"
  },
  'src/renderer/features/modals/system/connectionModal/sql/sqlForm.tree.ts': {
    sql: TREE_SELECT
  },
  'src/renderer/features/modals/system/connectionModal/treeFilter/treeFilter.rows.ts': {
    sql: TREE_SELECT
  },
  'src/renderer/features/modals/system/connectionModal/treeFilter/treeFilter.sources.ts': {
    sql: TREE_SELECT
  },
  'src/renderer/features/databaseMap/databaseMap.view.tsx': {
    sql: 'the Database Map draws SQL tables and their keys; Redis has no relations'
  },
  'src/renderer/features/databaseMap/inspector/inspectorScan.tsx': {
    sql: 'Redis has no Database Map'
  },
  'src/renderer/editor/sql/sqlCompletionProvider.ts': { sql: SQL_DIALECT },
  'src/renderer/editor/sql/sqlEditor.tsx': { sql: SQL_DIALECT },
  'src/renderer/editor/sql/sqlFilterEdit.ts': { sql: SQL_DIALECT },
  'src/renderer/editor/sql/functions/sqlFunctions.ts': { sql: SQL_DIALECT },
  'src/renderer/editor/sql/sqlHoverProvider.ts': { sql: SQL_DIALECT },
  'src/renderer/editor/sql/sqlSuggest.ts': { sql: SQL_DIALECT },
  'src/renderer/editor/sql/sqlValueContext.ts': { sql: SQL_DIALECT },
  'src/renderer/editor/sql/sqlWriteSuggest.ts': { sql: SQL_DIALECT },
  'src/renderer/features/commandPalette/commandPalette.actions.ts': {
    sql: "a SQL object's Copy by its engine's quoting; a Redis row copies by its own fields"
  },
  'src/renderer/features/commandPalette/commandPalette.messages.ts': {
    sql: "the coverage of the SQL engines' cached objects; Redis's palette rows have no coverage"
  },
  'src/renderer/features/modals/collection/renameCollectionModal/renameCollectionModal.controller.ts':
    { joins: 'Rename key' },
  'src/renderer/workspace/providers/sql/sqlTreeActions.ts': {
    sql: "the SQL tree's actions; the Redis tree has its own rows"
  },
  'src/renderer/data/queries/sqlSchemaMemory.ts': { sql: SQL_OWN },
  'src/renderer/features/sidebar/providerTrees/sidebar.sqlRelationRows.ts': {
    sql: 'the rows of a SQL relation; a Redis key has no columns'
  },
  'src/renderer/features/sqlQuery/parameters/parameterInputs.ts': { sql: SQL_TAB },
  'src/renderer/features/sqlQuery/edit/providerMutationDraft.ts': { sql: SQL_TAB },
  'src/renderer/features/sqlQuery/providerQuery.completionColumns.ts': {
    sql: SQL_TAB
  },
  'src/shared/activity.ts': {
    sql: 'the native target arms of the engines that log a locator; SQLite and Redis log a saved-profile target'
  },
  'src/shared/providers/monitor/monitorWire.ts': {
    sql: "the SQL engines' monitor wire; Redis's is in monitorWireRedis.ts"
  },
  'src/renderer/features/modals/collection/createIndexModal/createIndexModal.sql.bridge.ts': {
    sql: SQL_TABLE_DIALOGS
  },
  'src/renderer/features/modals/sql/addColumnModal/index.tsx': { sql: SQL_TABLE_DIALOGS },
  'src/renderer/features/modals/sql/createTableModal/createTableModal.view.tsx': {
    sql: SQL_TABLE_DIALOGS
  },
  'src/renderer/features/modals/collection/createIndexModal/createIndexModal.sql.ts': {
    sql: SQL_TABLE_DIALOGS
  },
  'src/renderer/features/modals/sql/addColumnModal/addColumnModal.controller.ts': {
    sql: SQL_TABLE_DIALOGS
  },
  'src/renderer/features/modals/sql/columnEditor/columnEditor.ts': { sql: SQL_TABLE_DIALOGS },
  'src/renderer/features/modals/sql/createTableModal/createTableModal.controller.ts': {
    sql: SQL_TABLE_DIALOGS
  },
  'src/renderer/features/modals/sql/createTableModal/createTableModal.reveal.ts': {
    sql: SQL_TABLE_DIALOGS
  },
  'src/renderer/features/modals/sql/tableFacts.ts': { sql: SQL_TABLE_DIALOGS },
  'src/renderer/features/sidebar/menu/sidebar.tableDesignRows.ts': { sql: SQL_TABLE_DIALOGS },
  'src/renderer/stories/sqlTableDialogs.stories.tsx': { sql: SQL_TABLE_DIALOGS },
  'src/shared/providers/sql/tableDesign/copyStatements.ts': { sql: SQL_TABLE_DIALOGS },
  'src/sidecar/query/actions/providerDesignActions.ts': { sql: SQL_TABLE_DIALOGS },
  'src/sidecar/query/actions/tableDesignSchema.ts': { sql: SQL_TABLE_DIALOGS },
  'src/renderer/workspace/providers/sql/sqlDesignActions.ts': { sql: SQL_TABLE_DIALOGS },
  'src/renderer/features/sidebar/menu/sidebar.tableDesignMenu.ts': { sql: SQL_TABLE_DIALOGS },
  'src/shared/providers/sql/tableDesign/fragments.ts': { sql: SQL_TABLE_DIALOGS },
  'src/shared/providers/sql/tableDesign/tableDesign.ts': { sql: SQL_TABLE_DIALOGS },
  'src/shared/providers/sql/tableDesign/tableDesign.types.ts': { sql: SQL_TABLE_DIALOGS },
  'src/shared/providers/sql/formatSql.ts': { sql: SQL_DIALECT },
  'src/shared/providers/sql/sqlParameters.ts': { sql: SQL_OWN },
  'src/shared/providers/sql/sqlTokens.ts': { sql: SQL_DIALECT },
  'src/sidecar/mcp/tools/databaseMapDialects.ts': { sql: 'Redis has no Database Map' },
  'src/sidecar/providers/sql/run/sqlParameterSchema.ts': { sql: SQL_OWN },
  'src/sidecar/providers/sql/run/sqlRequestSchema.ts': { sql: SQL_OWN },
  'src/sidecar/providers/sql/run/sqlResultCodecs.ts': { sql: SQL_OWN },
  'src/sidecar/providers/sql/transfer/sqlTableEntry.ts': { sql: SQL_OWN },
  'src/sidecar/providers/sql/transfer/sqlTableWriter.ts': { sql: SQL_OWN },
  'src/sidecar/providers/sql/writes/sqlWriteEffects.ts': { sql: SQL_OWN },
  'src/renderer/features/modals/dataTransfer/components/mongodbExportOptions/index.tsx': {
    sql: 'the export options of a SQL table'
  },
  'src/renderer/features/modals/collection/schemaModal/schemaModal.types.ts': {
    sql: 'Schema samples a table; Redis has no schema'
  },
  'src/renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.types.ts':
    {
      sql: SQL_TRANSFER
    },
  'src/renderer/features/modals/dataTransfer/exportDatabaseModal/exportDatabaseModal.types.ts': {
    joins: 'Export keys'
  },
  'src/renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.sql.ts': {
    sql: 'Generate Data writes SQL rows'
  },
  'src/renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.types.ts': {
    sql: 'Generate Data writes SQL rows'
  },
  'src/renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.sql.ts':
    { sql: SQL_TRANSFER },
  // The SQL part's engines; the Redis part is its own `redis` prop.
  'src/renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.types.ts':
    { sql: SQL_TRANSFER },
  'src/renderer/workspace/modals/modalProps.ts': {
    sql: 'the details windows of SQL objects take a SQL locator; the edit profile is a view union with no ID'
  },
  'src/renderer/features/modals/system/logsModal/logsModal.actions.ts': {
    sql: 'Open as draft of a SQL row; a Redis row takes isCommandProvider'
  },
  'src/renderer/workspace/providers/sql/sqlClientAdapters.ts': { sql: SQL_TAB },
  // The Explain menu: PostgreSQL's options and ClickHouse's kinds; SQLite and Redis have none.
  'src/renderer/workspace/providers/sql/sqlExplainMenu.ts': { sql: SQL_TAB },
  // `query_explain`'s answer of a SQL plan; the tool refuses Redis with its words.
  'src/sidecar/mcp/answers/explainAnswer.ts': { sql: 'Redis has no query plan' },
  // Connect for a SQL root; Redis's root connects through its own pool.
  'src/sidecar/providers/sql/profile/sqlConnect.ts': {
    sql: "SQL roots connect here; Redis's root connects through redis/client/redisConnect.ts"
  },
  // The hover cards name the three SQL engines.
  // Redis's card has its own arm (`redisPreviewData`).
  'src/renderer/features/sidebar/providerTrees/sidebar.listActions.ts': {
    sql: "the SQL engines' hover reads by provider ID; Redis's card is its tree's own arm"
  },
  'src/renderer/features/sidebar/providerTrees/sidebar.sqlRelation.ts': {
    sql: 'a SQL relation in the tree'
  },
  'src/renderer/workspace/tabStrip/sqlRevealTarget.ts': { sql: SQL_TAB },
  'src/renderer/features/databaseMap/databaseMap.sql.ts': {
    sql: 'Redis has no Database Map'
  },
  'src/renderer/features/sqlQuery/providerQuery.completion.ts': { sql: SQL_TAB },
  'src/renderer/features/sqlQuery/menus/providerQuery.filterPlan.ts': { sql: SQL_TAB },
  'src/renderer/features/sqlQuery/parameters/providerQuery.parameters.ts': { sql: SQL_TAB },
  'src/renderer/features/sqlQuery/providerQuery.references.ts': { sql: SQL_TAB },
  'src/renderer/features/sqlQuery/providerQuery.target.ts': { sql: SQL_TAB },
  'src/renderer/features/mongodbQuery/queryToolbar/dateHelper.dialects.ts': {
    sql: "SQL's date text; Redis has no date type"
  },
  'src/renderer/results/views/explainView/planModel/planFormat.ts': {
    sql: 'Redis has no query plan'
  },
  'src/shared/providers/plan/planDetail.ts': { sql: 'Redis has no query plan' },
  'src/shared/providers/plan/planModel.ts': { sql: 'Redis has no query plan' },
  'src/shared/providers/sql/sqlFilterLiteral.ts': { sql: SQL_OWN },
  'src/shared/providers/sql/sqlGenerate.ts': { sql: SQL_OWN },
  'src/shared/providers/sql/sqlProfile.ts': { sql: SQL_OWN },
  'src/shared/providers/sql/sqlRequest.ts': { sql: SQL_OWN },
  'src/shared/providers/sql/sqlTableStatements.ts': { sql: SQL_OWN }
};

/** Each SQL engine as a quoted ID and as its constant. */
const SQL_ENGINE_NAMES = [
  ["'postgresql'", 'POSTGRESQL_PROVIDER_ID'],
  ["'clickhouse'", 'CLICKHOUSE_PROVIDER_ID'],
  ["'sqlite'", 'SQLITE_PROVIDER_ID']
] as const;

/** Whether a file names two of the SQL engines, by ID or by constant, and not Redis. */
function listsSqlEnginesOnly(text: string): boolean {
  if (text.includes("'redis'") || text.includes('REDIS_PROVIDER_ID')) return false;
  const named = SQL_ENGINE_NAMES.filter(
    ([id, constant]) => text.includes(id) || text.includes(constant)
  );
  return named.length >= 2;
}

/** The paths of `files` that list the SQL engines and not Redis, and have no verdict. */
function unlisted(files: Record<string, string>, audit: Record<string, Verdict>): string[] {
  return Object.entries(files)
    .filter(([file, text]) => listsSqlEnginesOnly(text) && !(file in audit))
    .map(([file]) => file);
}

describe('the engine list audit', () => {
  // The code with its comments blanked: a comment that names Redis does not pass a file.
  const texts = Object.fromEntries(readSources('src').map((file) => [file.name, file.code]));
  const found = Object.keys(texts).filter((file) => listsSqlEnginesOnly(texts[file] as string));

  it('every file that lists the SQL engines and not Redis has a verdict', () => {
    expect(unlisted(texts, AUDIT)).toEqual([]);
  });

  it('no verdict is stale: each listed file still names the SQL engines and not Redis', () => {
    expect(Object.keys(AUDIT).filter((file) => !found.includes(file))).toEqual([]);
  });

  it('each verdict names the Redis feature that joins it, or why the file stays SQL', () => {
    // When Redis joins, the file names Redis, and the case above asks for its entry to go.
    for (const verdict of Object.values(AUDIT)) {
      if ('joins' in verdict) expect(verdict.joins.length).toBeGreaterThan(3);
      else expect(verdict.sql.length).toBeGreaterThan(10);
    }
  });
});

describe('the audit finds a planted list', () => {
  const planted = "export const ENGINES = ['postgresql', 'clickhouse', 'sqlite'];";

  it('names a new file that lists the SQL engines and not Redis', () => {
    expect(unlisted({ 'src/planted.ts': planted }, {})).toEqual(['src/planted.ts']);
  });

  it('names a list of two SQL engines, and a list by constant', () => {
    expect(unlisted({ 'src/a.ts': "if (id === 'clickhouse' || id === 'sqlite') {}" }, {})).toEqual([
      'src/a.ts'
    ]);
    const constants = 'const ids = [POSTGRESQL_PROVIDER_ID, SQLITE_PROVIDER_ID];';
    expect(unlisted({ 'src/b.ts': constants }, {})).toEqual(['src/b.ts']);
    expect(unlisted({ 'src/c.ts': `${constants} REDIS_PROVIDER_ID` }, {})).toEqual([]);
    expect(unlisted({ 'src/d.ts': "if (id === 'sqlite') {}" }, {})).toEqual([]);
  });

  it('passes the file once it names Redis, or once it has a verdict', () => {
    const withRedis = planted.replace("'sqlite'", "'sqlite', 'redis'");
    expect(unlisted({ 'src/planted.ts': withRedis }, {})).toEqual([]);
    expect(unlisted({ 'src/planted.ts': planted }, { 'src/planted.ts': { sql: SQL_OWN } })).toEqual(
      []
    );
  });

  it('reads the code: a Redis named in a comment does not pass the file', () => {
    const commented = sampleSource('src/e.ts', `${planted}\n// 'redis' joins later`).code;
    expect(unlisted({ 'src/e.ts': commented }, {})).toEqual(['src/e.ts']);
  });

  it('every verdict names a file under src/', () => {
    expect(Object.keys(AUDIT).filter((file) => !file.startsWith('src/'))).toEqual([]);
  });
});
