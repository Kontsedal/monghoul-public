---
title: Known gaps left open
type: decision
covers:
  - docs/security-model.md @09ba51b9cc9c
edges:
  - {type: related, target: secrets-key-in-os-keychain.md}
  - {type: related, target: ../modules/write-protection.md}
  - {type: documented-in, target: ../../docs/teammate.md}
last_verified: 2026-12-23
confidence: high
---

# Known gaps left open

A gap on this page is a risk to data, to secrets or to a stated guarantee that the project knows of
and chose to leave open. The entry keeps the choice findable after the task that raised it is
merged, and it says what would make the project look at it again. A gap with no entry here has
not been accepted.

## When to add an entry

Add an entry when a person accepts such a risk, after it was stated to them in one plain sentence.
[`docs/teammate.md`](../../docs/teammate.md#where-to-hold-and-where-to-yield) says when an agent
stops and asks for that acceptance.

- A design choice with no risk to data, secrets or a guarantee goes on its topic's decision page.
- A bug goes to the issue tracker.
- A question that still waits for an answer goes to [questions](../questions.md).

## The form of an entry

Each entry is a heading and four fields.

| Field | What it holds |
|---|---|
| The gap | One plain sentence: what can go wrong, and for whom. Link the code or the page that states it. |
| Accepted by | Who accepted it, and where: a pull request, an issue or a published page. |
| Date | The date of the acceptance, `YYYY-MM-DD`. |
| What reopens it | The change or the fact that makes the project look at the gap again. |

When a gap is closed, delete its entry in the change that closes it.

## Entries

### The known limits of the security model

- **The gap**: each item under [Known limits](../../docs/security-model.md#known-limits) in the
  security model. That page states each limit and names the file behind it. This entry does not
  restate them.
- **Accepted by**: the project, in its published security model.
- **Date**: 2026-12-19
- **What reopens it**: a change to a file that the security model names for a limit, or a report
  under [`SECURITY.md`](../../SECURITY.md).
