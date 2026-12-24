/**
 * The path behind a dialog grant, for the export and import routes. A route redeems its grant
 * before any operation, worker, file or directory access: `write` for an export file, `read` for
 * an import file, `directory` for a database export, a database import and its directory scan. A
 * refused grant answers BAD_REQUEST with the store's text, which holds no path.
 */
import { TRPCError } from '@trpc/server';
import { DialogGrantError, type DialogGrants, type GrantPurpose } from '../platform/dialogGrants';

/** What a route needs of the store. */
export type GrantRedeemer = Pick<DialogGrants, 'redeem'>;

export function redeemGrant(grants: GrantRedeemer, grant: string, purpose: GrantPurpose): string {
  try {
    return grants.redeem(grant, purpose);
  } catch (error) {
    if (error instanceof DialogGrantError) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: error.message, cause: error });
    }
    throw error;
  }
}
