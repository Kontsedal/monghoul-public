import { router } from '../../../trpc';
import { roleProcedures } from './roleProcedures';
import { userProcedures } from './userProcedures';
import type { UsersDeps } from './usersRequest';

export function createUsersRouter(deps: UsersDeps) {
  return router({ ...userProcedures(deps), ...roleProcedures(deps) });
}
