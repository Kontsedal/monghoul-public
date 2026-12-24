/**
 * One MCP tool call, from the wrapper `mcpServer.ts` puts around each handler: the block list, the
 * scope, the provider gate, write protection and the policy, then the approval card or the
 * handler, with one activity row either way.
 */
import { effectiveDecision, type MCPRiskClass } from '@shared/mcp/mcpApprovals';
import { type AttemptScope, withAttemptScope } from '../operations/attemptScope';
import { logger } from '../platform/logger';
import {
  ProviderCapabilityError,
  ProviderUnavailableError
} from '../providers/providerUnavailable';
import { getTelemetry, TelemetryEvents } from '../telemetry';
import { providerRefusal } from './access/mcpProviderGate';
import type { MCPScopeGuard } from './access/mcpScopeGuard';
import type { MCPSettingsManager } from './access/mcpSettings';
import { liftMCPTarget, toolArgsView } from './access/mcpTargetArgs';
import type { MCPWriteProtectionGuard } from './access/mcpWriteProtectionGuard';
import { isToolTrustedForSession } from './access/sessionTrust';
import { toolBlockOf } from './access/toolBlocks';
import { type MCPActivityContext, runWithMCPActivityContext } from './activity/mcpActivityContext';
import type { MCPActivityModel } from './activity/mcpActivityModel';
import { trailEngineOf } from './activity/trailEngine';
import { EXPLAIN_ANSWER_VERSION } from './answers/explainAnswer';
import { rejectedAnswer, withAnswerFields } from './answers/operationAnswers';
import { firstToolText, type MCPToolResult } from './approval/approvalBroker';
import {
  type ApprovalGate,
  type ApprovalGateInput,
  errorJson,
  type MCPRequestExtra
} from './approval/approvalGate';
import type { ToolName } from './toolInfo/toolNames';
import { riskOf } from './toolInfo/toolRisk';
import type { MCPSubjectResolver } from './toolInfo/toolSubjects';
import { tierOf } from './toolInfo/toolTouches';
import { currentTransportGeneration } from './transport/transportGeneration';

/** Tools that run the policy check themselves: `query_execute` is reviewed in an editable tab. */
const SELF_GATED: ReadonlySet<string> = new Set<ToolName>([
  'query_execute',
  // Its analyze runs a read, and takes `query_execute`'s review of a read.
  'query_explain'
]);

/** The tools that answer a refusal in `query_execute`'s `rejected` state. */
const QUERY_ANSWERS: ReadonlySet<string> = new Set<ToolName>(['query_execute', 'query_explain']);

/** Successful polls would evict destructive calls from the trail; failed ones are recorded. */
const NO_AUDIT_ON_SUCCESS: ReadonlySet<string> = new Set<ToolName>(['operation_get', 'result_get']);

export interface ToolWrapperDeps {
  scope: MCPScopeGuard;
  writeProtection: MCPWriteProtectionGuard;
  mcpSettings: MCPSettingsManager;
  activity: MCPActivityModel;
  approvals: ApprovalGate;
  /** For the audit row's subject name. The gate resolves its own, for the card. */
  subjects: MCPSubjectResolver;
  /** A connection's provider, for the provider gate (`mcpProviderGate.ts`). */
  providerOf: (connectionId: string) => Promise<string | undefined>;
}

/** A refusal before the handler: `rejected` with a code for `query_execute`, else a JSON error. */
function queryRefusal(
  name: string,
  toolArgs: unknown,
  code: string,
  payload: { message: string } & Record<string, unknown>
): MCPToolResult {
  if (!QUERY_ANSWERS.has(name)) return errorJson(payload);
  const operationId =
    toolArgs && typeof toolArgs === 'object'
      ? (toolArgs as Record<string, unknown>)['operationId']
      : undefined;
  const rejected = rejectedAnswer(
    { code, message: payload.message },
    typeof operationId === 'string' ? operationId : undefined
  );
  return name === 'query_explain'
    ? withAnswerFields(rejected, { version: EXPLAIN_ANSWER_VERSION })
    : rejected;
}

/** A connection a tool call opens is an MCP row; a query it runs gets its own scope. */
const MCP_ATTEMPT_SCOPE: AttemptScope = Object.freeze({
  parentOperationId: null,
  origin: 'mcp',
  source: 'mcp'
});

/**
 * Scope, then policy, then the handler, with one activity row either way. A scope-denied call never
 * reaches the approval card. The audit is written here, since a failed tool answers 200.
 */
export async function invokeTool(
  name: string,
  handler: (...handlerArgs: unknown[]) => unknown,
  handlerArgs: unknown[],
  deps: ToolWrapperDeps
): Promise<unknown> {
  // Before any await, so a call cannot escape its generation's stop.
  const transportGeneration = currentTransportGeneration();
  // A tool registered with a Zod shape is called `(args, extra)`; a shapeless one gets `(extra)`.
  const shaped = handlerArgs.length > 1;
  // The flat view (`toolArgsView`): `query_execute`'s nested request read by the same names.
  const toolArgs = toolArgsView(name, shaped ? handlerArgs[0] : undefined);
  const extra = (shaped ? handlerArgs[1] : handlerArgs[0]) as MCPRequestExtra | undefined;

  // The engine shapes the trail's redaction and goes beside the arguments.
  const engine = await trailEngineOf(name, toolArgs, deps);
  const startedAt = Date.now();
  const risk = riskOf(name);
  const base = {
    type: 'tool_call' as const,
    toolName: name,
    sessionId: extra?.sessionId,
    riskClass: risk,
    target: liftMCPTarget(toolArgs),
    args: toolArgs,
    ...(engine === undefined ? {} : { engine })
  };

  // Per call, since `list_changed` is unreliable; before scope, so a block reveals no targets.
  const block = toolBlockOf(deps.mcpSettings.get(), name);
  if (block?.kind === 'unreadable') {
    await record(deps, {
      ...base,
      outcome: 'denied_scope',
      error: `Blocked tool: ${name}, the saved tool switches cannot be read`,
      durationMs: Date.now() - startedAt
    });
    track(name, false);
    return queryRefusal(name, toolArgs, 'TOOL_BLOCKED', {
      status: 'blocked',
      toolName: name,
      message: `Monghoul cannot read the user's saved tool switches, so it refuses every tool they could switch off. Do not retry. Ask the user to open AI Access in Monghoul and save the tool switches again.`
    });
  }
  if (block?.kind === 'tool') {
    await record(deps, {
      ...base,
      outcome: 'denied_scope',
      error: `Blocked tool: ${name}`,
      durationMs: Date.now() - startedAt
    });
    track(name, false);
    return queryRefusal(name, toolArgs, 'TOOL_BLOCKED', {
      status: 'blocked',
      toolName: name,
      message: `The user has switched "${name}" off in Monghoul's AI Access settings. This is a settled decision, not a transient failure — do not retry it. Other tools in its group still work; ask the user if you believe you need this one.`
    });
  }

  if (block) {
    await record(deps, {
      ...base,
      outcome: 'denied_scope',
      error: `Blocked category: ${block.category}`,
      durationMs: Date.now() - startedAt
    });
    track(name, false);
    return queryRefusal(name, toolArgs, 'CATEGORY_BLOCKED', {
      status: 'blocked',
      toolName: name,
      category: block.category,
      message: `The user has blocked the "${block.category}" tools in Monghoul's AI settings. This is a settled decision, not a transient failure — do not retry it and do not try to enable the category. Ask the user if you believe you need it.`
    });
  }

  const denial = await deps.scope.rejectOutOfScope(toolArgs);
  if (denial) {
    await record(deps, {
      ...base,
      outcome: 'denied_scope',
      error: firstToolText(denial as MCPToolResult),
      durationMs: Date.now() - startedAt
    });
    track(name, false);
    return QUERY_ANSWERS.has(name)
      ? queryRefusal(name, toolArgs, 'OUT_OF_SCOPE', {
          message: firstToolText(denial as MCPToolResult) ?? 'Out of MCP scope.'
        })
      : denial;
  }

  // After the scope guard, so an out-of-scope connection does not reveal its provider.
  const refusal = await providerRefusal(deps.providerOf, name, toolArgs);
  if (refusal) {
    await record(deps, {
      ...base,
      outcome: 'error',
      error: refusal.message,
      durationMs: Date.now() - startedAt
    });
    track(name, false);
    return queryRefusal(name, toolArgs, refusal.code, {
      status: 'error',
      code: refusal.code,
      providerId: refusal.providerId,
      message: refusal.message
    });
  }

  /** After the scope guard, so it leaks nothing; it forces a question, never a refusal. */
  const protection = await deps.writeProtection.check(name, toolArgs);

  // Read per call. The tier counts whether an effect can be undone and whose data it touches.
  const policyDecision = effectiveDecision(deps.mcpSettings.get().toolPolicy, name, tierOf(name));
  // Session trust (`sessionTrust.ts`) widens the policy step only, never the block list or scope.
  const trusted = policyDecision === 'ask' && isToolTrustedForSession(extra?.sessionId, name);
  // A protected target always asks, whatever policy or session trust says.
  const decision = protection ? 'ask' : trusted ? 'allow' : policyDecision;
  if (decision === 'ask' && !SELF_GATED.has(name)) {
    // The broker owns the audit row from here: `pending`, then the decision on the same row.
    const input: ApprovalGateInput = {
      name,
      risk: risk as Exclude<MCPRiskClass, 'read'>,
      toolArgs,
      extra,
      run: async () =>
        (await withAttemptScope(MCP_ATTEMPT_SCOPE, () => handler(...handlerArgs))) as MCPToolResult,
      ...(protection ? { writeProtection: protection } : {}),
      ...(engine === undefined ? {} : { engine }),
      transportGeneration
    };
    const gated = await deps.approvals.gate(input);
    track(name, gated.isError !== true);
    return gated;
  }

  // Before the handler, since four of these tools destroy their subject.
  const subject = await deps.subjects.resolve(name, toolArgs);

  const store: MCPActivityContext = { transportGeneration };
  try {
    const result = (await runWithMCPActivityContext(store, () =>
      withAttemptScope(MCP_ATTEMPT_SCOPE, () => handler(...handlerArgs))
    )) as MCPToolResult | undefined;
    const failed = result?.isError === true;
    // A SELF_GATED handler that raised an approval owns the row the broker opened for it.
    if (store.ownsAuditRow || (!failed && NO_AUDIT_ON_SUCCESS.has(name))) {
      track(name, !failed);
      return result;
    }
    await record(deps, {
      ...base,
      ...(subject === undefined ? {} : { subject }),
      outcome: failed ? 'error' : 'success',
      error: failed && result ? firstToolText(result) : undefined,
      durationMs: Date.now() - startedAt,
      tabId: store.tabId,
      operationLogId: store.operationLogId
    });
    track(name, !failed);
    return result;
  } catch (err) {
    // Tools answer rather than throw, so this is a bug, recorded in the trail.
    const message = err instanceof Error ? err.message : String(err);
    await record(deps, {
      ...base,
      ...(subject === undefined ? {} : { subject }),
      outcome: 'error',
      error: message,
      durationMs: Date.now() - startedAt,
      tabId: store.tabId,
      operationLogId: store.operationLogId
    });
    track(name, false);
    // A provider refusal is still an answer with a code; anything else goes to the SDK.
    if (err instanceof ProviderUnavailableError) {
      return queryRefusal(name, toolArgs, err.code, {
        status: 'error',
        code: err.code,
        providerId: err.providerId,
        message: err.message
      });
    }
    if (err instanceof ProviderCapabilityError) {
      return queryRefusal(name, toolArgs, err.code, {
        status: 'error',
        code: err.code,
        providerId: err.providerId,
        feature: err.feature,
        message: err.message
      });
    }
    throw err;
  }
}

/** Awaited, so a tool cannot answer before its audit row commits. `record` never throws. */
async function record(
  deps: ToolWrapperDeps,
  input: Parameters<MCPActivityModel['record']>[0]
): Promise<void> {
  await deps.activity.record(input).catch((err: unknown) => {
    logger.warn({ err, tool: input.toolName }, 'Failed to record MCP activity');
  });
}

/** Tool-level truth: a call's success is its `isError`, not the transport's status code. */
function track(tool: string, success: boolean): void {
  getTelemetry().track(TelemetryEvents.MCP_TOOL_CALLED, { tool, success });
}
