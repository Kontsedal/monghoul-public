/** Sends a prepared batch, and tells a refusal from a batch whose outcome nobody knows. */
import type { Ctx } from '@kontsedal/olas-core';
import type { PgApplyAnswer } from '@shared/providers/postgresql/postgresqlEdit';

/** A refusal the server answered, as opposed to a request that never got an answer. */
export const answered = (error: unknown) =>
  typeof (error as { data?: unknown } | null)?.data === 'object';

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** The second ask of an apply failed: the first may have committed. */
export class OutcomeUnknown extends Error {
  readonly reason: unknown;
  constructor(reason: unknown) {
    super(messageOf(reason));
    this.reason = reason;
  }
}

/** Sends the batch; a request with no answer asks once more under the same operation ID. */
export async function sendBatch(
  ctx: Pick<Ctx, 'deps'>,
  tabId: string,
  input: {
    previewId: string;
    expectedDigest: string;
    operationId: string;
    confirmedProtection?: true;
  }
): Promise<PgApplyAnswer> {
  try {
    return await ctx.deps.trpc.providerMutations.applyBatch.mutate({ tabId, ...input });
  } catch (error) {
    if (answered(error)) throw error;
    // The batch may have run: the same ID answers its own outcome and never runs it again.
    try {
      return await ctx.deps.trpc.providerMutations.applyBatch.mutate({ tabId, ...input });
    } catch (retryError) {
      // The first request may have committed: no error of the second proves it did not.
      throw new OutcomeUnknown(retryError);
    }
  }
}
