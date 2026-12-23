/**
 * A modal's attach point. The open modal's controller is owned by the window's root
 * (`workspace/modals/modalChild.ts`), keyed by the id it was opened with; a mount point calls this and renders
 * nothing until it answers.
 *
 * The id comparison is required. `ModalProvider` publishes its top from a layout effect, after
 * React renders the new top, so when a second modal opens the tree still holds the covered modal's
 * controller. Handing it over makes the new bridge throw a `TypeError` inside `ModalProvider`,
 * above the app's `ErrorBoundary`, and the window goes blank. `useModalSettings()` is the id of the
 * modal being rendered, never a frame behind. `useModalApi.client.test.tsx` pins both directions.
 *
 * The cast is sound because at most one modal controller lives and the comparison proves its key,
 * as `useTabMember` argues for tabs. It answers `null` while the top is catching up, before the
 * controller is built, and for a modal with no controller (`ConfirmModal`).
 */
import { useRoot, useValue } from '@kontsedal/olas-react';
import type { AppApi } from '@renderer/app.controller';
import { useModalSettings } from '@renderer/workspace/modals/modalSystem';

export function useModalApi<Api>(): Api | null {
  const root = useRoot<AppApi>();
  const { id } = useModalSettings();
  const openId = useValue(root.modal.openId);
  const api = useValue(root.modal.api);
  return openId !== null && openId === id ? (api as Api) : null;
}
