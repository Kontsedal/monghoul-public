import { TRPCError } from '@trpc/server';
import { AtlasApiError } from './atlasApiClient';

type TrpcCode =
  'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'BAD_REQUEST' | 'INTERNAL_SERVER_ERROR';

function atlasStatusToCode(status: number): TrpcCode {
  switch (status) {
    case 401:
      return 'UNAUTHORIZED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    default:
      return status >= 500 ? 'INTERNAL_SERVER_ERROR' : 'BAD_REQUEST';
  }
}

/** Map an Atlas Admin API error onto a friendly TRPCError. Always throws. */
export function mapAtlasApiError(err: AtlasApiError, action: string): never {
  const detail = err.detail ?? err.message;
  const hint =
    err.status === 403
      ? ' Add your current IP to the API key’s access list, and ensure it has the “Project Database Access Admin” role.'
      : err.status === 401
        ? ' Check the Atlas API public/private key.'
        : '';
  throw new TRPCError({
    code: atlasStatusToCode(err.status),
    message: `Could not ${action}: ${detail}.${hint}`
  });
}

/**
 * Map a driver error from a user or role command to a TRPCError the renderer can show, or rethrow
 * it unchanged for the `errorFormatter` to log. Always throws. The cases: permission denied (`code:
 * 13`, `Unauthorized`), blocked on an Atlas tier, `UserNotFound`/`RoleNotFound`, and "already
 * exists". `action` is a verb phrase ("create the user") woven into the message.
 */
export function mapUserMgmtError(err: unknown, action: string): never {
  // Atlas-managed connections surface Admin API errors, not driver errors.
  if (err instanceof AtlasApiError) mapAtlasApiError(err, action);

  const e = err as { message?: unknown; code?: unknown; codeName?: unknown } | undefined;
  const message = typeof e?.message === 'string' ? e.message : '';
  const code = typeof e?.code === 'number' ? e.code : undefined;
  const codeName = typeof e?.codeName === 'string' ? e.codeName : '';

  // Permission denied (self-hosted RBAC) or a command Atlas refuses to run.
  if (
    code === 13 ||
    codeName === 'Unauthorized' ||
    message.includes('not authorized') ||
    message.includes('Unauthorized') ||
    message.includes('not allowed in this Atlas tier')
  ) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: `Not authorized to ${action}. This requires user-administration privileges (userAdmin / userAdminAnyDatabase). On MongoDB Atlas, database users and roles are managed in the Atlas console.`
    });
  }

  // Target user or role does not exist. (UserNotFound = 11, RoleNotFound = 31.)
  if (codeName === 'UserNotFound' || codeName === 'RoleNotFound' || code === 11 || code === 31) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `Could not ${action}: the target user or role no longer exists.`
    });
  }

  // Duplicate user or role.
  if (code === 11000 || codeName === 'DuplicateKey' || message.includes('already exists')) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: `Could not ${action}: it already exists.`
    });
  }

  // Not a recognized user/role error — rethrow so the tRPC errorFormatter logs it.
  throw err;
}
