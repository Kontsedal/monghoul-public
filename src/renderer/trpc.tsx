/**
 * The app's provider stack. Every cache is olas, and every sidecar call goes through the vanilla
 * client in `client.ts`, so there is no `QueryClient` or `@trpc/react-query`: just the imperative
 * UI providers and `OlasProvider`. The nesting order matters: `ServiceBridge` publishes the toast,
 * modal, confirm, tips, theme, keybinding, drawer and feature services into olas, so it renders
 * inside every provider it reads.
 */
import { OlasProvider } from '@kontsedal/olas-react';
import { ConfirmProvider } from '@renderer/features/modals/prompts/confirmModal';
import { MutationReviewProvider } from '@renderer/features/modals/prompts/mutationReview';
import { PasswordPromptProvider } from '@renderer/features/modals/prompts/passwordPrompt';
import { TipProvider } from '@renderer/features/tips';
import { ModalProvider } from '@renderer/workspace/modals/modalSystem';
import { ToastProvider } from './components/toast';
import { ToastActionShortcut } from './components/toast/toastActionShortcut';
import { DrawerProvider } from './contexts/drawerContext';
import { FeatureVisibilityProvider } from './featureVisibility/featureVisibilityContext';
import { KeybindingProvider } from './keybindings/keybindingProvider';
// Type-only: `main.tsx` builds the root and passes it in, so this module must not pull the
// controller tree into its own chunk — it is on the path to a first paint and the tree is not.
import type { createAppRoot, createDetachedRoot } from './root';
import { ServiceBridge } from './serviceBridge';
import { ThemeProvider } from './theme';

export function TRPCProvider({
  children,
  root
}: {
  children: React.ReactNode;
  /**
   * The olas root, built by `main.tsx` (`createAppRoot()`, or `createDetachedRoot({ tabId })` for a
   * detached window). A prop because building it in `main.tsx` fires the shell's batched request
   * while this chunk is still loading. Built outside React, StrictMode cannot construct it twice
   * (`.wiki/pitfalls/olas-strictmode-construction.md`); it lives as long as the document.
   */
  root: ReturnType<typeof createAppRoot> | ReturnType<typeof createDetachedRoot>;
}): React.JSX.Element {
  return (
    <OlasProvider root={root}>
      <ToastProvider>
        <TipProvider>
          <ConfirmProvider>
            <PasswordPromptProvider>
              <ThemeProvider>
                {/* Inside the theme: its Show Diff draws the Monaco diff pane, which reads the
                      theme. Still above `ModalProvider`, on its own layer. */}
                <MutationReviewProvider>
                  <KeybindingProvider>
                    {/* No `resolveModal` prop: the catalog is installed by
                          `workspace/modals/install.tsx`, which the two window modules import so that
                          drawing the shell does not wait on every modal component. */}
                    <ModalProvider>
                      <DrawerProvider>
                        <FeatureVisibilityProvider>
                          {/* Publishes every UI service to olas controllers, and renders nothing.
                              Must sit inside ALL nine providers whose hooks it calls — a missing
                              one makes its hook return a context default, so the service registers
                              as a silent no-op. `src/renderer/__tests__/appProviders.client.test.ts` pins
                              the set; `useKeybindings` is the only one that would throw. */}
                          <ServiceBridge />
                          <ToastActionShortcut />
                          {children}
                        </FeatureVisibilityProvider>
                      </DrawerProvider>
                    </ModalProvider>
                  </KeybindingProvider>
                </MutationReviewProvider>
              </ThemeProvider>
            </PasswordPromptProvider>
          </ConfirmProvider>
        </TipProvider>
      </ToastProvider>
    </OlasProvider>
  );
}
