/**
 * Every UI service the bridge registers needs its React provider mounted ABOVE the bridge.
 *
 * `serviceBridge.tsx` calls a `use*` hook per service and hands the result to `register*Service`.
 * If the matching provider is not in the tree above it, the hook silently returns its context
 * default — a no-op — and `serviceBridge.client.test.tsx` still passes, because that file mocks the
 * providers. So does every controller test, because those use fake deps. The failure appears only
 * in the shipped app, as a dialog that never opens.
 *
 * `trpc.tsx` is the composition root and has no test of its own (rendering it means booting the
 * tRPC client, the olas root, the theme layer and the modal registry). The parse of its JSX is the
 * cheap guard: each provider element must hold the `<ServiceBridge />` element, so a provider
 * dropped or moved below the bridge in a refactor fails here.
 *
 * Same shape as `platform/__tests__/eventBus.client.test.ts`: see `sourceText.ts` for why a handful of properties are
 * asserted on the source rather than on behavior.
 */

import { readRendererFile } from '@tests/helpers/client/sourceText';
import { type Node, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';
import { describe, expect, it } from 'vitest';

const bridge = readRendererFile('serviceBridge.tsx');
const root = readRendererFile('trpc.tsx');

/**
 * The provider that owns each hook the bridge consumes — all eleven of them.
 *
 * `useKeybindings` is the only one that THROWS when its provider is missing (`useKeybindings.ts:8`);
 * the other nine fall back to a context default and fail silently, which is what this file is for.
 */
const PROVIDERS: Record<string, string> = {
  useConfirm: 'ConfirmProvider',
  usePasswordPrompt: 'PasswordPromptProvider',
  useMutationReview: 'MutationReviewProvider',
  useCloseMutationReview: 'MutationReviewProvider',
  useModals: 'ModalProvider',
  useToast: 'ToastProvider',
  useShowTip: 'TipProvider',
  useOfferTip: 'TipProvider',
  useDrawer: 'DrawerProvider',
  useFeatureVisibility: 'FeatureVisibilityProvider',
  useKeybindings: 'KeybindingProvider',
  useTheme: 'ThemeProvider'
};

/** Each JSX element of the file by its tag name, with its range. */
function elements(file: SourceFile): Array<{ name: string; node: Node }> {
  return [...file.nodes()]
    .filter((node) => node.type === 'JSXElement')
    .map((node) => ({ name: String((node.openingElement as Node).name?.name), node }));
}

/** Whether an element named `outer` holds an element named `inner`. */
const holds = (file: SourceFile, outer: string, inner: string) =>
  elements(file).some(
    (a) =>
      a.name === outer &&
      elements(file).some(
        (b) => b.name === inner && a.node.start < b.node.start && b.node.end <= a.node.end
      )
  );

/** The hooks the bridge calls, React's own left out. */
const hooksOf = (file: SourceFile) =>
  [...new Set(file.calls.filter((name) => /^use[A-Z]/.test(name)))].filter(
    (hook) => !/^use(Effect|Memo|Callback|Ref|State|Id|Context|Layout)/.test(hook)
  );

describe('the app root mounts what the service bridge consumes', () => {
  it('has a known provider for every hook the bridge calls, and calls every one', () => {
    // Guards the MAP, not the tree: a new `useSomething()` in the bridge with no entry here would
    // otherwise be checked against nothing.
    expect(hooksOf(bridge).sort()).toEqual(Object.keys(PROVIDERS).sort());
  });

  it.each(Object.entries(PROVIDERS))(
    'mounts %s → %s above the ServiceBridge',
    (_hook, provider) => {
      expect(holds(root, provider, 'ServiceBridge')).toBe(true);
    }
  );

  // The review's Show Diff draws the Monaco diff pane, which reads the theme. Outside the
  // ThemeProvider it throws "useTheme must be used within a ThemeProvider" and the review closes.
  it('mounts the review inside the theme', () => {
    expect(holds(root, 'ThemeProvider', 'MutationReviewProvider')).toBe(true);
  });

  it('the nesting check fails a provider beside the bridge rather than above it', () => {
    const planted = sampleSource(
      'src/renderer/x.tsx',
      'const tree = <ThemeProvider><ToastProvider /><ServiceBridge /></ThemeProvider>;'
    );
    expect(holds(planted, 'ThemeProvider', 'ServiceBridge')).toBe(true);
    expect(holds(planted, 'ToastProvider', 'ServiceBridge')).toBe(false);
  });
});
