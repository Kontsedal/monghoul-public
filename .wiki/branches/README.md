# Branch journals

A non-trivial task keeps a journal on its branch: the request as it was given, the approach, the
progress, and a short log of each working session. With it, a later session, another agent or
another person can open one file and resume the task where it stopped.

A journal is working memory, not an archive. It is removed in the branch's last commit before the
merge, and the pull request description carries the summary: what changed, what was decided, and
what is left. Git history keeps the journal for anyone who wants it later.

## The rule

1. **Start.** Copy [`_template.md`](_template.md) to `<branch>.md`, with each `/` in the branch
   name replaced by `-`: `feat/mcp-approval-copy` becomes `feat-mcp-approval-copy.md`. Paste the
   request word for word.
2. **Work.** At the start of each session, read the journal first. Keep **Progress** and
   **Approach** current as you learn. Before you stop, add a **Session log** entry that ends with
   "Next:".
3. **Finish.** Write the pull request description from the journal. Then delete the journal in the
   last commit of the branch.

`bun run lint:residue` fails on a tracked journal in this folder, and CI runs it on every pull
request, so a journal does not reach `main` by mistake. `bun run wiki:lint` reports a journal as
advice, and `--strict` fails on it. This folder keeps only this page and the template.

## What makes a journal worth reading

- **The request is verbatim.** Paste each message as a quote, including the corrections that came
  later. A paraphrase loses the constraint that caused a decision.
- **The approach states the rules you derived**, numbered, so the next session can follow them
  without working them out again.
- **The notes record checks of the tools themselves.** "I changed the covered file and the page
  showed as drifted" is worth more than "the linter works".
