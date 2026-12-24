/**
 * The options of a toast, as a controller passes them to `deps.toast`. The component's own copy
 * is `components/toast/index.tsx`.
 */
import { OIDC_SIGN_IN_REQUIRED_TEXT } from '@shared/oidcSignIn';

/** A toast's action: its button label and what a click does. */
export interface ToastActionOption {
  label: string;
  onClick: () => void | Promise<void>;
  /** The click leaves the toast up, and the action may run again. */
  keepOpen?: boolean;
}

/**
 * Who asked for a toast. Absent means the user, which is every call in the app but one: the
 * `toast:show` push an AI client causes through the `toast_show` MCP tool.
 *
 * It is a third, OPTIONAL parameter rather than an options object in place of `duration`: every
 * other call site passes a message and sometimes a duration, and only one call sets it.
 */
export interface ToastOptions {
  source?: 'mcp';
  /**
   * A machine string that belongs UNDER the message rather than after a colon: a driver error, a
   * path, a code. Set it only when the extra text was produced by something other than us.
   *
   * A label, a colon and a machine string in one line give the app's sentence and MongoDB's the
   * same weight, and the reader has to find the seam. The renderer sets the detail in the mono
   * face underneath, which is what says one of them is quoted.
   */
  detail?: string;
  /**
   * One thing the reader can do about the message, drawn as a button beside Dismiss: the Undo of
   * "Theme applied". A click runs it once and closes the toast. A throw or a rejection shows an
   * error toast with its message.
   */
  action?: ToastActionOption;
  /** A second action after `action`: the Cancel of the OIDC sign-in toast. */
  secondaryAction?: ToastActionOption;
  /** A toast with a key replaces the one on screen with the same key. */
  key?: string;
}

/** The key every "not signed in" toast shares, so a poll that fails again replaces it. */
export const SIGN_IN_REQUIRED_TOAST_KEY = 'oidc-sign-in-required';

/**
 * The options a toast goes out with. A toast that says an OIDC connection is not signed in takes
 * the shared key when it has none, so the person sees the sentence once and not one toast per
 * failed read.
 */
export function withSignInRequiredKey(
  message: string,
  opts: ToastOptions | undefined
): ToastOptions | undefined {
  if (opts?.key !== undefined) return opts;
  const says =
    message.includes(OIDC_SIGN_IN_REQUIRED_TEXT) || opts?.detail === OIDC_SIGN_IN_REQUIRED_TEXT;
  return says ? { ...opts, key: SIGN_IN_REQUIRED_TOAST_KEY } : opts;
}
