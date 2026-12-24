/**
 * Publishes the React-side implementations of the imperative UI services so controllers (which run
 * outside React) can reach them via `ctx.deps`.
 *
 * Renders nothing. Must be mounted *inside* every provider it reads from — Toast / Confirm / Theme
 * / Keybinding / Modal / Drawer / FeatureVisibility — which is why it lives at the bottom of the
 * stack in `trpc.tsx` rather than at the top.
 *
 * See `platform/services/index.ts`.
 */

import { useToast } from '@renderer/components/toast';
import { useDrawer } from '@renderer/contexts/drawerContext';
import { useConfirm } from '@renderer/features/modals/prompts/confirmModal';
import {
  useCloseMutationReview,
  useMutationReview
} from '@renderer/features/modals/prompts/mutationReview';
import { usePasswordPrompt } from '@renderer/features/modals/prompts/passwordPrompt';
import { useOfferTip, useShowTip } from '@renderer/features/tips';
import { useFeatureVisibility } from '@renderer/featureVisibility/featureVisibilityContext';
import { useKeybindings } from '@renderer/keybindings/useKeybindings';
import {
  publishCurrentTheme,
  publishFeatureVisibility,
  publishKeybindingOverrides,
  publishOpenDrawers,
  publishThemeIsLoading,
  publishThemeList,
  registerConfirmService,
  registerDrawerCommands,
  registerFeatureVisibilityCommands,
  registerKeybindingCommands,
  registerModalService,
  registerPasswordPromptService,
  registerThemeCommands,
  registerTipsService,
  registerToastService
} from '@renderer/platform/services';
import { registerMutationReviewService } from '@renderer/platform/services/mutationReview';
import { useTheme } from '@renderer/theme/context';
import { useModals } from '@renderer/workspace/modals/modalSystem';
import { useEffect } from 'react';

export function ServiceBridge(): null {
  const toast = useToast();
  const { openModal, closeModal, closeAllModals } = useModals();
  const confirm = useConfirm();
  const askPassword = usePasswordPrompt();
  const showReview = useMutationReview();
  const closeReview = useCloseMutationReview();
  const showTip = useShowTip();
  const offerTip = useOfferTip();
  const keybindings = useKeybindings();
  const { openDrawers, openDrawer, closeDrawer, toggleDrawer } = useDrawer();
  const { visibility, setVisible: setFeatureVisible } = useFeatureVisibility();
  const {
    currentTheme,
    themes: themeList,
    isLoading: themeIsLoading,
    setActiveTheme,
    refreshThemes,
    previewTheme
  } = useTheme();

  // `useEffect`, not `useLayoutEffect`: nothing paints based on these, and no controller can call
  // them before the user interacts. Registering in an effect (rather than during render) keeps
  // render side-effect-free.
  useEffect(() => registerToastService(toast), [toast]);

  useEffect(
    () =>
      registerModalService({
        close: (id) => closeModal(id),
        closeAll: () => closeAllModals(),
        // The registry overload only; the closer it returns is dropped (see the note on
        // `ModalService.openRegistry`). It returns a withdraw: the stack reads `live` when the
        // window goes on it, after its load.
        openRegistry: (id, props) => {
          let withdrawn = false;
          openModal(id, props, { live: () => !withdrawn });
          return () => {
            withdrawn = true;
          };
        }
      }),
    [openModal, closeModal, closeAllModals]
  );

  // The provider takes a `ReactNode` message; the service narrows it to a string
  // so controllers stay free of JSX. See `ConfirmOptions` in `./index`.
  useEffect(() => registerConfirmService({ ask: (options) => confirm(options) }), [confirm]);
  useEffect(
    () => registerPasswordPromptService({ ask: (options) => askPassword(options) }),
    [askPassword]
  );
  useEffect(
    () =>
      registerMutationReviewService({
        show: (view) => showReview(view),
        close: () => closeReview()
      }),
    [showReview, closeReview]
  );

  // A command like the two above — the provider owns every gate and the 2s delay, so there is
  // nothing to publish back. Its own effect because `showTip`'s identity moves whenever the tips
  // setting, the dismissed set or the current tip changes, and re-registering is what keeps those
  // gates current.
  useEffect(() => registerTipsService({ show: showTip, offer: offerTip }), [showTip, offerTip]);

  // The mixed one: the overrides are pushed (a live value the modal renders from),
  // the four writes are registered like any other command. See `./index`.
  useEffect(() => publishKeybindingOverrides(keybindings.overrides), [keybindings.overrides]);

  useEffect(
    () =>
      registerKeybindingCommands({
        assignChord: keybindings.assignChord,
        resetBinding: keybindings.resetBinding,
        resetAll: keybindings.resetAll,
        findConflicts: keybindings.findConflicts,
        runCommand: keybindings.executeCommand,
        registeredCommands: keybindings.availableCommands
      }),
    [keybindings]
  );

  // Mixed too, and split for the same reason: the stack changes on every open and close, the
  // three commands never change.
  useEffect(() => publishOpenDrawers(openDrawers), [openDrawers]);

  useEffect(
    () => registerDrawerCommands({ open: openDrawer, close: closeDrawer, toggle: toggleDrawer }),
    [openDrawer, closeDrawer, toggleDrawer]
  );

  // Mixed as well. `visibility` is the *effective* map — the context's optimistic
  // local overlay over the server's copy — so olas reads what React renders.
  useEffect(() => publishFeatureVisibility(visibility), [visibility]);

  useEffect(
    () => registerFeatureVisibilityCommands({ setVisible: setFeatureVisible }),
    [setFeatureVisible]
  );

  // Mixed as well — `ThemeProvider` stays the owner of all three queries and of the writes; this
  // is olas's view of the same state. Three separate value effects because the three move on
  // wholly different schedules: `currentTheme` on every preview keystroke, the list on a `getAll`
  // refetch, `isLoading` once.
  useEffect(() => publishCurrentTheme(currentTheme), [currentTheme]);
  useEffect(() => publishThemeList(themeList), [themeList]);
  useEffect(() => publishThemeIsLoading(themeIsLoading), [themeIsLoading]);

  // Unlike the keybinding and drawer commands, these three identities are *not*
  // stable: `setActiveTheme` and `refreshThemes` are `useCallback`s over the
  // provider's query objects, which are new on every provider render. So this
  // re-registers often — harmless (last-write-wins, and the identity-check disposer
  // means a stale cleanup cannot blank the slot), and re-registering is what keeps
  // the closed-over query observers current.
  useEffect(
    () => registerThemeCommands({ setActiveTheme, refreshThemes, previewTheme }),
    [setActiveTheme, refreshThemes, previewTheme]
  );

  // Nothing has to be registered from React for a controller to refresh a cache: `RenamePanelModal`
  // and the Sidebar delete-connection cascade invalidate `getShellQuery` directly, and the MCP
  // `panel_resize` / rename-panel cascades reach the structure through `serverPush.controller.ts`.

  return null;
}
