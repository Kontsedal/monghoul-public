/**
 * The password of a profile that saves none: the prompt asks for it, and
 * `providerProfiles.setSessionPassword` holds it in the sidecar for the revision the prompt
 * showed. The PostgreSQL listings and the details modal ask through it.
 */
import type { AppDeps } from '@renderer/platform/deps';

export interface SessionPasswordProfile {
  id: string;
  name: string;
  configRevision: number;
}

/**
 * True when the user gave a password and the sidecar holds it; false on Cancel or a failure.
 * `refused` is the server's refusal of the last one (`refusedPasswordText`): the prompt says so.
 */
export async function askSessionPassword(
  deps: Pick<AppDeps, 'passwordPrompt' | 'trpc' | 'toast'>,
  profile: SessionPasswordProfile,
  refused?: string
): Promise<boolean> {
  try {
    const password = await deps.passwordPrompt.ask(
      refused === undefined
        ? { message: `"${profile.name}" does not store its password.` }
        : {
            message: `The server refused the password for "${profile.name}". Type it again.`,
            error: refused
          }
    );
    if (password === null) return false;
    await deps.trpc.providerProfiles.setSessionPassword.mutate({
      connectionId: profile.id,
      configRevision: profile.configRevision,
      password
    });
    return true;
  } catch (error) {
    deps.toast.error('Could not use the password', {
      detail: error instanceof Error ? error.message : String(error)
    });
    return false;
  }
}
