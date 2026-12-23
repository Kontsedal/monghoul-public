/**
 * The tab-record controller (`workspace/tabs/tabRecordController.ts`).
 *
 * It is thirty lines and two branches, and both of them are the **once-shown latch**, so this
 * file is small on purpose and pointed at exactly that: `markdown` and `json-viewer` tabs are the
 * two kinds still served by the shim (`tabMemberFactory.ts`), their React views read the record
 * through it, and nothing else in this suite constructs one.
 *
 * The latch is what closes the detach trap: an olas subscription with `enabled: false` DETACHES
 * (`data` and `error` go `undefined`), so a shown tab going inactive must not flip the gate
 * back, or the panel blanks. That asymmetry is the subject here: `setActive(true)` latches,
 * `setActive(false)` is a no-op, and a tab that has never been shown is not fetched at all.
 *
 * One more thing: **the latch is only half of what opens a background tab.** The collection's
 * parking driver has already SUSPENDED every non-active member (`tabCollection.ts`), and a
 * suspended member is woken by no cascade, so `setActive(true)` on its own still fetches
 * nothing. The tab has to be activated, and the resume re-acquires the entry *because* the latch
 * is a signal that survived the suspend.
 *
 * **Two roots, deliberately.** `initialActive` is peeked off the shell at construction
 * (`appController`'s `isTabInitiallyActive`), so the only way to hold a member whose seed is
 * `false` is to arrange the tabs first and build the tree afterwards, which is what a window
 * reopening on a restored workspace does. Both roots share the file's sidecar.
 *
 * Needs `bun run test:client:integration`; nothing here touches Mongo.
 */
import { bindFor } from '@renderer/data/queries/rootQueries';
import { tabGetQuery } from '@renderer/data/queries/tab';
import type { TabRecordApi } from '@renderer/workspace/tabs/tabRecordController';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let harness: IntegrationHarness;
/** Added first, so the second tab takes the panel's active slot away from it. */
let backgroundTabId: string;
let activeTabId: string;

function recordMember(h: IntegrationHarness, tabId: string): TabRecordApi {
  const member = h.root.api.tabs.get(tabId);
  if (!member || !('setActive' in member)) {
    throw new Error(`tab ${tabId} is not a record member`);
  }
  return member as TabRecordApi;
}

/** How many times `tab.get` crossed this harness's wire (trap 31 — the log is per harness). */
function tabGets(h: IntegrationHarness): number {
  return h.faults.observed.filter((op) => op.path === 'tab.get').length;
}

/**
 * `tabGets` once it has stopped moving — the baseline for a "no further fetch" assertion.
 *
 * A freshly booted root fetches the record for whichever tab IS active, and that request is in
 * flight while a background member is being inspected. Reading the counter before it settles gives
 * a baseline the app then walks past for reasons the test is not about.
 */
async function settledTabGets(h: IntegrationHarness): Promise<number> {
  let previous = -1;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const current = tabGets(h);
    if (current === previous) return current;
    previous = current;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return tabGets(h);
}

beforeAll(async () => {
  harness = await createIntegrationHarness();
  await waitFor(() => harness.root.api.tabs.items.peek().length >= 0, {
    label: 'the tab collection'
  });

  const background = await harness.trpc.tab.addMarkdown.mutate({
    title: 'notes',
    content: '# the background tab'
  });
  backgroundTabId = background.id;
  // A second markdown tab, added second so it takes the panel's active slot. A JSON viewer
  // shares the same shim, but no procedure creates one.
  const active = await harness.trpc.tab.addMarkdown.mutate({
    title: 'payload',
    content: '# the active tab'
  });
  activeTabId = active.id;

  // Both arrive on `workspace:tab-added`; nothing is refetched by hand.
  await waitFor(
    () =>
      harness.root.api.tabs.items.peek().some((item) => item.key === backgroundTabId) &&
      harness.root.api.tabs.items.peek().some((item) => item.key === activeTabId),
    { label: 'both record members' }
  );
}, 120_000);

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
});

describe('the tab-record shim', () => {
  it('hands the active tab its record, and an inactive turn does not take it away', async () => {
    const member = recordMember(harness, activeTabId);

    // Constructed active (it is the panel's active tab), so the gate is open from the start.
    // `isLoading` is in the predicate rather than asserted after it: the record arrives with the
    // fetch and the flag clears with the subscription settling, which is a tick a slower runner
    // can land between (CI-only failure, 2026-08-19).
    await waitFor(() => member.tab.peek()?.id === activeTabId && !member.isLoading.peek(), {
      label: 'the record'
    });
    expect(member.isError.peek()).toBe(false);
    expect(member.tab.peek()?.type).toBe('markdown');

    // The latch is never un-set: this is the detach trap, and the record has to survive it.
    // (Parking an inactive-but-open tab is the appController's `suspendItem` driver's job.)
    member.setActive(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(member.tab.peek()?.id).toBe(activeTabId);
    expect(member.isError.peek()).toBe(false);

    // And `setActive(true)` on a tab that is already latched changes nothing.
    member.setActive(true);
    expect(member.tab.peek()?.id).toBe(activeTabId);
  }, 60_000);

  it('does not fetch a tab that has never been shown, until it is', async () => {
    // A second tree over the same sidecar: the background tab is not the panel's active one, so
    // this root seeds its member's latch `false` — the `props.initialActive ?? false` seed with a
    // real `false` in it, which the first root cannot produce for a tab it created active.
    const reopened = await createIntegrationHarness();
    try {
      await waitFor(
        () => reopened.root.api.tabs.items.peek().some((item) => item.key === backgroundTabId),
        { label: 'the restored member' }
      );
      const member = recordMember(reopened, backgroundTabId);

      // Detached: no record, no error, and — the part that matters for a restored workspace with
      // twenty tabs in it — no request for the row either.
      expect(member.tab.peek()).toBeUndefined();

      // The baseline is captured once the wire has gone QUIET, not the moment the member appears.
      // This root has just booted, and its own ACTIVE member's `tab.get` is in flight while this
      // one is being inspected — so a count taken too early keeps rising under the `toBe(before)`
      // assertions below. It read `2` against a `before` of `1` on CI and never here (2026-08-19).
      const before = await settledTabGets(reopened);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(member.tab.peek()).toBeUndefined();
      expect(tabGets(reopened)).toBe(before);

      // `setActive(false)` is the guard's false arm: it does not open the gate.
      member.setActive(false);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(member.tab.peek()).toBeUndefined();
      expect(tabGets(reopened)).toBe(before);

      // **The latch alone is not enough, and this is the part worth pinning.** The parking
      // driver has SUSPENDED this member — it is not its panel's active tab — and a suspended
      // member is woken by no cascade (`tabCollection.ts:169-175`, the no-auto-resume contract).
      // So `setActive(true)` opens `enabled` and still fetches nothing.
      member.setActive(true);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(member.tab.peek()).toBeUndefined();
      expect(tabGets(reopened)).toBe(before);

      // Activating the tab is what resumes it, and the resume re-acquires the entry BECAUSE the
      // latch is a signal that survived the suspend — which is the whole argument in that
      // controller's header, driven here in the order the app produces it.
      await reopened.trpc.tab.activate.mutate({ id: backgroundTabId });
      await waitFor(() => member.tab.peek()?.id === backgroundTabId, {
        label: 'the record after the first show'
      });
      expect(member.tab.peek()?.type).toBe('markdown');
      expect(tabGets(reopened)).toBeGreaterThan(before);
    } finally {
      await reopened.dispose();
    }
  }, 90_000);

  /**
   * The contract is that an unreadable record REPORTS, rather than sitting there as a blank tab
   * forever, and that a record the sidecar has already HANDED us wins over a read that failed
   * after it.
   *
   * `workspace:tab-added` seeds the body straight into the cache (`serverPush.controller.ts` does
   * `tabGetQuery.replace(tab.id, tab)`, no `tab.get` involved), and the case above shows that seed
   * leaves NO read in flight at all. So the failure has to be provoked deliberately: this one fails
   * the read with nothing racing it, through an invalidate that has no push behind it. A seed
   * followed by a read that fails after it does not happen; the case above says why.
   */
  /**
   * A tab that arrives on a push costs **no `tab.get`**, and that is the whole of what the seed
   * buys, not a race the seed wins.
   *
   * From the moment the push lands to 800ms after the member exists, the `tab.get` counter does not
   * move. The handler `replace`s the record into the cache before the collection has constructed
   * the member, so `createQuery` finds a fresh entry inside its 30s `staleTime` and never issues a
   * read. Nothing is in flight, so nothing is superseded. It also means a hold on `tab.get` parks
   * no call here: `hold.deliver` stays null, and awaiting `held.settled` would wait until the test
   * timeout.
   */
  it('costs no tab.get when the record arrives on the push that created it', async () => {
    // Its own sidecar so the counter is this case's alone (trap 31 — the log is per harness).
    const seeded = await createIntegrationHarness({ isolate: true });
    try {
      // A warm-up tab makes the push listener PROVABLY live before the counter is read. Without
      // it, "no read was issued" and "the push never arrived" are the same observation.
      const warm = await seeded.trpc.tab.addMarkdown.mutate({ title: 'warm', content: '# warm' });
      await waitFor(() => bindFor(seeded.trpc, tabGetQuery).peek(warm.id) !== undefined, {
        label: 'the warm-up seed'
      });
      const baseline = await settledTabGets(seeded);

      const created = await seeded.trpc.tab.addMarkdown.mutate({
        title: 'seeded',
        content: '# seeded'
      });
      await waitFor(() => bindFor(seeded.trpc, tabGetQuery).peek(created.id) !== undefined, {
        label: 'the seed'
      });
      await waitFor(() => seeded.root.api.tabs.items.peek().some((it) => it.key === created.id), {
        label: 'the member'
      });
      const member = recordMember(seeded, created.id);

      // The member is serving the pushed record, and was never loading on the way there.
      expect(member.tab.peek()?.id).toBe(created.id);
      expect(member.tab.peek()?.type).toBe('markdown');
      expect(member.isLoading.peek()).toBe(false);
      expect(member.isError.peek()).toBe(false);

      // Long enough for a fetch to have been issued and answered — the counter still has not
      // moved. Red with the seed deleted from the push handler: the member goes
      // `isLoading: true` with an uncached entry and the counter goes to `baseline + 1`, which
      // is a `tab.get` per tab for anything that opens tabs in bulk (MCP, a restored workspace).
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect(tabGets(seeded)).toBe(baseline);
      expect(member.tab.peek()?.id).toBe(created.id);
    } finally {
      await seeded.dispose();
    }
  }, 60_000);

  it('reports a record it cannot read as an error rather than as an empty tab', async () => {
    // Its own sidecar, because failing `tab.get` fails it for every member in the process.
    const broken = await createIntegrationHarness({ isolate: true });
    try {
      const created = await broken.trpc.tab.addMarkdown.mutate({
        title: 'unreadable',
        content: '# nope'
      });
      await waitFor(
        () => broken.root.api.tabs.items.peek().some((item) => item.key === created.id),
        {
          label: 'the member'
        }
      );
      const member = recordMember(broken, created.id);

      // Fail the read with NOTHING racing it: whatever the seed did or did not do has already
      // happened, and an invalidate is a fetch with no push behind it.
      broken.faults.failAlways('tab.get', new Error('workspace database is locked'));
      void bindFor(broken.trpc, tabGetQuery).invalidate(created.id);

      await waitFor(() => member.isError.peek() === true, { label: 'the failed read' });
      expect(member.isLoading.peek()).toBe(false);
      // The read really did fail, whatever the record happens to be holding.
      expect(tabGets(broken)).toBeGreaterThan(0);
    } finally {
      await broken.dispose();
    }
  }, 90_000);

  /**
   * The text goes through the root's save lane, so the member or its view can go away while it
   * saves. The next view starts from `latestContent`, because the record holds the older text
   * until a push or a refetch.
   */
  it('a markdown edit saves through the root, and the next view starts from it', async () => {
    const member = recordMember(harness, backgroundTabId);
    member.saveContent('# edited once');
    member.saveContent('# edited twice');
    expect(member.latestContent()).toBe('# edited twice');
    let stored: unknown;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      stored = await harness.trpc.tab.get.query({ id: backgroundTabId });
      if ((stored as { content?: string })?.content === '# edited twice') break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect((stored as { content?: string })?.content).toBe('# edited twice');
  }, 60_000);
});
