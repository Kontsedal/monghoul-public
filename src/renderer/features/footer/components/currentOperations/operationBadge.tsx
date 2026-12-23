import { STATUS_ICON } from '@renderer/components/statusIcons';
import type { OperationStatus } from '@shared/operations';
import type { IconType } from 'react-icons';

/** The status tokens a settled operation's badge is coloured with. */
export type BadgeToken = 'error' | 'warning' | 'success';

/**
 * A settled operation's verdict: its word, its shape and its colour. The shape is the Operation
 * Logs list's for the same state (`STATUS_ICON`), so Unknown and Cancelled differ without
 * their colour. `running` has no badge: it has a bar.
 */
export const OPERATION_BADGE: Record<
  Exclude<OperationStatus, 'running'>,
  { label: string; icon: IconType; token: BadgeToken }
> = {
  failed: { label: 'Failed', icon: STATUS_ICON.error, token: 'error' },
  cancelled: { label: 'Cancelled', icon: STATUS_ICON.cancelled, token: 'warning' },
  unknown: { label: 'Unknown outcome', icon: STATUS_ICON.unknown, token: 'warning' },
  completed: { label: 'Done', icon: STATUS_ICON.success, token: 'success' }
};

/** The badge's ground: its status colour at this share over the popover. */
export const BADGE_TINT = 0.12;

/**
 * The token of the badge's word: the foreground, whatever the status. The status tokens clear
 * 4.5:1 on the plain content surfaces only, and the popover is `backgroundTertiary`, where they
 * reach 3:1. So the colour goes to the shape and the ground, and the word stays readable.
 */
export const BADGE_TEXT_TOKEN = 'foreground';
