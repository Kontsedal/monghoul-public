/**
 * Open a modal only while the controller that asks is live. A tab member that awaits a confirm, a
 * dialog or a read and then opens a modal may have been disposed meanwhile (tab closed, result
 * replaced). This wraps `deps.modals.openRegistry` with the controller's lifetime: after dispose an
 * open does nothing, and an open still waiting for its window to load is withdrawn. A window
 * already on the stack stays.
 */
import type { Ctx } from '@kontsedal/olas-core';
import type { ModalService } from '@renderer/platform/services';

export function modalsWhileLive(ctx: Ctx): Pick<ModalService, 'openRegistry'> {
  let live = true;
  const withdraws: Array<() => void> = [];
  ctx.onDispose(() => {
    live = false;
    for (const withdraw of withdraws.splice(0)) withdraw();
  });
  return {
    openRegistry: (id, props) => {
      if (!live) return undefined;
      const withdraw = ctx.deps.modals.openRegistry(id, props);
      if (withdraw) withdraws.push(withdraw);
      return withdraw;
    }
  };
}
