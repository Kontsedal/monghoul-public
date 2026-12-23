/**
 * The F seam, proven.
 *
 * `BRANCHES.md` marks a family of branches **F**: reachable only through a seam, because no
 * arrangement of a real sidecar creates the condition. This file drives branches of it so the
 * inventory's F rows stop being promises.
 *
 * **A procedure that rejects.** Most error branches have a real trigger and should use it
 * (mechanism E; `driveMechanisms.client.integration.test.ts` does). The residue does not: `tab.execute`
 * REJECTING is a different event from a query returning an error result, which is what an
 * unparseable query produces, so the toolbar's `Failed to execute query` toast has no cheap
 * real condition at all. `harness.faults` is a link on the real client, so every call that is
 * not explicitly failed still goes over real HTTP.
 *
 * The same link also HOLDS a call open (`holdNext`), which is a seam for a different kind of
 * unreachable thing: not a value, a *window*. A loading flag over a real round trip is
 * milliseconds wide and a cold olas cache entry exists once per process (trap 27), so the three
 * cases below are what back the loading-arm pins elsewhere in the suite.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and
 * `bun run test:client:integration`.
 */

import {
  arrangeConnection,
  type ConnectedCollection,
  openCollectionTab,
  queryTabMember
} from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { type SeededCollection, seedCollection } from '@tests/clientIntegration/mongo';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const COLLECTION = 'invoices';
const SEED = [{ _id: 'i1', total: 10 }];

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let tabId: string;

beforeAll(async () => {
  fixture = await seedCollection('faults', COLLECTION, SEED);
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'faults',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  tabId = await openCollectionTab(harness, target);
}, 90_000);

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

describe('F — a procedure that rejects, through the fault link', () => {
  it('turns a rejected `tab.execute` into the toolbar’s error toast and releases the gauge', async () => {
    const member = queryTabMember(harness, tabId);
    harness.faults.observed.length = 0;
    harness.fakes.toasts.length = 0;

    harness.faults.failNext('tab.execute', new Error('sidecar said no'));
    await member.queryToolbar.onExecute();

    // `executeMutation`'s `onError` prefix — a branch an invalid QUERY cannot reach, because
    // that resolves and comes back as `result.error` (`driveMechanisms.client.integration.test.ts`).
    await waitFor(() => harness.fakes.toasts.length > 0, { label: 'execute error toast' });
    expect(harness.fakes.toasts.at(-1)?.level).toBe('error');
    expect(harness.fakes.toasts.at(-1)?.message).toContain('Failed to execute query');

    // The `.finally` released the fast-path flag, so the toolbar is not stuck executing.
    await waitFor(() => member.queryToolbar.isExecuting.peek() === false, {
      label: 'executing flag released'
    });
    // The op reached the link and stopped there: one observation, and no result on the record
    // (the fault link sits ahead of the batch link, so nothing went over the wire for it).
    expect(harness.faults.observed.filter((o) => o.path === 'tab.execute')).toHaveLength(1);
    expect(member.resultViewer.tab.peek().result?.value).toBeUndefined();
  });

  it('is one-shot: the next execute goes over real HTTP and returns the documents', async () => {
    const member = queryTabMember(harness, tabId);

    // The same command, no fault armed — the proof that the seam is a link on a real client
    // and not a fake one. A `failNext` that leaked would show up here as a second failure.
    await member.queryToolbar.onExecute();

    await waitFor(() => member.resultViewer.documentCount.peek() === SEED.length, {
      label: 'execute-complete after the fault cleared'
    });
    expect(member.resultViewer.collectionName.peek()).toBe(COLLECTION);
  });

  it('HOLDS a call open, and `release()` finishes it with the sidecar’s own answer', async () => {
    const member = queryTabMember(harness, tabId);
    harness.fakes.toasts.length = 0;

    // The third thing the link can do to a call: not answer it yet. A loading FLAG over a
    // real round trip is a few milliseconds wide, so without this there is no honest moment
    // to assert one in — see the roles case in `userManagement.client.integration.test.ts`, which is the branch
    // this was built for.
    // The previous case already left this tab holding the same documents, so "the rows are
    // there" cannot tell the released answer from the old one (trap 22's family). The RECORD
    // is deserialized fresh off every `tab:execute-complete`, so its identity can.
    const resultBefore = member.resultViewer.tab.peek().result;

    const hold = harness.faults.holdNext('tab.execute');
    const executing = member.queryToolbar.onExecute();

    await waitFor(() => member.queryToolbar.isExecuting.peek() === true, {
      label: 'the executing flag'
    });
    // …and it STAYS up, which is the property `waitFor` alone cannot tell from a race: the
    // request has not gone out at all while the hold stands.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(member.queryToolbar.isExecuting.peek()).toBe(true);
    expect(harness.fakes.toasts).toEqual([]);

    hold.release();
    await hold.settled;
    await executing;

    // Released, not substituted: the documents are the sidecar's, over real HTTP with the
    // real transformer, so the case still tests the contract for the call it delayed.
    await waitFor(
      () => {
        const result = member.resultViewer.tab.peek().result;
        // Both halves, because the record moves TWICE per execution: the start is a push of
        // its own (`executing: true`) and satisfies the identity check on its own.
        return result !== resultBefore && result?.executing === false;
      },
      { label: 'the released execution' }
    );
    expect(member.resultViewer.documentCount.peek()).toBe(SEED.length);
    expect(member.queryToolbar.isExecuting.peek()).toBe(false);
    expect(harness.fakes.toasts.some((toast) => toast.level === 'error')).toBe(false);
  });

  it('rejects a held call with `fail()`, and does not leak into the next one', async () => {
    const member = queryTabMember(harness, tabId);
    harness.fakes.toasts.length = 0;

    const hold = harness.faults.holdNext('tab.execute');
    const executing = member.queryToolbar.onExecute();
    await waitFor(() => member.queryToolbar.isExecuting.peek() === true, {
      label: 'the executing flag'
    });

    hold.fail(new Error('sidecar gave up'));
    await hold.settled;
    await executing;

    // The same landing as `failNext`, reached the other way round — the rejection is
    // `TRPCClientError.from`, so `executeMutation`'s `onError` prefix fires as it does above.
    await waitFor(() => harness.fakes.toasts.length > 0, { label: 'the held-call error toast' });
    expect(harness.fakes.toasts.at(-1)?.message).toContain('Failed to execute query');
    expect(member.queryToolbar.isExecuting.peek()).toBe(false);

    // One-shot, like every other arm of this seam: nothing is held now, so this one runs to
    // the sidecar with no release at all. (A hold that leaked would hang here until the
    // suite's timeout, which is how this assertion earns its place.)
    harness.fakes.toasts.length = 0;
    await member.queryToolbar.onExecute();
    await waitFor(() => member.resultViewer.documentCount.peek() === SEED.length, {
      label: 'the unheld execution after it'
    });
    expect(harness.fakes.toasts.some((toast) => toast.level === 'error')).toBe(false);
  });

  it('lets `clear()` release a hold a case forgot', async () => {
    const member = queryTabMember(harness, tabId);

    // Every file's `beforeEach` calls `clear()`, so a hold left standing must not be able to
    // wedge the file that follows it. It releases rather than fails: a call the test stopped
    // caring about is not evidence of anything, and a rejection would invent some.
    harness.faults.holdNext('tab.execute');
    const executing = member.queryToolbar.onExecute();
    await waitFor(() => member.queryToolbar.isExecuting.peek() === true, {
      label: 'the executing flag'
    });

    harness.faults.clear();
    await executing;
    await waitFor(() => member.queryToolbar.isExecuting.peek() === false, {
      label: 'the cleared hold'
    });
    expect(member.resultViewer.documentCount.peek()).toBe(SEED.length);
  });

  it('proves a branch that returns BEFORE the wire, with `observed`', async () => {
    const member = queryTabMember(harness, tabId);
    harness.faults.observed.length = 0;

    // `onExecute` bails when the tab has no target (`queryToolbar.controller.ts:410`). Drop
    // the target over the wire and the guard fires — with nothing sent for the execute
    // itself, which is what `observed` is for.
    await harness.trpc.tab.updateTarget.mutate({ id: tabId, connectionId: '', dbName: '' });
    await waitFor(() => member.resultViewer.tab.peek().connectionId === '', {
      label: 'target cleared'
    });

    await member.queryToolbar.onExecute();

    expect(harness.faults.observed.some((o) => o.path === 'tab.execute')).toBe(false);
  });
});
