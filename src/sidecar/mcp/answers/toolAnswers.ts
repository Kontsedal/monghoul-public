import {
  CAPABILITY_UNAVAILABLE,
  PROFILE_NOT_FOUND,
  PROVIDER_UNAVAILABLE
} from '@shared/providers/providerErrors';
import type { MCPToolResult } from '../approval/approvalBroker';

/**
 * The answers the v2 tools share.
 *
 * A JSON answer carries its object twice: as `structuredContent`, which a tool with an output
 * schema must send and the SDK checks, and as the text an older client and the audit row read
 * (`firstToolText`). The text is compact JSON, the form the result budget measures
 * (`resultProjection.ts`).
 */

export function jsonAnswer(value: Record<string, unknown>): MCPToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
    structuredContent: value
  } as MCPToolResult;
}

/**
 * A profile the call names does not exist. Every tool answers it with the same code,
 * so a client can match on `code`, not on the sentence.
 */
export function profileNotFound(message = 'Connection not found'): MCPToolResult {
  return {
    content: [
      { type: 'text', text: JSON.stringify({ status: 'error', code: PROFILE_NOT_FOUND, message }) }
    ],
    isError: true
  };
}

export const PROFILE_NOT_FOUND_ANSWER: MCPToolResult = profileNotFound();

/**
 * The profile was saved by a provider this build does not register: no tool opens it as another
 * provider's.
 */
export function providerUnavailable(connectionId: string, providerId: string): MCPToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          status: 'error',
          code: PROVIDER_UNAVAILABLE,
          providerId,
          message: `Connection ${connectionId} is unavailable: this version of Monghoul cannot use its database type.`
        })
      }
    ],
    isError: true
  };
}

/**
 * The connection's provider does not implement what the tool needs.
 * Nothing was started: the check runs before any client or remote call.
 */
export function capabilityUnavailable(providerId: string, feature: string): MCPToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          status: 'error',
          code: CAPABILITY_UNAVAILABLE,
          providerId,
          feature,
          message: `This connection's database type does not support ${feature}.`
        })
      }
    ],
    isError: true
  };
}
