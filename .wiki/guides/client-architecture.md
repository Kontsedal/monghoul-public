---
title: Client Architecture Guide
type: guide
covers:
  - src/renderer/features/
  - src/renderer/workspace/
  - src/renderer/results/
  - src/renderer/workspace/surfaces/providerRegistry.ts @a6a82540a16f
  - src/renderer/workspace/surfaces/surfacePresentation.tsx @b6506ecb4e44
  - tests/helpers/client/fileKind.ts @21c9dce2e0c3
  - tests/rules/renderer/clientBoundaries.client.test.ts @85e089577e7f
  - tests/rules/renderer/featureEdges.baseline.ts @8e63bcb4404b
edges:
  - {type: related, target: naming.md}
  - {type: uses, target: ../modules/logic.md}
  - {type: uses, target: ../decisions/controller-view-pattern.md}
  - {type: uses, target: ../decisions/why-olas.md}
  - {type: related, target: story-catalog.md}
  - {type: related, target: ../flows/dialog-grant.md}
last_verified: 2026-12-22
confidence: high
---
# Client Architecture Guide

This guide says how the renderer, `src/renderer/`, is laid out and which rules hold its parts
apart. Read it before you write renderer code. File and folder casing is in
[naming](naming.md).

The trap: a feature folder holds both layers, so the folder does not tell you which layer a file
is in. The file name does. A `.ts` file is logic, and a logic file may not import React or any
view-layer file, even one in the same folder.

## Principles

1. **One folder per feature.** A feature's controllers, views, bridges and contracts sit together
   in `features/<feature>/`. To change a feature, you open one folder.
2. **The file name decides the layer.** A view-layer file renders or talks to React. Every other
   `.ts` file is logic: an olas controller or a plain module that runs outside React.
3. **Controllers own the logic and the state.** Reads, writes, effects and event handling live in
   controllers. A view renders what its controller gives it.
4. **Features do not import each other.** Code that two features share moves to a folder both may
   import: `results/`, `workspace/`, `data/` or `platform/`.
5. **Split with care.** Each split adds a file, an interface and a hop for the reader. Split when a
   piece has its own state, needs its own tests or makes its parent hard to read.

## The top-level folders

| Folder | What goes in | May import |
|---|---|---|
| root files | The entry (`main.tsx`), the App (`app.tsx`, `app.view.tsx`, `useAppController.tsx`), the root controllers (`app.controller.ts`, `detached.controller.ts`), the root factories (`root.ts`), the provider stack (`trpc.tsx`), the detached window, `serviceBridge.tsx` and the boot failure screen | any folder |
| `platform/` | The plumbing: the tRPC client and link chain, `ctx.deps` (`deps.ts`) and the services behind it (`services/`), the event bus, `attachOnce`, `attachWhen`, `viewTypes.ts` | no feature |
| `data/` | One query module per tRPC router (`queries/`), the shared writes (`writes/`), the server-push controller (`serverPush/`) and the shared reads | no feature |
| `workspace/` | The shell that composes the features: the surface registries (`surfaces/`), the tab strip, panel and content, the layout, the menus, the settings, the cross-engine shell commands (`providers/`), the modal system (`modals/`) and the tab collection | any folder |
| `results/` | The result viewer, its views (`views/`), the shared grid (`grid/`) and the value helpers (`values/`) | no feature |
| `features/` | One folder per feature, such as `sidebar/`, `commandPalette/`, `footer/`, the tab surfaces and every modal | no other feature |
| `editor/` | The Monaco integration ([editor](../modules/editor.md)) | no feature |
| `components/` | Shared composed components: Menu, Tree, Toast, Drawer, Tabs, Dropdown and more. No barrel | no feature, `workspace/`, `results/` or root file |
| `primitives/` | Stateless design-system atoms: Button, Input, Checkbox, the modal building blocks | no feature, `workspace/`, `results/` or root file |
| `theme/`, `keybindings/`, `featureVisibility/` | Cross-cutting systems, each in one folder with its registry, context and parts | no folder rule |
| `hooks/`, `contexts/` | Shared React hooks and the cross-cutting React contexts | no folder rule |
| `utils/`, `workers/`, `assets/` | Pure helpers, the search-index worker and the stylesheets | no folder rule |
| `stories/` | The whole-app Storybook scenes ([story-catalog](story-catalog.md)) | no folder rule |

Every folder also keeps the file-kind rule below. "No feature" has exceptions that stood when the
rule came in. They are listed in `tests/rules/renderer/featureEdges.baseline.ts`, and that list
only shrinks.

## The anatomy of a feature folder

`features/footer/` is a small feature:

```
features/footer/
├── index.tsx                 # the mount point: finds the controller in the tree
├── footer.controller.ts      # the olas controller: logic
├── footer.bridge.tsx         # unwraps the controller's signals for the view
├── footer.view.tsx           # the template
├── footer.view.types.ts      # the view's contract
└── components/               # the footer's own parts, each with the same shape
    ├── appInfo/  currentOperations/  themeSelector/  zoom/
```

A bigger feature adds sibling modules beside its controller (`sidebar.writes.ts`,
`sidebar.navigation.ts`) and a `*.types.ts` for the controller's contract. It holds a sub-folder for
each of its parts, such as `browser/` and `console/` in `features/redis/`. See "Sub-folders". `features/modals/` is one feature that holds every modal, in
`features/modals/<group>/<name>/`.

### Controller (`*.controller.ts`)

A controller is an olas `defineController`: a factory over `ctx` that returns a typed api of signals
and methods. It owns the queries (`createQuery`), the writes (`createMutation`) and the derived
state (`computed`). It owns the effects (`ctx.effect`), the bus listeners (`ctx.on`) and its own
teardown (`ctx.onDispose`). It builds its child controllers with `ctx.child`, `ctx.collection`,
`attachOnce` or `attachWhen`.

It runs outside React, so it may not call `useToast`, `useModals` or any hook. Those services reach
it through `ctx.deps` (`platform/deps.ts`). That is what makes a controller testable with
`createTestController` and a plain fake instead of `vi.mock`. Every sidecar call goes through the
vanilla client in `platform/client.ts`, and every cache is an olas `Query`.

An imperative query operation goes through `bindFor(trpc, query)` (`data/queries/rootQueries.ts`),
not through the query's own `peek`, `write` or `invalidate`. Olas 1.x refuses those once two live
roots have touched the query. [logic](../modules/logic.md) has the rules for roots.

These controllers are React hooks, in files named after the hook: `useAppController.tsx`,
`useTabPanelController.tsx`, `useWorkspaceLayoutController.ts`,
`useMarkdownViewerController.ts`, `useFavoritesSectionController.ts` and
`usePinnedSectionController.ts`. They are view-layer files.

### Bridge (`*.bridge.ts`)

A bridge is a small React hook beside the view. It unwraps the controller's signals into the
plain-value type the view expects.

### View (`*.view.tsx`)

A view is a `React.memo` component that receives the bridge's output. It renders JSX and may
compute from what it receives.

A view may:

- Use `useMemo` for a presentation-only calculation, and `useRef` for the DOM.
- Hold state that dies with it, in `useState`: a menu anchor, open or closed, focus, hover, a drag
  in progress, a measured size. It may use `useEffect` for the DOM work that state needs.
- Render child views with child controllers, and use DOM-bound hooks such as `useVirtualizer`,
  `useSensors` and `useContextMenu`.

A view may not:

- Hold business state: data the app loaded, a draft the user may save, anything another part of
  the app reads.
- Use `useReducer`, or `useEffect` for anything but DOM work.
- Call tRPC, read a React context directly, or import a write module (`data/mutations.ts`,
  `data/writes/`).

A small UI part with only local state, such as Pagination or AddStageMenu, needs no controller.
Wrap it in `React.memo`.

### Contracts (`*.types.ts` and `*.view.types.ts`)

`*.types.ts` is the controller's contract: the api type its view and its tests use. It is optional
for a small controller, which can export the type itself. `*.view.types.ts` is the view's contract
when it differs from the controller's, such as `footer.view.types.ts`.

### Mount point (`index.tsx`)

`index.tsx` wires the controller to the view, and it attaches: it does not construct. Every
controller belongs to the tree rooted at `appController`, or at `detachedController` in a detached
window. A mount point finds its controller in one of four shapes:

```tsx
// 1. A persistent child of the root: built on first mount, then reused.
//    (`platform/attachOnce.ts`: Sidebar, Footer, CommandPalette, AppMenuDrawer, ThemeEditorPanel,
//     ServerHealthBanner, and the Footer's ThemeSelector.)
export function Footer() {
  const app = useRoot<AppApi>()
  const [api] = useState(() => app.ensureFooter())
  return <FooterBound api={api} />
}

// 2. A child that exists while a predicate the parent owns holds.
//    (`platform/attachWhen.ts`: the date helper, the aggregation builder, the Operations view.)
const dateHelper = attachWhen(ctx, dateHelperController, {
  when: () => toolbarVisible.value.dateHelper && !hideDateHelper.value,
  props: () => undefined
})

// 3. A collection member, read by identity: the parent's view hands the api down, or the mount
//    point reads it off the root (`useTabMember(tabId)` in `hooks/`).
export const TreeView = ({ api, ...props }: { api: TreeViewApi | null } & TreeViewProps) => {
  if (api === null) return null
  return <TreeViewBound api={api} {...props} />
}

// 4. A modal: the open one, keyed by the id it was opened with.
export function LogsModal() {
  const api = useModalApi<CtrlApi<typeof logsModalController>>()
  if (api === null) return null
  return <LogsModalBound api={api} />
}
```

Two rules follow:

- **A child never constructs its parent.** If a child needs its parent's state, the parent's view
  hands it down.
- **Guard on `null`.** Every mount point renders nothing until its api exists. A modal renders once
  before `ModalProvider` publishes it, so its api is `null` on that render.

## File kinds and the boundary

`tests/helpers/client/fileKind.ts` decides the kind of a file from its path alone.

A file is **view-layer** when it is:

- `*.tsx` or `*.css`,
- `*.bridge.ts`,
- `use[A-Z]*.ts`, a hook,
- `*.view.*`, such as `*.view.types.ts`,
- or any file in `components/`, `primitives/`, `hooks/`, `contexts/` or `stories/`.

Every other `.ts` file is **logic**. A logic file:

- imports no React package: `react`, `react-*`, `@kontsedal/olas-react`, `@dnd-kit/*`, `cmdk`,
  `@monaco-editor/react`;
- imports no renderer module that resolves to a view-layer file;
- names no type of the ambient `React` or `JSX` namespace. It takes the plain shapes in
  `platform/viewTypes.ts` instead: `ValueRef`, `ElementRefCallback`, `Updater`, `StateSetter`,
  `FormSubmitEvent`, `InputChangeEvent`, `PopoverStyle`, `ElementRef`.

A view-layer file may import anything. When a logic file seems to need a view module, move the
thing it needs into a logic file, such as a type or a pure helper. Or hand it in through the
controller's props or `ctx.deps`. When the file is presentation, name it so: a helper that builds JSX or
imports a React hook is `.tsx`.

One file has an exemption: `editor/monacoSetup.ts` takes `loader` from `@monaco-editor/react` to
point it at the bundled Monaco, and renders nothing. The test lists it with that reason and fails
when it is no longer needed.

## How the rules are enforced

| Rule | Gate |
|---|---|
| A logic file imports no React package and no view-layer module, and names no ambient React type | `tests/rules/renderer/clientBoundaries.client.test.ts`, and part of it in Biome |
| `components/` and `primitives/` import no feature, `workspace/`, `results/` or root file | the same test, and Biome for the aliases and the plain relative paths |
| A feature imports no other feature, and `platform/`, `data/`, `results/`, `editor/`, `components/` and `primitives/` import no feature, beyond the baseline | the same test, with `featureEdges.baseline.ts` |
| No renderer file imports a MongoDB driver module | the same test |

The test reads every import form through the parse of `tests/helpers/sourceCode.ts`: static
imports and re-exports, side-effect imports, `import()` with a string or a plain template, and
`require`. It resolves a relative path against its file, so a `../` path counts the same as an
alias. It counts an import statement in a comment as nothing.

The baseline holds one line per edge, `from -> to`, with its number of import statements. The test
fails on a new edge, on an edge that grew, and on an entry whose edge shrank or went away. When you
remove such an import, lower the entry in the same change.

Biome's `noRestrictedImports` gives fast feedback in the editor, through two overrides in
`biome.json`:

- On every logic file, it bars the React packages, `@renderer/components`, `primitives`, `hooks`,
  `contexts` and `stories`, and any specifier that ends in a view-layer name: `*.bridge`,
  `*.view`, `*.view.*`, `use[A-Z]*`. Biome's globs have no character class, so `use[A-Z]*` is
  written as 26 globs.
- On `components/` and `primitives/`, it bars `features/`, `workspace/` and `results/`.

Only the test holds the rest. A specifier has no extension, so only a resolver sees that it names
a `.tsx` file. Biome cannot see an ambient `React` type, a logic file's relative path into
`components/` (a feature has its own `components/` subfolder, which holds logic files too), or a
feature edge.

## Where a new file goes

```
Is it used by one feature only?
  └─ yes → features/<feature>/, or the sub-folder of its part (see "Sub-folders")

Is it a modal?
  └─ yes → features/modals/<group>/<name>/ (see "Modals")

Is it a tab surface, a new kind of tab?
  └─ yes → features/<surface>/, registered in workspace/surfaces/ (see "Tab surfaces")

Does it show a query result, for more than one tab?
  └─ yes → results/

Is it a tRPC read or write that more than one feature uses?
  └─ yes → data/queries/<router>.ts or data/writes/

Is it a service behind ctx.deps, or plumbing every root needs?
  └─ yes → platform/

Does it compose features: the tab strip, the panels, a registry over features?
  └─ yes → workspace/

Is it reusable UI with no app concept?
  ├─ a stateless atom → primitives/<category>/<name>/
  └─ a composed part with local state → components/<name>/

Is it a cross-cutting system that no feature owns?
  └─ yes → its own top-level folder, such as featureVisibility/ or keybindings/
```

Then name it for its layer: a controller `*.controller.ts`, a sibling module
`<feature>.<concern>.ts`, a bridge `*.bridge.ts`, a view `*.view.tsx`.

## Sub-folders

A folder holds at most 20 files directly ([naming](naming.md#sub-folders) has the rule and its
gate). A feature over the limit splits into sub-folders, one per part of the feature.

- **Name a sub-folder after a part a reader would name**: the browser, the console, the inspector,
  the grid, the plan, the canvas. Never after a kind of file. `features/redis/` holds `browser/`,
  `keyActions/`, `inspector/`, `values/` and `console/`.
- **An engine folder holds the code of that engine alone**, such as `clusterMonitor/postgresql/`.
  Code that two engines share stays in the parent.
- **Where a file goes.** A controller's sibling module `<controller>.<concern>.ts` goes to the part
  its concern names: `redisBrowser.keyWrites.ts` is in `keyActions/`. Any other file goes to the
  part its own name names. A file whose name names no part goes to the part whose files import it
  most. A file that two parts use equally stays in the parent.
- **What stays at a feature's root**: `index.tsx`, the root controller with its `.types`,
  `.bridge`, `.view`, `.view.types` and stylesheet, and the code that every part shares.
- **A test follows its subject** into the `__tests__/` of the sub-folder. A test that drives the
  whole feature through `index.tsx` or the root controller stays at the root.

The sub-folders keep the controller-and-view shape: a part's file names still say their layer, and
a part's sibling modules keep their controller's name.

The kind-named sub-folders that stood when the rule came in, such as `components/` and `hooks/`,
stay. `tests/rules/repo/folderSize.baseline.ts` lists them, and the rule refuses a new one.

## Modals

The modal system is in `workspace/modals/`. Each modal is in `features/modals/<group>/<name>/`.
The groups are `atlas`, `catalog`, `collection`, `database`, `dataTransfer`, `prompts`, `query`,
`sql`, `system` and `users`. `prompts/` holds the confirm, mutation-review and password prompts.

- A modal has one home: the folder of its registry id. It is opened by id, so the code that opens
  it does not own it.
- `workspace/modals/registry.tsx` maps each id to its lazy view (`viewLoaders`).
  `workspace/modals/controllerCatalog.ts` maps each id to its controller
  (`MODAL_CONTROLLERS`, `MODAL_CONTROLLER_LOADERS`). `workspace/modals/modalProps.ts` holds the
  props of each id.
- `workspace/modals/install.tsx` installs both catalogs. The two window modules import it:
  `app.tsx` and `detachedWindow.tsx`.
- `workspace/modals/modalSystem.tsx` holds `ModalProvider`, the `Modal` shell and `useModals`.
  The shell is not a primitive, because it reads the modal context.
- Open a modal with `useModals().openModal('id', props)` from React, or `ctx.deps.modals.openRegistry` from a
  controller.

[modal-conventions](modal-conventions.md) has the rules for a modal's layout and behaviour.

## Tab surfaces

A tab surface is a kind of tab, and each one is a feature. The MongoDB query tab is
`features/mongodbQuery/` and the SQL tab is `features/sqlQuery/`. The others are Redis, the cluster
monitor, the database map, user management, the Markdown viewer and the JSON viewer. Two registries map a tab to its parts. Both key on the surface
id, which is the tab type.

- The behaviour registry is `workspace/surfaces/providerRegistry.ts`. `SHIPPED_SURFACES` holds one
  row per surface: the owner (`mongodb`, `postgresql`, `redis` or `shell`), the controller and the
  always-awake flag. `workspace/tabMemberFactory.ts` reads it to pick a controller, and the suspend
  driver in `workspace/tabCollection.ts` calls `isAlwaysAwake`. An unknown id gets the record
  controller, so the tab can still close. `createSurfaceRegistry` builds a registry from a list,
  so a test can register a surface the build does not ship.
- The presentation registry is `workspace/surfaces/surfacePresentation.tsx`. `SURFACE_VIEWS` holds
  the lazy view of each surface, and `surfaceViewFor` reads it. Its keys are every `TabType`, the
  draft kind `provider-query` and `redis`. `SURFACE_TOOLBARS` holds the toolbar of each surface
  that has one, and `surfaceToolbarFor` reads it. `TabContent` (`workspace/tabContent/index.tsx`)
  shows "Unknown tab type" for an id with no view.

The behaviour registry is logic and imports no view, so the two are apart. A test holds their id
sets equal.

Four names look alike:

| Name | Where | What it is |
|---|---|---|
| `Tabs` | `components/tabs/` | The shared tab-bar component |
| `TabContent` | `workspace/tabContent/` | Renders the active tab's view, by surface id |
| `TabPanel` | `workspace/tabPanel/` | The tab strip and the split panels: drag, detach, split |
| a tab surface | `features/<surface>/` | What a tab shows: the query tab, the cluster monitor and the rest |

## `results/`

`results/` holds what shows a query result. The result viewer is at the folder's root:
`resultViewer.controller.ts` and its sibling modules, with its parts in `components/` and `hooks/`.
`display/` holds the controller's own parts (the reads, the layout, the runs), and `menus/` what the
result menus show. The views are in `views/`: `treeView/`, `tableView/`, `chartView/`, `explainView/`, `rawView/`,
`hexView/` and `visualView/`. `grid/` is the shared grid that the SQL tab and the result views draw
with, and `values/` holds the value helpers.

It is a top-level folder, not a feature, because the MongoDB tab, the SQL tab, Redis and the
modals all show results. It may not import a feature. Its edges into `features/sqlQuery/` stand in
the baseline: shared edit parts that still sit in the SQL tab.

## Splitting a big controller

When a controller outgrows a screenful, move a cohesive block into a **sibling module** beside it:
a plain factory the controller calls while it builds. Do not make it a child controller. A child
(`ctx.child`, `attachWhen`, a collection member) brings its own lifetime, suspend state and props.
A sibling module runs on the caller's `ctx`, so `createMutation`, `createQuery`, `ctx.effect`,
`ctx.on`, `ctx.collection` and `ctx.onDispose` register on the same controller, and lifetime,
suspend and teardown do not change. It moves where the code lives, not who owns it, so it works for a
root controller and for a collection member.

A block is worth moving when it has a seam already, such as a type, a snapshot function or an api
group. Its collaborators are also few for what it gives back, and nothing outside it reaches into
its internals. The pipeline from columns to sort to rows in `TableView` stays whole, because each
step feeds the next. `QueryToolbar`, `QueryTab` and `TreeView` have no dominant block to move.

```ts
// sidebar.writes.ts, the module
export function createSidebarWrites(ctx: Ctx, collaborators: SidebarWritesCollaborators) { … }

// sidebar.controller.ts, the call site
const { createFolderWrite, dropIndexMutation, … } = createSidebarWrites(ctx, { uiStateSub })
```

- **State the collaborators in one interface.** The list is the coupling, so a reader sees how wide
  it is.
- **Move the bodies unchanged**, comments included, and change no test. A block that needs a test
  change is usually not a seam.
- **Destructure at the call site**, so the code below reads as before.
- **Re-export** what a view or a test imports from the controller file, so no import moves.
- **Name it `<feature>.<concern>.ts`** beside the controller, with the factory
  `create<Feature><Concern>`. In a shared folder, follow the local convention: `workspace/` uses
  `shellLayout.ts` and `tabCollection.ts`, with a factory of the same name.

List a controller's sibling modules with
`git ls-files 'src/renderer/features/<feature>/**/<controller>.*.ts'`, because a sibling module
sits in the sub-folder of its part.

## Testing and stories

A client test sits in a `__tests__` folder beside its subject: the test of
`src/renderer/features/footer/footer.controller.ts` is
`src/renderer/features/footer/__tests__/footer.controller.client.test.ts`. It imports the subject
through `@renderer` or `@shared`, and a test helper through `@tests`. A test that reads its subject's source text goes through
`tests/helpers/client/sourceText.ts`. [testing-writing](testing-writing.md) says which suite a test goes in.

- **A controller test** builds the controller with `createTestController` from
  `@kontsedal/olas-core/testing` and a plain fake for `ctx.deps`. It asserts state changes and
  effects. `src/renderer/testRootDisposal.ts` disposes every root a test builds when the test ends.
- **A view or bridge test** renders the view with a fake controller, and asserts what shows and
  which callback fires.
- **The integration suite**, `tests/clientIntegration/`, runs the real controller tree against a
  real sidecar ([testing](testing.md)). Its coverage scope is the root controllers and the logic files of `platform/`, `data/` and `workspace/`, and
  `tests/clientIntegration/BRANCHES.md` lists how each feature's branches are reached.

| Layer | Test | Leave out |
|---|---|---|
| Controller | State changes, effects, derived data, errors, loading | The olas cache's own mechanics |
| View | What renders in each state, event wiring, ARIA attributes | Styling, pixel layout |
| Primitive | Every variant, keyboard use, disabled and loading states | Business logic, which it has none of |

Stories come in two kinds. A story beside a shared component, such as
`components/menu/menu.stories.tsx`, shows one component in isolation. A story in `stories/` is a
whole-app scene: it renders the real `App` against the typed mock world in `.storybook/fixtures/`.
Do not add a scene that mounts one component with hand-written props.
[story-catalog](story-catalog.md) has the fixtures and the screenshot tool.

## Performance and accessibility

- Every view is `React.memo`, and a bridge keeps its handlers and data stable with `useCallback` and
  `useMemo`, so a view renders again only when its input changes.
- A `createQuery(ctx, …)` subscription keeps its `data` reference until the value changes, and a
  query with `structuralShare: true` keeps it across an equal refetch.
- Keep high-frequency values, such as a scroll position, in refs.
- Accessibility starts in the primitives: a loading Button is `disabled`, an Input with an error has
  `aria-invalid`, a Modal a focus trap and `role="dialog"`, a Menu `role="menu"` and arrow keys.
- A view uses semantic HTML, labels each region that does not describe itself, and gives every
  button accessible text.

## Quick reference

| File | Kind | Holds |
|---|---|---|
| `*.controller.ts` | logic | An olas controller: state, reads, writes, effects, children |
| `<feature>.<concern>.ts` | logic | A block of one controller, as a factory on the caller's `ctx` |
| `*.types.ts` | logic | The controller's contract |
| `*.bridge.ts` | view | A hook that unwraps the controller's signals for the view |
| `*.view.tsx` | view | The template |
| `*.view.types.ts` | view | The view's contract |
| `use*Controller.ts(x)` | view | A controller that is still a React hook |
| `index.tsx` | view | The mount point: finds the controller, renders the view |
| any other `.ts` | logic | A plain module: a helper, a registry, a type |
| any other `.tsx` | view | A component, or a helper that builds JSX |
