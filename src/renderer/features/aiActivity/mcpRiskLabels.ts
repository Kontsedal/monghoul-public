/**
 * What the two gated risk classes are called on screen. `write` and `destructive` are the server's
 * words and mean nothing to the person asked; what the classes encode is whether the action can be
 * undone (`tab_close` is `write` because `tab_restore` brings it back; `operation_cancel` is
 * `destructive` because a half-finished import cannot be put back), so the labels say that. The
 * class itself stays in `sidecar/mcp/toolInfo/toolRisk.ts`. Apart from the views because `logsModal.helpers.ts`'s risk
 * filter needs it too.
 */

import type { MCPRiskClass } from '@shared/mcp/mcpApprovals';

/**
 * Never gated, so it has no badge anywhere and no policy row — but the Logs filter offers it,
 * because the trail records reads and someone narrowing a thousand rows wants them out of the way.
 */
export const READ_LABEL = 'Read only';

export const RISK_LABEL = {
  write: 'Reversible',
  destructive: 'Permanent'
} as const satisfies Record<Exclude<MCPRiskClass, 'read'>, string>;

/** Including `read`, for the surfaces that list all three (the Logs filter, the tool groups). */
export function riskLabel(risk: MCPRiskClass): string {
  return risk === 'read' ? READ_LABEL : RISK_LABEL[risk];
}

/**
 * The badge for a request whose class is `destructive` only because it is arbitrary code.
 *
 * `query_execute` is classed `destructive` on its worst case — a `dropDatabase()` no argument
 * inspection can rule out in advance — so labelling every `find()` an assistant writes "Permanent"
 * is how the word stops being read. When the submitted code does not actually name a destructive
 * method the card says what IS true of every query, and the review banner on the tab says the same
 * thing at more length. Neither softens the class.
 */
export const RUNS_CODE_LABEL = 'Runs code';
