---
title: Release Log Style Guide
type: guide
covers:
  - release-logs/
  - WORKING_VERSION.txt @fbdbd31daaa3
edges:
  - {type: uses, target: releasing.md}
last_verified: 2026-12-22
confidence: high
---
# Release Log Style Guide

This page says how to write the release notes of Monghoul: their sections, their length and what
earns a line. Read it before you add a line to `release-logs/<version>.md`. The trap: the line is
written in the change that ships the behaviour, and it says what the user sees and not how the code
works.

## Who reads a release note

Two kinds of reader, and neither reads it to the end.

1. **Someone deciding whether to update.** They read the top of the page for about twenty
   seconds and stop. If they cannot tell what the release is about in that time, they close it.
2. **Someone who hit a bug.** They press Ctrl+F, type the word for the thing that was broken,
   and read one line. If their fix is buried inside a paragraph about a different fix, they
   conclude it is not fixed.

Every rule below serves one of those two people. Nothing in a release note is for the person who
wrote the code. That person already has the commit.

## Where release logs live

- One file per version at **`release-logs/<version>.md`**. Use the bare version, no prefix.
- Its contents are pasted verbatim into the GitHub Release. See [releasing](releasing.md) for the
  flow.
- **The open one is named by `WORKING_VERSION.txt`** (line 1, nothing else on it).

## Shape

```
Monghoul <version>

<summary — 60 to 120 words of plain prose>

## Highlights

- **Label** — One line.

## Before you update        (only when there is something to do)
## New
## Improved
## Performance
## Accessibility
## Fixed
### <Area>
## For MCP client authors   (only when a client has to change)
```

Omit any section that is empty. Give a section `###` area subsections once it passes roughly a
dozen items. In practice that is `Fixed` always, `Improved` on a big release.

| Section | What goes in it |
|---|---|
| **Highlights** | The 5–7 changes that would make someone glad they updated. Drawn from the whole release. |
| **Before you update** | Anything the reader must do or know first: a migration, a default that changed, a setting that resets. Rare. |
| **New** | Things that did not exist before. |
| **Improved** | An existing thing that works better — a reshaped flow, a clearer message, a control that gained a mode, visual and theming work. Not a bug. |
| **Performance** | Startup, memory, responsiveness. One number, not a benchmark dump. |
| **Accessibility** | Screen-reader semantics, keyboard reachability, contrast. |
| **Fixed** | Things that were broken, in `###` areas named after parts of the app. |
| **For MCP client authors** | Renamed literals, tool signatures, anything an assistant's config has to follow. Keep protocol vocabulary here and out of the rest of the note. |

There is no `Interface` section. Such a section grows past what anyone finishes, and it invites a
line for every two-pixel nudge. Visual work goes in `Improved` if a user would notice it, and
nowhere if they would not.

## The summary — required

- **60 to 120 words.** Three or four sentences of plain prose. No bullets, no bold, no headings.
- It answers: what is this release mainly about, what else is in it, and is there anything you
  need to know before updating.
- **It is not a feature list.** Highlights do that. The summary gives the release a point.
- Write it on release day, when the whole release is visible. It is the one part that cannot be
  written a commit at a time.

If a release has a dominant theme, the summary says so. Without it the reader has to read
everything to infer the theme.

## Highlights — required once there is a list to choose from

- **5 to 7 bullets.** Fewer than five and the section is not doing its job; more than seven and
  it is a second changelog.
- Chosen by "what would make someone glad they updated", never by how hard the work was.
- Each one **appears again** in its own section below. The repetition is deliberate: Highlights
  is a summary, not a place things are filed.
- **A note under 10 bullets does not get the section.** The gate does not ask for one either.
  Highlights are a selection, and 5 lines cannot be picked out of 1. A patch release that fixes one
  thing says what it fixed and stops. The summary is still written, because a reader has to learn
  in one paragraph whether the release is for them.

## The 200-character rule

**A bullet's description is one sentence and at most 200 characters.**

A sentence is not a length, so the limit counts characters too.

- **Label**: up to 55 characters and 9 words. It is a short *statement of what now works*, not a
  noun phrase. Write "A dragged tab lands where you dropped it", not "Tab drag improvements". The
  label is the line someone searching for their bug will match on, so it carries the symptom in
  positive form.
- **Description**: one sentence, present tense, 200 characters.
- **Escape hatch, up to 280 characters**: a second sentence, and only when it carries a
  *boundary* the reader could otherwise get wrong. A boundary is what the change does **not** cover.
  *"Copying out of a protected connection is untouched."* That is a boundary. An explanation of
  the mechanism is not, at any length. The gate allows 280 only when the text has a word such as
  `untouched`, `unaffected`, `unchanged` or `not covered`.
- If a bullet will not fit, it is usually two changes. Split it, or drop the half nobody
  searches for.

## What never goes in a bullet

1. **Why it broke.** Cache markers, timing, state propagation, control flow, "the position was
   worked out and then thrown away".
2. **Rendering mechanics.** CSS properties, opacity maths, repaint behaviour, "the same CSS
   property, and the bar won".
3. **Pixel measurements.** "a pixel and a half taller", "24 pixels tall with a 6-pixel corner".
4. **Internal names.** Function names, file names, tool-group slugs, `theme_create`. The one
   exception is `For MCP client authors`, where the literal is the point.
5. **Counts that only prove you looked.** "138 pairs, the worst at 2.25:1", "seven of them could
   not", "each of the fifty-one tools".
6. **Exhaustive lists of affected screens.** Name the most visible one, or say "across the app".
7. **Commentary and jokes.**
8. **The whole history of the bug.** One clause of "before", if the reader needs it to recognise
   their own symptom. Never a paragraph.

This detail belongs in the commit that made the change. The release note is not the archive.

## Voice

- **Present tense.** "Dialogs open on the first field", not "Dialogs will now open".
- **Second person when the reader acts.** "You can edit the query before it runs." Do not force
  "you" into every line.
- **Say the new behaviour first.** Reach for "no longer" only when the old symptom is the thing
  the reader will recognise as theirs.
- **Short words.** If a shorter word means the same thing, it is the right word.
- **One em-dash per bullet** — the one after the label. Not three more inside the sentence.
- **Name things the way the app names them.** If the window says AI Access, write AI Access.
- **Introduce an unfamiliar name once**, plain words first: "AI access lets assistants work with
  Monghoul over the Model Context Protocol (MCP)." After that, "assistant".
- No emoji, no exclamation marks, no "we're excited to".

## Only the important things

**A release note is not an inventory.** It does not list everything that changed, and it is not
incomplete for leaving things out. Its job is to tell someone what they are getting, not to
account for the cycle's work.

A change earns a line if you can answer yes to one of these:

- Would someone **tell a colleague** about it?
- Would someone have **filed a bug** about it?
- Does it change **what you can do**, or what you have to do?
- Would someone **search for it** after being bitten by it?

If the honest answer to all four is no, it has no line, however long it took to build.

### Things that routinely do not earn a line

- **Consistency work.** Sizes, spacing, alignment, colours matching across screens. Nobody
  notices any single one, and a reader does not want twelve of them. If the whole set is big
  enough to feel, it is one bullet.
- **Renames and relabels**, unless someone will go looking for the old name and not find it, or
  a client breaks.
- **Anything that only ever went wrong in unreleased code.** This applies to `Fixed` as much as to
  `Improved`. The test is not "is this feature new" but "did the broken behaviour ever ship?"
  A feature bullet describes what shipped, and that is all a reader gets.

  The test cuts through a feature. Copying a collection existed in an earlier release, so copying
  that bypasses write protection is a real fix. A new approval flow that fails in development never
  reached anyone, so it is not.

  When a bug in unreleased code is fixed by giving the feature a rule worth knowing, state the rule
  under `New`. A protected connection that demands an explicit override is such a rule. Do not
  state the bug under `Fixed`.
- **A control that gained a hover state, a spinner, an icon.**
- Anything a reader would have to be *told* to notice.

Nothing internal-only either: refactors, tests, wiki pages, dependency bumps, version bumps.

A bug found but **not** fixed gets no line. Its line goes into the log when it is fixed.

The one thing this bar never overrides is the retention list below.

## Mandatory retention

These always keep their own bullet. They are never merged into a neighbour, never dropped in a
release-day pass, and never softened until the reader cannot find them:

- data loss or corruption
- security or privacy
- silent failure, or a wrong answer presented as a right one
- a crash, or a failure to start
- a breaking change
- a regression someone reported

Retention is about behaviour that shipped. A data-loss bug written and fixed inside one cycle
never put anyone's data at risk, so it is not retained.

Write them short and precise, not vague. Embarrassment is not an editorial criterion. State the
symptom the reader would have seen and what is true now. Leave out the forensics, and leave out
anything that reads as instructions for exploiting it.

## Writing as work lands

The bullet is still written **in the commit that ships the change**. The person who fixed
it is the only one who knows what the user was seeing.

**But it is written to these rules from the start.** Somebody has to rewrite a 400-character bullet,
on the day with the least time for it. Write 200 characters and put the rest in the commit message.

Release day is then small: merge, drop, and add the summary and highlights.

1. **Drop the nits.** A pixel nudge, a casing change, a reworded message, a hover state. Each was
   worth fixing; none is worth a line.
2. **Merge within a surface.** Several bullets about one screen become one bullet about that
   screen. Renaming a database lost the validator, the cap, the view, the collation and the TTL.
   That is one fix to a user, not five.
3. **Check the claims.** A later commit may have changed what an earlier bullet promises.
4. **Then write the summary and the highlights**, which need the finished list to exist.

`git log vX.Y.Z..HEAD` is a cross-check for what the running log missed. It is not how the log is
produced.

## Targets

| | |
|---|---|
| Summary | 60–120 words |
| Highlights | 5–7 bullets, from 10 bullets up |
| Bullets, major release | 40–50 (the gate stops you at 50) |
| Bullets, patch release | under 25 |
| Label | 55 characters, 9 words |
| Description | 200 characters, 280 with a boundary sentence |
| Whole file | under 20 KB |

The 50 is a ceiling, not a target. It stops a wall of items, and it is loose enough that a large
release does not have to drop a fix somebody waits for.

**Do not use `<details>` to hit these.** A wall behind a click is still a wall, it renders
differently on GitHub and on the site, and folding is a way of not deciding. If something does
not earn a line, it does not get one.

Check the file with **`bun run lint:release-log`**, which enforces the mechanical rules. These are the
title, the summary, the highlights count, bullet and label length, banned pixel measurements,
emoji, section names and order, and file size. It cannot tell whether a bullet is interesting.
That part is yours.

**The log in development is held to the rules it can meet.** The version on line 1 of
`WORKING_VERSION.txt` is exempt from the summary and Highlights checks, because this page says
both are written once the list is final. It is not exempt from
the bullet cap. But a draft is measured against **100** rather than 50. That is the difference
between "this needs its editorial pass" (normal, and what the pass is for) and "nobody is
applying the bar at all". `--release` drops the draft exemption, so the version about to ship is
checked in full.

**A published note is exempt from the bullet cap, and from nothing else.** The logs older than
these rules are the exception: `GRANDFATHERED` in the script lists them, and the gate skips them.
The cap is a task, and
a published note has none left: applying the importance bar to it now would edit text people have
already read. The release-day pass is where the cap does its work, and that pass runs while the
note is still the version in development. The gate calls a note shipped when it has a `v<version>`
git tag or when its version comes before the version in development. So a clone with no tags
knows it too. It prints `(published)` beside it. This is an exemption, not a way to switch the cap
off.

## Rules

1. **Title** is `Monghoul <version>` — plain text, no `#` (GitHub Releases supplies its own).
2. **Summary** immediately under it, then **Highlights**, then the sections above in order.
3. **Each item** is `- **Label** — Description.`
4. **200 characters** for the description, 55 for the label.
5. **Present tense, user's perspective.** What changed and what it means, never how it was built.
6. **No emoji.**
