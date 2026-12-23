---
title: Open questions that only a person can answer
type: decision
covers: []
edges:
  - {type: related, target: decisions/known-gaps-left-open.md}
  - {type: documented-in, target: ../docs/teammate.md}
last_verified: 2026-12-19
confidence: high
---

# Open questions

A question on this page needs a person to answer it: a product choice, a priority, or a fact that
is not in the repository. A question that the code can answer does not belong here. Look it up
instead. A bug or a task goes to the issue tracker, because the wiki holds what is true and not a
list of work ([AGENTS.md](AGENTS.md), rule 8).

## The form of an entry

Each entry is a heading, phrased as the question, and three fields.

| Field | What it holds |
|---|---|
| Where it came from | A link to the page, the code or the pull request that raised it. |
| The answer recommended | The answer that the person who asked recommends, and why. Write "none yet" when the source gives none. |
| Asked | The date the question was first written down, `YYYY-MM-DD`. |

When a person answers, write the answer on the page it belongs to, such as a decision page or a
guide, and delete the entry in the same change.

## Questions

### Do the reasons on the architecture-stack page match the original decision?

- **Where it came from**: [architecture-stack](decisions/architecture-stack.md), the page that says
  why the app is a Tauri shell, a Bun server process and a React interface. Its reasons were
  inferred from the code and from `AGENTS.md`, so it stays at `confidence: medium`.
- **The answer recommended**: the person who made that choice confirms or corrects the reasons, and
  the page moves to `confidence: high`.
- **Asked**: 2026-05-18.
