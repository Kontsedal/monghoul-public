import type {
  SignInWaitModel,
  TestStatus
} from '@renderer/features/modals/system/connectionModal/connectionModal.types';
import { OIDC_WAITING_TEXT } from '@shared/oidcSignIn';
import { memo } from 'react';

/**
 * The footer's status after Test Connection: the wait for a browser sign-in, then the result.
 *
 * One `role="status"` region that is always there, so a screen reader hears the wait start, and
 * hears it end when the result replaces it. A region mounted together with its text is not
 * announced. The success and error toasts still speak the result as before.
 */
export const TestStatusLine = memo(function TestStatusLine({
  testStatus,
  signIn
}: {
  testStatus: TestStatus;
  signIn: SignInWaitModel;
}) {
  const waiting = testStatus === 'testing' && signIn.waitingAt !== null;
  return (
    <span
      role="status"
      className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs"
      data-testid="connection-test-status-region"
    >
      {waiting && (
        <span className="text-foreground-secondary" data-testid="connection-sign-in-waiting">
          {OIDC_WAITING_TEXT} Sign in at {signIn.waitingAt}.
        </span>
      )}
      {testStatus === 'success' && (
        <span
          className="flex items-center gap-1.5 font-medium"
          style={{ color: 'var(--color-success)' }}
          data-testid="connection-test-status"
        >
          Connection Successful
        </span>
      )}
      {testStatus === 'error' && (
        <span
          className="flex items-center gap-1.5 font-medium"
          style={{ color: 'var(--color-error)' }}
          data-testid="connection-test-status"
        >
          Connection Failed
        </span>
      )}
      {testStatus === 'error' && signIn.endedMessage !== null && (
        <span className="text-foreground-secondary" data-testid="connection-sign-in-ended">
          {signIn.endedMessage}
        </span>
      )}
    </span>
  );
});
