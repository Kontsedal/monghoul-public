---
title: A stale capture profile blames Storybook
type: pitfall
covers:
  - scripts/lib/browser/storybookHarness.ts @7b8a7de1969b
  - scripts/lib/browser/cdp.ts @0eb6b747893c
edges:
  - {type: related, target: ../guides/releasing.md}
  - {type: related, target: ../modules/tauri-shell.md}
last_verified: 2026-12-24
confidence: high
---

# A stale capture profile blames Storybook

Read this page before you change how a capture script starts its browser. A browser profile that a
capture run reuses can stop the Storybook preview from running at all. The error then names
Storybook and the story, and sends you to the app, the stories or the dev server, which are all
fine.

So `launchBrowser` in `scripts/lib/browser/storybookHarness.ts` makes a new, empty folder for each
run, `monghoul-shot-<pid>-<random>`. It lets the browser pick its debug port. It removes the folder
after a failure on the way up, at the end of the run, and on a Ctrl+C. Do not use a fixed path for
the profile. A fixed path that only one code path cleans up outlives every run that is killed or
that throws before its `finally`.

## What it looks like

Every story in the batch fails with the same line:

```
Marketing/Hero — FAILED: timed out waiting for the preview to leave its loading screen
Themes/Paper — FAILED: timed out waiting for the preview to leave its loading screen
```

The line comes from the first gate in `waitForStory`, which polls
`/sb-show-(main|errordisplay|nopreview)/.test(document.body?.className ?? '')`. The page loads and
the bundle does not run: the body exists, its class is empty, and the gate waits for the full 30
seconds. The server answers, and the same story URL renders when a browser with a fresh profile
opens it directly.

## What to do

One story that fails on its own is a problem of that story. When every story in a batch times out,
open one story URL in your own browser. If it renders there, the capture browser is at fault: check
that the script still starts it through `launchBrowser`. If it does not render, the preview bundle
is broken.

A run that was killed outright can leave its `monghoul-shot-` folder in the temp folder. No later
run reads it. Delete such folders only when no capture runs, because several runs can share one
machine and each one uses its folder while it works.
