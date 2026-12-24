/**
 * A typed password the server refused, on any client of a SQL profile.
 * PostgreSQL's contexts and ClickHouse's contexts take `passwordRefusalOf` as their open's
 * refusal map, so every path that opens a client asks again: the tree's listings, a draft's Run,
 * the parameter types, Connect, export, import and the monitors. A refusal of a password the user
 * typed for this run forgets it and becomes `PasswordRequiredError`, so the caller's prompt asks
 * again. A stored password is not forgotten, and the server's refusal stays the error. Redis's
 * catalog does the same with its own read.
 */

import { broadcastEvent } from '../../../platform/eventBus';
import {
  forgetSessionSecret,
  sessionSecret
} from '../../postgresql/contract/postgresqlSessionSecrets';
import { PasswordRequiredError } from '../../profile/sessionPasswords';
import { isSqlPasswordRefusal } from './sqlConnect';

/**
 * Forgets the password typed for `revision` of the profile, and only `refused` when it is given:
 * a newer password the user typed after the refusal stays. False when nothing was forgotten.
 */
export type ForgetTypedPassword = (
  connectionId: string,
  revision: number,
  refused?: string
) => boolean;

/**
 * Forgets the database password typed for `revision` of a profile, the one a server refused; false
 * when none was typed. With `refused`, only that value goes, so a newer password typed after the
 * refusal stays. Redis's catalog and the SQL contexts call it.
 */
export const forgetTypedPassword: ForgetTypedPassword = (connectionId, revision, refused) => {
  const held = sessionSecret(connectionId, revision, 'database');
  if (held === undefined || (refused !== undefined && held !== refused)) return false;
  forgetSessionSecret(connectionId, 'database');
  // The summary can be `credentials-required` again.
  broadcastEvent({ type: 'providerProfiles:invalidate' });
  return true;
};

/** The first line of the server's refusal, at most 300 characters. */
function refusalText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return (message.split('\n')[0] ?? '').trim().slice(0, 300) || 'The password was refused.';
}

/** What a refusal map reads of the target the failed client used. */
export interface RefusedTarget {
  connectionId: string;
  revision: number;
  password: string | undefined;
  passwordTyped?: true;
}

/**
 * The error an open throws for `error`: a refused typed password asks again. The
 * target says whether its password was typed, so each caller of one failed open asks again, also
 * when another caller already forgot it; only the refused value is forgotten.
 */
export function passwordRefusalOf(
  forget: ForgetTypedPassword
): (error: unknown, target: RefusedTarget) => unknown {
  return (error, target) => {
    if (!isSqlPasswordRefusal(error) || !target.passwordTyped) return error;
    forget(target.connectionId, target.revision, target.password);
    return new PasswordRequiredError(target.connectionId, refusalText(error));
  };
}
