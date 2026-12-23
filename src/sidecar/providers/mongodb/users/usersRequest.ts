/** What the user and the role routes share: the inputs both take, their deps, and the words of a failure. */
import z from 'zod';
import { mapUserMgmtError } from '../atlas/mongoErrors';
import type { AdminWriteDeps } from '../catalog/adminWrite';

/** The users routes resolve the `users` feature and run their writes as admin writes. */
export type UsersDeps = AdminWriteDeps;

export const roleRefSchema = z.object({ role: z.string().min(1), db: z.string().min(1) });

export const authRestrictionSchema = z.object({
  clientSource: z.array(z.string()).optional(),
  serverAddress: z.array(z.string()).optional()
});

/** Run an op, mapping raw Mongo errors to friendly TRPCErrors. Always resolves or throws. */
export async function run<T>(action: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    mapUserMgmtError(err, action);
  }
}
