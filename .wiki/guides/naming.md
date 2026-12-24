---
title: Naming Conventions
type: guide
covers:
  - src/
  - tests/
  - tests/rules/repo/folderSize.unit.test.ts @9b3b0f337091
  - tests/rules/repo/folderSize.baseline.ts @823827cb064b
  - scripts/dev/move-files.ts @8e277fabcdf8
  - scripts/dev/moveFiles/moveMap.ts @f726e08706b0
edges:
  - {type: related, target: client-architecture.md}
last_verified: 2026-12-22
confidence: high
---
# Naming Conventions

This page says how files and folders are named in this repository. Read it before you create, rename
or move one. The trap: Windows and macOS accept a path with the wrong case and Linux does not, so a
wrong name can pass on your machine and fail in CI.

> Renderer component **role-suffixes** (`*.controller.ts`, `*.view.tsx`, `*.types.ts`,
> `*.view.types.ts`, `*.bridge.ts`) are owned by [`client-architecture.md`](client-architecture.md).
> This file only summarizes them.

## One rule: paths are camelCase

**Every folder and every file under `src/` and `tests/` is camelCase.** No PascalCase and no
kebab-case. A component folder, a category folder, a React component, a one-class module and a test
all obey the same rule. Two kinds of file are outside the rule: ALL-CAPS notes beside a folder
(`README.md`, `BRANCHES.md`), and recorded data (fixtures, visual baselines), which keep the name of
the thing they record. Two folder names are outside it too: `__tests__`, which holds the tests
beside their subject, and `__snapshots__`, which Vitest names.

```
src/renderer/results/views/tableView/tableView.view.tsx
src/renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.controller.ts
src/sidecar/providers/mongodb/auth/strategies/scramAuthStrategy.ts
src/sidecar/dataTransfer/export/exportService.ts
```

**The file name is camelCase; the symbols inside are not.** `connectionsModel.ts` exports
`class ConnectionsModel`, `tableView.view.tsx` exports `TableView`, `authStrategy.ts` declares
`interface AuthStrategy`. A file name describes the module; the export keeps its own casing per the
language convention (PascalCase for classes, types and components; camelCase for functions).

Why one rule: an import specifier is then always derivable from the thing's name, and a mis-cased
path can't hide. Windows and macOS filesystems are case-insensitive, so `@renderer/components/Menu`
resolves locally long after the folder became `menu/`, and then fails on Linux CI. Removing the
casing decision removes the class of bug.

## Folders

| Kind | Case | Examples |
|---|---|---|
| Category / infrastructure folder | **camelCase** | `queries/`, `form/`, `databaseMap/`, `featureVisibility/`, `dataTransfer/` |
| Feature or component folder (one per feature or component) | **camelCase** | `footer/`, `mongodbQuery/`, `mcpModal/`, `chartView/` |
| Organizational subfolder inside a feature or component folder | **camelCase** | `modals/collection/`, `modals/dataTransfer/`, `results/values/`, `results/views/` |

**A feature folder holds both layers, and the file name decides the layer.** A feature's
controller and its view sit side by side in `src/renderer/features/<feature>/`, so the folder does
not say which layer a file is in. A `*.tsx`, `*.bridge.ts`, `use[A-Z]*.ts` or `*.view.*` file is
view-layer, and so is every file in `components/`, `primitives/`, `hooks/`, `contexts/` and
`stories/`. Every other `.ts` file is logic, and a logic file may not import a view-layer one
([client-architecture](client-architecture.md#file-kinds-and-the-boundary)). Name a file for the
layer it is in: a helper that builds JSX or imports a React hook is `.tsx`.

## Sub-folders

**A folder holds at most 20 files directly.** The files in `__tests__/` and `__snapshots__/` do
not count, and neither does an ALL-CAPS note such as `README.md`. A folder of 20 files still fits
on one screen with its sub-folders. A folder over the limit splits into sub-folders.

- **Name a sub-folder after a part a reader would name**: the browser, the console, `client/`,
  `catalog/`, `run/`, `writes/`. Never name it after a kind of file. No new folder under `src/` is
  named `utils`, `helpers`, `components`, `hooks`, `services`, `types`, `common` or `misc`.
- **A sub-folder holds at least 3 files.** A smaller group stays in its parent.
- **The root of a folder keeps** the entry points other folders import, the files that two or
  more sub-folders share, and the files that fit no group. In a feature folder, the entry points
  are `index.tsx` and the root controller with its `.types`, `.bridge`, `.view` and stylesheet.
- **Depth:** no file is more than 5 folders below `src/renderer/`. Under `src/sidecar/`, a file
  is at most 2 folder levels below its domain folder, such as `query/`, or its engine folder,
  such as `providers/mongodb/`.
- **Tests follow their subjects.** A test sits in the `__tests__/` of the folder that holds its
  subject. The subject is the file named by the longest dotted prefix of the test's name, so
  `stageBodyCheck.client.test.ts` goes beside `stageBodyCheck.ts`. A snapshot sits beside its test.
- **Data and docs stay flat:** `tests/fixtures/`, `tests/visual/baselines/`, the stage ledger in
  `src/sidecar/platform/storage/stages/`, `src/renderer/assets/`, `.wiki/` and `release-logs/`.

### The gate

`tests/rules/repo/folderSize.unit.test.ts` holds these rules, and `bun run test:unit` runs it. It counts
the files on disk, so a new file counts before its first commit. `tests/rules/repo/folderSize.baseline.ts`
lists the folders that were over the limit when the rule came in, and the kind-named folders that
existed then. Both lists only shrink. A change that splits a folder lowers the folder's entry, or
deletes it once the folder holds 20 files or fewer. The test fails on an entry that is too high,
so a split cannot leave its entry behind.

### Move files with the tool

`scripts/dev/move-files.ts` moves files and rewrites every path that names them. The map is JSON. It
names the files of a folder by sub-folder, and a name may leave out its extensions:

```json
{
  "src/renderer/features/mongodbQuery/aggregationBuilder": {
    "codegen": ["pipelineCodegen", "findAsPipeline"],
    "stageCard": ["pipelineStageCard", "stageBody"]
  }
}
```

`{ "<old path>": "<new path>" }` moves one file, or a folder and all it holds. Run the move, then
prove it:

```bash
bun scripts/dev/move-files.ts map.json --exceptions tests.json --dry-run   # print the plan
bun scripts/dev/move-files.ts map.json --exceptions tests.json             # move
git add -A
bunx biome check --write <the edited files>    # a new path can change the import order
bun scripts/dev/move-files.ts --check HEAD     # HEAD~1 once the move is committed
```

What the tool does:

- It moves each test beside a moved file to the `__tests__/` of its subject's new folder, with the
  test's snapshots. `--exceptions` places the tests the rule does not decide. It has the map's
  shape, its names are read from the folder's `__tests__/`, and `"."` keeps a test where it is. The
  tool lists each test it did not place that imports a moved file.
- It rewrites each specifier whose target or importer moved, in its own style: a relative path
  stays relative, and an alias stays an alias.
- It rewrites the repo paths written as text: the full path, the alias form, and the path from
  `src/renderer/` or `src/sidecar/`. A wiki cover keeps its `@hash` stamp. It lists each path it
  could not place.
- It never edits `release-logs/`, `CHANGELOG.md`, `tests/fixtures/` or the files a fixture pins by
  path or hash.
- It prints the new count of each folder it touched, for the baseline.

`--check <base>` is the proof that a change is mechanical, and it needs every file added to git.
Each code file must transpile to the same code once each specifier is replaced by the path it
resolves to, and the order of the imports does not count. Every other text file must equal its old
text with the paths rewritten. No file may still name a moved path.

## Files

| Kind | Case | Examples |
|---|---|---|
| React component | **camelCase** | `footer.view.tsx`, `metricCard.tsx` |
| Controller's contract | **`*.types.ts`** | `sidebar.types.ts` |
| View's contract, when it differs from the controller's | **`*.view.types.ts`** | `sidebar.view.types.ts`, `footer.view.types.ts` |
| Controller that is a React hook | **`use*Controller.ts(x)`**, named after the hook | `useTabPanelController.tsx`, `useAppController.tsx` |
| One-class / one-interface-per-file module | **camelCase**, named after its single export | `connectionsRepository.ts`, `scramAuthStrategy.ts`, `authStrategy.ts` |
| Everything else (hooks, utils, stores, all `src/sidecar/` modules incl. service classes) | **camelCase** | `useGridKeyboard.ts`, `codeStore.ts`, `connectionService.ts`, `paths.ts` |
| Co-located stylesheet | **matches its component's file name** | `tableView.css`, `loader.css`, `commandPalette.css` |
| Test | **`*.<kind>.test.ts(x)`**, in a `__tests__` folder beside its subject; the kind is `unit`, `client`, `integration` or `client.integration` | `chord.client.test.ts`, `footer.controller.client.test.ts`, `logger.unit.test.ts` |
| Hook | **`useXxx.ts(x)`** | `useModalApi.ts` |
| Root doc | **ALL-CAPS `.md`**, with `_` between words | `README.md`, `AGENTS.md`, `CODE_OF_CONDUCT.md` |
| Longer doc for readers | **kebab-case `.md`** under `docs/` | `docs/working-with-ai.md` |
| Wiki page | **kebab-case `.md`** under `.wiki/<type>/` | `naming.md`, `client-architecture.md` |

A file named after its single export is camelCased from that export's name
(`ScramAuthStrategy` → `scramAuthStrategy.ts`, `KVRepository` → `kvRepository.ts`). A role-named
module of functions is named for its role (`providers/mongodb/catalog/connectionService.ts` exports
`class ConnectionService`; `providers/mongodb/client/mongoClientOptions.ts` exports `buildMongoClientOptions`).

Interfaces are **not** `I`-prefixed and live beside their implementation, for example `AuthStrategy` in
`auth/authStrategy.ts` beside `auth/strategies/`, `ClientFactory` in `mongoClientFactory.ts`,
`SSHTunnel` in `sshTunnelService.ts`.

## Acronyms — ALL-CAPS in symbols, lowercase when leading a path

An acronym is a single uppercase unit. `SSH`, `UI`, `KV`, `CSV`, `JSON`, `MCP`, `LDAP`, `AWS`, `DNS`,
`X509`, `MongoDB`.

- **PascalCase positions** (components, classes, types): the acronym is uppercase, as in
  `MCPServer`, `SSHTunnelService`, `UIStateRepository`, `JSONViewer`, `CSVOptions`, `MongoDBExportOptions`,
  `X509AuthStrategy`, `LDAPAuthStrategy`.
- **camelCase positions** (variables, functions, **all file and folder names**): a **leading**
  acronym is all-lowercase, as in `mcpModal/`, `jsonViewer.view.tsx`, `csvOptions/`,
  `uiStateModel.ts`, `kvRepository.ts`, `x509AuthStrategy.ts`, `mongodbExportOptions/`,
  `sshTunnelService.ts` and `dnsSetup.ts`. A **non-initial** acronym stays uppercase, as in
  `profileSecretAAD.ts`, `exportJSON`, `summarizeMCPArgs` and `writeCSV`.
- **Adjacent acronyms** are concatenated, for consistency over readability: `AWSIAMAuthStrategy`
  in a PascalCase position, and `awsiamAuthStrategy.ts` as a file. The whole leading cluster
  lowercases.
- **Word-style tokens** such as `Id` follow existing usage and are cased as words (`connectionId`, not `connectionID`). The all-caps rule covers the domain acronyms listed above.
- **Persisted field names keep their stored casing** even where it differs from these rules. The
  connection field `awsAccessKeyId` stays lowercase-leading, because renaming it would break saved
  connections. Its React state setter mirrors it as `setAwsAccessKeyId`.

## Quick "is this named right?" checklist

1. Is it a folder or a file under `src/` or `tests/`? → camelCase. That's the whole rule.
   Is it a new folder? → name the part it holds, not the kind of file ([sub-folders](#sub-folders)).
2. Does it start with an acronym? → lowercase the whole leading acronym (`mcpModal/`, not `MCPModal/`
   or `mCPModal/`). A later acronym stays uppercase (`profileSecretAAD.ts`).
3. Named after a single class/interface? → camelCase the export's name; the export itself is
   unchanged.
4. A test? → `<subject>.<kind>.test.ts(x)` in a `__tests__` folder beside its subject. A stylesheet? → same name as its
   component's file.
5. A doc? → ALL-CAPS `.md` at the root, kebab-case `.md` under `docs/` and `.wiki/`.
