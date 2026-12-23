/**
 * Names both modal catalogs; imported only by the two window modules. Done here rather than in
 * `trpc.tsx`, which `main.tsx` awaits before its first render, so the catalogs load in the `app`
 * and `detachedWindow` chunks after the shell paints.
 *
 * The catalogs name three windows statically and a loader for the rest. `ModalProvider` waits for a
 * window's view and controller before it stacks it, so no window shows a blank frame.
 *
 * `ModalProvider` refuses a modal it cannot resolve, so the installs must run before the first
 * `openModal`; they do, because every trigger lives in a window's tree. A detached window never
 * loads `app.tsx`, so it imports this itself. Nothing in the controller tree names a catalog, so
 * tests that build a root do not load the modal controllers and Monaco.
 */
import { MODAL_CONTROLLERS } from '@renderer/workspace/modals/controllerCatalog';
import { installModalControllers } from '@renderer/workspace/modals/controllerRegistry';
import { installModalLoader, installModalResolver } from './modalSystem';
import { loadRegistryModal, resolveRegistryModal } from './registry';

installModalControllers(MODAL_CONTROLLERS);
installModalResolver(resolveRegistryModal);
installModalLoader(loadRegistryModal);
