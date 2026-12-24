import type { IconType } from 'react-icons';
import {
  MdBlock,
  MdCheck,
  MdErrorOutline,
  MdHelpOutline,
  MdHourglassEmpty,
  MdPowerOff
} from 'react-icons/md';

/** The states of a piece of work that end somewhere, as the Operation Logs list names them. */
export type WorkState = 'running' | 'success' | 'error' | 'cancelled' | 'interrupted' | 'unknown';

/**
 * One shape for each state, so a state reads without its colour. The Operation Logs list and
 * the footer's operations draw the same shape for the same state.
 */
export const STATUS_ICON: Record<WorkState, IconType> = {
  running: MdHourglassEmpty,
  success: MdCheck,
  error: MdErrorOutline,
  cancelled: MdBlock,
  interrupted: MdPowerOff,
  unknown: MdHelpOutline
};
