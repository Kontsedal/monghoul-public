---
title: Only a bridge test sees a broken bridge between a controller and its view
type: pitfall
covers:
  - src/renderer/features/commandPalette/__tests__/commandPalette.bridge.client.test.tsx @1cb3681d1d2e
  - src/renderer/features/commandPalette/commandPalette.bridge.ts @ac010d6af66d
  - src/renderer/features/appMenuDrawer/__tests__/appMenuDrawer.bridge.client.test.tsx @9175faebebc2
  - src/renderer/platform/__tests__/eventBus.client.test.ts @4b3b2dbde82e
  - src/renderer/features/sidebar/__tests__/sidebar.controller.client.test.ts @d1c150d88e93
  - src/renderer/features/sidebar/__tests__/sidebar.bridge.client.test.tsx @8c72e50f2f75
  - src/renderer/features/clusterMonitor/slowQueries/slowQueries.bridge.ts @f9457394c54f
  - src/renderer/features/clusterMonitor/slowQueries/__tests__/slowQueries.bridge.client.test.tsx @776121a17dc5
  - src/renderer/features/clusterMonitor/slowQueries/__tests__/slowQueries.controller.client.test.ts @bb6ee3f48e3f
  - src/renderer/features/clusterMonitor/__tests__/clusterMonitor.controller.client.test.ts @43bdecada161
  - src/renderer/features/mongodbQuery/queryToolbar/queryToolbar.bridge.ts @409544d94302
  - src/renderer/features/mongodbQuery/queryToolbar/__tests__/queryToolbar.bridge.client.test.tsx @88222b0b0db1
  - src/renderer/features/mongodbQuery/aggregationBuilder/__tests__/aggregationBuilder.bridge.client.test.tsx @f22fc183bf81
  - src/renderer/results/__tests__/resultViewer.controller.client.test.ts @f606b1df16a9
  - src/renderer/features/footer/components/zoom/zoom.bridge.ts @946085630144
  - src/renderer/features/footer/components/zoom/__tests__/zoom.bridge.client.test.tsx @6f680e681b37
edges:
  - {type: uses, target: ../modules/logic.md}
  - {type: related, target: ../decisions/why-olas.md}
  - {type: related, target: olas-strictmode-construction.md}
  - {type: related, target: olas-enabled-detaches.md}
last_verified: 2026-12-23
confidence: high
---

# Only a bridge test sees a broken bridge between a controller and its view

A bridge joins a controller to its React view. The controller holds its state in signals of the olas
library. The `*.bridge.ts` file reads those signals, builds one `controller` object in a `useMemo`,
and gives it to a view wrapped in `memo()`. Read this page before you write or change a bridge or
its test.

The trap: a bridge that stops passing a value on breaks nothing you can see in the checks.

- The types pass, because a wrapped setter and a raw one have one signature.
- The controller's tests pass, because its methods work. The fault is that the view does not render
  again.
- The lint passes, because no rule says that a value must go through the bridge.

For example, `InterfaceDebloater` in the app menu gets three functions. Without
`useValue(api.featureVisibility)` its switch freezes, and only
`appMenuDrawer.bridge.client.test.tsx` fails.

So give each bridge a test that renders the real view through the real bridge and asserts on the DOM.
It goes in the `__tests__/` folder beside the bridge. These commands list the bridges and the bridge
tests:

```sh
find src/renderer -name '*.bridge.ts*' -not -path '*/__tests__/*' -printf '%f\n' | sed 's|\.tsx*$||' | sort
find src/renderer -path '*/__tests__/*' -name '*.bridge*.client.test.ts*' -printf '%f\n' | sed 's|\.client\.test\.tsx*$||' | sort
```

## The `useMemo` array must be complete

The view renders again only when the `controller` object is a new one. A value that is missing from
the `useMemo` array is frozen on screen until some other value in the array changes.

A value that can change while no other one does needs a test of its own. A value that always changes
together with another one needs none. Sort each entry before you write the test:

| The value changes | What to do |
|---|---|
| alone, always | Test it. |
| alone in some state | Test it in that state. |
| together with another at the start of a write, and alone when the write ends | Test it at the end of the write. |
| never without another one | Say in the bridge's header which one, and why. |

**Prove the last row, do not assume it.** Take the entry out of the array and run the tests. These
are ways in which a value that seemed tied to another one changes alone:

- A computed returns early and does not read its other inputs, as a date helper does with no date.
- A computed boolean stays the same while the number it is made from changes.
- A `ref` callback runs in a later React commit than the state that caused it.
- A write ends and nothing else in the record changes.

**A pending flag changes twice.** At the start of a write it changes with the optimistic patch, and
at the end it changes alone. Without it in the array, a button stays disabled after the write ends.
Hold the write, assert that the control is disabled, then end the write in a React commit of its own
(`queryToolbar.bridge.client.test.tsx`, `isSyncingFavorite`). React joins updates that land
together, so two results released at once hide the fault. `statusGate` in
`slowQueries.bridge.client.test.tsx` holds one of them back for this reason.

A flag that drives no control has nothing to test. Say so in the header.

## Choose an input that moves one signal

A test proves one subscription only when the test fails without that subscription. Typing `orders` in
the command palette changes the search text, the matches and the counts at once, so it proves none of
them. A trailing space changes the raw text and nothing else (*shows a keystroke that changes nothing
else, and keeps the filter* in `commandPalette.bridge.client.test.tsx`).

- **A derived flag hides the number under it.** Zoom from 100% to 110% flips `isDefault`, which
  renders the view anyway. Zoom from 105% to 110% changes the level alone
  (`zoom.bridge.client.test.tsx`).
- **A value that is a pure function of another cannot be tested apart.** Do not pass both. Pass the
  source, and let the view format it.

## Make sure the test can fail

Remove the thing you test, and watch the test go red. These are ways in which it stays green:

- **An empty fixture.** An empty pin list shows no pins, whether or not the pins reach the view. Use
  a non-empty one, and assert on what it draws.
- **A value equal to the start value.** Send a value that differs from the first one, after the first
  fetch has ended. Olas keeps the old object when a new payload is deep-equal, so a second equal
  payload changes nothing (*ignores a repeat of the same collectedAt* in
  `clusterMonitor.controller.client.test.ts`).
- **A fixture built again at each call.** Every payload is then new, and an effect can loop in a way
  the product does not. Keep payloads as module constants.
- **One `await` before "not called yet".** Any unrelated `await` satisfies it. Use the `drain()` helper
  of `sidebar.controller.client.test.ts`.
- **One direction of a swap.** To show that two flags are not mixed up, change each one in turn (*gives
  each section its own collapsed flag* in `sidebar.bridge.client.test.tsx`).
- **A mock that is too stable.** A hook that returns a new array at each render can loop through the
  bridge without end. A mock that returns one array hides that. Make the mock return a new one too.
- **A `rerender` that adds a provider.** It mounts the tree again, which refreshes everything. Keep
  the same wrapper (`aggregationBuilder.bridge.client.test.tsx`).
- **A count of calls behind a null check.** The check can swallow a second call. Move the clock over
  the boundary, and assert when the call lands.
- **A mutation that leaves another subscription in place.** The view still renders. Remove the
  subscription or the array entry itself.

## Compare identity, or count

A derived value can look right and still be wrong for `memo()`:

- A new `[]` at each read equals the shared empty array, but the view renders each time. Assert with
  `toBe` across a close, an open and a close (*is one stable empty array while no menu is open* in
  `sidebar.controller.client.test.ts`).
- A computed that reads one signal too many gives the right value and renders too often. Spy on a
  function its body calls, and assert the count (*does not re-evaluate when the connection list is
  refreshed under an open menu*).
- A computed that does not follow one of its inputs answers right once. Read it, change the input, and
  read it again (*re-mints the snippets submenu*).

## StrictMode applies only from the outside

`<StrictMode>` inside the `wrapper` option of the test library renders twice but does not run effects
twice, so a test of a second construction passes with nothing tested. Put `<StrictMode>` outermost,
as `main.tsx` does, and assert the premise first: *StrictMode must construct twice* in
`slowQueries.bridge.client.test.tsx`. Assert any other state the test sets up too, such as a paused
clock or a held promise.

## Events need a test of the send

An event with no listener, or a send that somebody deleted, raises no error. Collect the payload in a
test and assert on it. `eventBus.client.test.ts` scans the source for the old
`window.dispatchEvent(new CustomEvent(…))` form. It proves that the form is absent, and not that a new
event is sent.

## Modal bridges: test which key is bound to what

In most modal bridges no value changes alone, so there is little to test in the array. The fault that
ships is a setter bound to the wrong member of the same type, such as `setFilePath` bound to the
collection name. Call each setter through the view, and assert on the member it must change.

## Before you write "cannot be tested"

Look for a sequence of states in which the right and the wrong code differ. The view reset in
`resultViewer.viewSelection.ts` reads its default with `.peek()`, and a simple test cannot tell that
from `.value`. *THE TRAP (mechanism)* in `resultViewer.controller.client.test.ts` can: it subscribes
the effect, holds a change back, moves the default in that window, and then releases the change.

## Related

- [logic](../modules/logic.md): the controllers, and what a bridge passes to them.
- [olas-detached-setters](olas-detached-setters.md): a setter that passes the types and does nothing.
- [olas-strictmode-construction](olas-strictmode-construction.md): one-time work in a constructor.
- [olas-enabled-detaches](olas-enabled-detaches.md): the last sample must stay on screen after Pause.
- [tests-that-cannot-fail](tests-that-cannot-fail.md): other green tests that assert nothing.
