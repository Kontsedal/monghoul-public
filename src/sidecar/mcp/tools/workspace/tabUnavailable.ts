import { errorJson } from '../../approval/approvalGate';

/** A tab saved by a newer app version; no tool changes it. */
export function tabUnavailable() {
  return errorJson({
    status: 'error',
    code: 'TAB_UNAVAILABLE',
    error: 'This tab was saved by a newer version of Monghoul and is not changed here.'
  });
}
