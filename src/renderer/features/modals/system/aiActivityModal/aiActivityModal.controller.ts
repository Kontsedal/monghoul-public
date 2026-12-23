/**
 * The AI Activity window: the persistent MCP audit trail, paged and filtered. Its own window,
 * opened from the drawer, because the drawer's 280px feed cannot hold column alignment, filtering
 * across a thousand rows, paging and comparison.
 *
 * `aiActivity.ts` holds the whole surface as a sibling module on this `ctx`. This controller
 * supplies its four collaborators: its own clock; `isActiveView`, a constant true here; the
 * availability gate; and the cross-link that opens a second modal.
 */
import { computed, createQuery, defineController, signal } from '@kontsedal/olas-core';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import { type MCPActivityFilter, mcpActivityGateCountQuery } from '@renderer/data/queries/mcp';
import {
  connectionColorMap,
  connectionOptions
} from '@renderer/features/modals/system/logsModal/logsModal.helpers';
import {
  coveredModalKey,
  handBackSelection,
  recallCoveredState,
  rememberCoveredState,
  takeHandBack
} from '@renderer/workspace/modals/coveredModalMemory';
import { createAiActivity } from './aiActivity';
import type { AiActivityPlace } from './aiActivity.filters';

/** The relative-time tick. Matches the Logs modal's. */
const NOW_TICK_MS = 30_000;

export type AiActivityModalControllerProps = {
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
  /**
   * Select this row on open — how the drawer's feed links into this window. Mirrors the Logs
   * modal's `initialLogId`, which this window's own cross-link uses in the other direction.
   */
  initialActivityId?: string;
  /** Operation Logs is directly under this window. See `ModalPropsMap['ai-activity']`. */
  openedFrom?: 'logs';
};

export const aiActivityModalController = defineController(
  (ctx, props: AiActivityModalControllerProps) => {
    const now = signal(ctx.deps.now());
    const ticker = setInterval(() => now.set(ctx.deps.now()), NOW_TICK_MS);
    ctx.onDispose(() => clearInterval(ticker));

    /**
     * Is there anything here at all? A user who has never connected an assistant sees the empty
     * state. The unfiltered count is one indexed `count(*)` and does NOT poll — see
     * `mcpActivityGateCountQuery`.
     *
     * Only a count of zero closes the gate. While the count loads, or after it fails, the window
     * shows the list, and the list has its own loading line and its own failure with Try again.
     * So the window never says "no activity" before it knows.
     */
    const totalEverRecorded = createQuery(ctx, mcpActivityGateCountQuery, { key: () => [] as [] });
    const isAvailable = computed(() => totalEverRecorded.data.value !== 0);

    /**
     * The place this window had when Operation Logs covered it, if it had one
     * (`coveredModalMemory.ts`). "Open operation log", then close, must come back to the same
     * window, not a reset one with the first row selected. A hand-back from Logs wins over the
     * remembered row.
     */
    const coveredKey = coveredModalKey(props.modalId);
    const restored = recallCoveredState<AiActivityPlace>(coveredKey);
    const handedBack = takeHandBack(props.modalId);
    const initialActivityId =
      handedBack ?? (restored ? restored.selectedActivityId : props.initialActivityId);

    const ai = createAiActivity(ctx, {
      now,
      // No switcher: this window is the view, so the half is always the active one.
      isActiveView: computed(() => true),
      isAvailable,
      /**
       * Out to the operation log, a second window. It takes an `initialLogId` because the target
       * row is almost never on the first page: a link that opens the modal and leaves the user to
       * find the row technically works and practically does not.
       *
       * When Logs is directly underneath (it opened this window), the link is BACK: this window
       * closes and hands the log over, so the stack never holds two Logs windows.
       */
      showOperationLog: (logId: string) => {
        if (props.openedFrom === 'logs') {
          handBackSelection('logs', logId);
          ctx.deps.modals.close(props.modalId);
          return;
        }
        ctx.deps.modals.openRegistry('logs', { initialLogId: logId, openedFrom: 'ai-activity' });
      },
      ...(initialActivityId == null ? {} : { initialActivityId }),
      ...(restored ? { restored } : {})
    });

    ctx.onDispose(() => rememberCoveredState(coveredKey, ai.place()));

    /**
     * The connection filter's options and the dot colour beside each row. `profilesQuery` is kept
     * warm by the root, so it costs a read.
     */
    const connectionsSub = createQuery(ctx, profilesQuery, { key: () => [] });
    // Every engine's profiles, for the engine of the selected row's query: `profilesQuery` holds
    // MongoDB's only, and it writes this list, so the read is shared.
    const profileList = createQuery(ctx, providerProfilesListQuery, { key: () => [] });

    return {
      modalId: props.modalId,
      isAvailable,
      connectionSelectOptions: computed(() => connectionOptions(connectionsSub.data.value)),
      connectionColors: computed(() => connectionColorMap(connectionsSub.data.value)),
      /**
       * The engine of the selected row's connection, so its query reads and formats in that
       * engine's language. Undefined for a row with no connection or a deleted one.
       */
      codeProviderId: computed(() => {
        const connectionId = ai.selectedActivity.value?.connectionId;
        if (!connectionId) return undefined;
        return profileList.data.value?.find((profile) => profile.id === connectionId)?.providerId;
      }),
      /** Rows in the trail, unfiltered — the figure the storage line is labelled with. */
      totalEntries: computed(() => totalEverRecorded.data.value),
      ...ai
    };
  }
);

/** Re-exported so the view's props can name the filter type without reaching into `queries/`. */
export type { MCPActivityFilter };
