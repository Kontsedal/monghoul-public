/**
 * Renders a registry modal's mount point with its controller attached, as the app's modal child
 * attaches it (`workspace/modals/useModalApi.ts`): the root's `modal.openId` names the modal and
 * `modal.api` holds its controller. The root holds only those two signals and attaches the
 * modal's controller after the root's queries are bound to `deps.trpc`, as in the app, so a
 * controller that reads a query while it is built reads it through its root.
 *
 * The caller fakes the services at `deps` and mocks `Modal` from `modalSystem`, whose frame
 * needs the app's modal stack.
 */
import { type ControllerDef, defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { OlasProvider } from '@kontsedal/olas-react';
import { registerRootQueries } from '@renderer/data/queries/rootQueries';
import type { TrpcClient } from '@renderer/platform/deps';
import { ModalSettingsProvider } from '@renderer/workspace/modals/modalSystem';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';

export function renderAttachedModal<Props extends { modalId: string }, Api>(
  def: ControllerDef<Props, Api>,
  props: Props,
  deps: { trpc: TrpcClient } & Record<string, unknown>,
  element: ReactNode
) {
  const shell = createTestController(
    defineController((ctx) => {
      const api = signal<Api | null>(null);
      return {
        modal: { openId: signal(props.modalId), api },
        open: () => api.set(ctx.attach(def, props).api)
      };
    }),
    { deps }
  );
  registerRootQueries(deps.trpc, shell);
  shell.api.open();
  const api = shell.api.modal.api.peek() as Api;
  const view = render(
    <OlasProvider root={shell as never}>
      <ModalSettingsProvider id={props.modalId}>{element}</ModalSettingsProvider>
    </OlasProvider>
  );
  return { ...view, api, root: shell };
}
