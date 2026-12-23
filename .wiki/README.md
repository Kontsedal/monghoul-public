# The Monghoul wiki

This folder holds what the code does not say about itself. That is why a design is the way it is,
the flows that cross many files, and the traps that cost someone a day. Each page names the source files it
describes, and the people and agents who change those files keep the page true.

It is for anyone who changes Monghoul. That is a contributor who is new to the code, a maintainer
who returns after a month, or a coding agent that starts each session with no memory. User
documentation is elsewhere: [`../FEATURES.md`](../FEATURES.md) lists what the app does.

## The app in one picture

```
Tauri shell (Rust, src-tauri/)       the window, native dialogs, deep links, the updater
 ├─ starts ─► Bun sidecar (src/sidecar/)     database clients, the local SQLite store, MCP
 └─ shows ──► React renderer (src/renderer/) the UI, in a webview
                 └─ calls the sidecar with tRPC over HTTP, with a token from the shell
```

[overview.md](overview.md) explains each part, and [glossary.md](glossary.md) defines the app's
own words. If you are new to the code, read the overview first. To make a first change, go to
[how-to](guides/how-to.md), which has the steps for the common ones.

## Where to start

Open [index.md](index.md), the router. It sends a question to one map, and the map lists every page
of that area with the question each page answers. Three examples:

- "Where does a query result go before the grid shows it?" leads to the MongoDB map, then to [a-result-reaches-the-renderer-only-through-storage](pitfalls/a-result-reaches-the-renderer-only-through-storage.md).
- "How do I add a column to the store?" leads to the storage map, then to [how-to-sidecar](guides/how-to-sidecar.md#a-store-column).
- "Why can a source file not exceed 800 lines?" leads to the testing map, then to
  [no-source-file-over-800-lines](decisions/no-source-file-over-800-lines.md).

If you start from a source file, run `bun run wiki:for -- <path>`. It prints the pages that
describe that file.

## The words of the wiki

- A **cover** is a source file that a page describes. A page lists its covers in its front matter.
- A **stamp** is the git hash of a covered file, written next to the cover when someone checked
  the page against that file: `src/sidecar/api.ts @597ad878d75c`.
- **Drift** means a covered file changed after its stamp. The page may still be right, but it
  has not been checked against the new file.
- **Confidence** is `high`, `medium` or `candidate`. It says how sure the author is of the page.
- A **candidate** is a page in `candidates/` that someone inferred and that is not confirmed yet.
- A **map** is a page in `maps/` that lists the pages of one area, one line a page.

## Add or correct a page

1. Find the page. Use the router, or `bun run wiki:for -- src/sidecar/api.ts`.
2. Read the covered files, then fix the page. For a new page, copy the front matter from
   [AGENTS.md](AGENTS.md#front-matter) and pick the folder by type (`modules/`, `flows/`,
   `decisions/`, `pitfalls/`, `guides/`).
3. For a new page, add one line to one map: the link, then the question the page answers.
4. Run `bun run wiki:stamp -- .wiki/modules/your-page.md`. It writes the hash of each cover and
   today's date. Stamp only a page you checked against its covers.
5. Run `bun run wiki:lint` and fix every blocking finding.

Not sure a claim is true? Put the page in `candidates/` with `confidence: candidate`. A bug or open
task that you find but do not fix goes to the repository's issue tracker, not into the wiki.

## What CI blocks, and what it only reports

`bun run wiki:lint` is a CI step. It fails only on a finding you can fix in your pull request:

| Blocks the build | Printed as advice |
|---|---|
| front matter that does not read, or a value outside the schema | `last_verified` older than 180 days |
| a link, edge, cover or source path that names nothing | a drifted cover |
| a content page in no map, or in two | a cover with no stamp |
| a map line to a page that is not content | a page over 40 KB |
| `index.md` over 8 KB, or a map over 12 KB | a page that no other content page links to |
| a stamp that names no blob in the repository | a line range in the body past the end of its file |
| a date or struck-through text in the prose of a page | a map line over 110 characters, a branch journal |

`bun run wiki:lint --strict` makes the advice fail too. The maintainer runs it before a release.

## More

- [AGENTS.md](AGENTS.md): the protocol an agent follows, and the full page schema.
- [maps/README.md](maps/README.md): the fixed question set that tests the router and the maps.
- [misses.md](misses.md): each time the wiki failed a reader. Add a line when it fails you.
- [branches/README.md](branches/README.md): how a task keeps a journal on its branch.
