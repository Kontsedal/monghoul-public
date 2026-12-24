/**
 * `query_execute` for a MongoDB request: one setup per operation ID, a held review answered first,
 * then a review in a tab when write protection or AI Access asks for one, else a run in a tab or
 * headless with an MCP owner. A known ID is a retry and answers its own operation.
 */
import { effectiveDecision } from '@shared/mcp/mcpApprovals';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import type { ConnectionData } from '../../../connections/connectionsModel';
import { DESTRUCTIVE_COLLECTION_METHODS } from '../../../providers/mongodb/script/dbProxy/writeGuard';
import {
  type MongoRunRequest,
  mongoRunInput
} from '../../../providers/mongodb/script/mongoQueryExecutor';
import type { CoordinatedOutcome } from '../../../providers/run/queryRunCoordinator';
import { setMCPActivityContext, toolRunOwner } from '../../activity/mcpActivityContext';
import { codedError, rejectedAnswer } from '../../answers/operationAnswers';
import type { MCPToolResult } from '../../approval/approvalBroker';
import type { MCPRequestExtra } from '../../approval/approvalGate';
import type { MCPToolContext } from '../../mcpToolContext';
import { tierOf } from '../../toolInfo/toolTouches';
import { heldReviewAnswer, openQueryReview, type QueryReviewContext } from './queryReviews';
import { within } from './waits';

/**
 * Destructive driver methods the code appears to call, for the approval card. A text scan and not
 * a boundary: the human reading the query is the enforcement (see `writeGuard.ts`).
 */
function destructiveHintsFor(code: string): string[] | undefined {
  const found = [...DESTRUCTIVE_COLLECTION_METHODS].filter((method) =>
    code.includes(`.${method}(`)
  );
  return found.length > 0 ? found : undefined;
}

/**
 * An unreviewed assistant run: MCP sandbox and log origin, no bypass, this call's transport
 * generation.
 */
function unattendedRun(params: {
  operationId: string;
  connection: ConnectionData;
  database: string;
  text: string;
  resultLimit: number | undefined;
  extra: unknown;
  tabId: string | undefined;
}): MongoRunRequest {
  return {
    operationId: params.operationId,
    ...(params.tabId === undefined ? {} : { tabId: params.tabId }),
    connection: params.connection,
    database: params.database,
    text: params.text,
    ...(params.resultLimit === undefined ? {} : { resultLimit: params.resultLimit }),
    // The user owner is only for calls outside the MCP server, such as tests.
    owner: toolRunOwner((params.extra as MCPRequestExtra | undefined)?.sessionId),
    authorization: {
      kind: 'mcp',
      toolName: 'query_execute',
      scope: { connectionId: params.connection.id, database: params.database }
    },
    policy: { sandboxOrigin: 'mcp', logOrigin: 'mcp', bypassWriteProtection: false }
  };
}

/** What the tool's handler shares with this path. */
export interface MongoQueryContext {
  deps: Pick<
    MCPToolContext,
    'mcpSettings' | 'workspaceModel' | 'queryRunCoordinator' | 'writeProtection'
  >;
  exclusiveSetup(operationId: string): Promise<() => void>;
  operationAnswer(operationId: string, tabId?: string): Promise<MCPToolResult>;
  review: QueryReviewContext;
}

export interface MongoQueryCall {
  operationId: string;
  connectionId: string;
  /** The saved MongoDB connection the handler read. */
  connection: ConnectionData;
  database: string;
  /** The script, `request.text`. */
  code: string;
  resultLimit: number | undefined;
  mode: 'tab' | 'headless' | undefined;
  title: string | undefined;
  extra: unknown;
  /** The milliseconds left of the call's one deadline. */
  left(): number;
}

export async function executeMongoQuery(
  context: MongoQueryContext,
  call: MongoQueryCall
): Promise<MCPToolResult> {
  const { mcpSettings, workspaceModel, queryRunCoordinator, writeProtection } = context.deps;
  const { exclusiveSetup, operationAnswer, review: reviewContext } = context;
  const {
    operationId,
    connectionId,
    connection,
    database,
    code,
    resultLimit,
    mode: asked,
    title,
    extra,
    left
  } = call;
  try {
    queryRunCoordinator.checkClientId(operationId);
  } catch (error) {
    return rejectedAnswer(codedError(error), operationId);
  }

  // One setup per id at a time, released once queued or admitted, never across a wait.
  const release = await exclusiveSetup(operationId);
  try {
    // A known ID is a retry: it answers with its own operation and never opens a second tab.
    const known = queryRunCoordinator.registry.lookup(operationId).kind;
    const configRevision = connection.configRevision ?? 1;
    const submittedDigest = await writeConfirmationDigest({
      connectionId,
      configRevision,
      database,
      code
    });
    // A retry must repeat the reviewed code, target and result limit.
    const submission = `${submittedDigest}:${resultLimit ?? 'default'}`;
    const submitted = { operationId, submittedDigest, submission, extra, left, release };
    const held = await heldReviewAnswer(reviewContext, submitted);
    if (held !== undefined) return held;

    /*
     * Write protection forces `ask` (`mcpWriteProtectionGuard.ts`), whatever the database tier
     * says, and this tool never consults session trust.
     */
    const protection = await writeProtection.check('query_execute', {
      connectionId,
      dbName: database,
      code
    });
    const gated =
      protection !== null ||
      effectiveDecision(mcpSettings.get().toolPolicy, 'query_execute', tierOf('query_execute')) ===
        'ask';

    if (gated && known === 'unknown') {
      const destructiveHints = destructiveHintsFor(code);
      return openQueryReview(reviewContext, submitted, {
        connectionId,
        connectionName: connection.name,
        database,
        configRevision,
        args: { operationId, connectionId, dbName: database, code, title, resultLimit },
        risk: 'destructive',
        summary: `An AI assistant wants to run a query on ${connection.name} / ${database}.`,
        ...(destructiveHints ? { destructiveHints } : {}),
        ...(protection ? { writeProtection: protection } : {}),
        openTab: async () =>
          (
            await workspaceModel.addQueryTab({
              connectionId,
              dbName: database,
              code,
              title: title || 'MCP Query (Review)',
              // The claim runs the stored code, so the cap travels on the tab.
              ...(resultLimit === undefined ? {} : { mcpResultLimit: resultLimit }),
              source: 'mcp'
            })
          ).id
      });
    }

    /*
     * No review: run it in a tab or headless. Below the gate, so `headless` removes a tab and
     * never a decision. Withdrawing `fetch` is defence in depth (`sandboxGlobals.ts`).
     */
    const mode = asked ?? (mcpSettings.get().skipQueryTabs ? 'headless' : 'tab');
    let tabId: string | undefined;
    if (mode === 'tab' && known === 'unknown') {
      tabId = (
        await workspaceModel.addQueryTab({
          connectionId,
          dbName: database,
          code,
          title: title || 'MCP Query',
          // Stored so a later re-run of this tab keeps the cap it was created under.
          ...(resultLimit === undefined ? {} : { mcpResultLimit: resultLimit }),
          source: 'mcp'
        })
      ).id;
      setMCPActivityContext({ tabId });
    }

    // A known id answers its own run, or REQUEST_CONFLICT.
    const running = queryRunCoordinator.run(
      mongoRunInput(
        unattendedRun({
          operationId,
          connection,
          database,
          text: code,
          resultLimit,
          extra,
          tabId
        })
      )
    );
    let settled: CoordinatedOutcome | undefined;
    try {
      release();
      settled = await within(running, left());
    } catch (error) {
      return rejectedAnswer(codedError(error), operationId);
    }
    // The run goes on after the wait; its failure is its own outcome, never this call's.
    running.catch(() => {});
    if (settled?.state === 'completed' && settled.operationLogId !== undefined) {
      setMCPActivityContext({ operationLogId: settled.operationLogId });
    }
    return operationAnswer(operationId, tabId);
  } finally {
    release();
  }
}
