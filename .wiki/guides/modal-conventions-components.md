---
title: Modal components and controls
type: guide
covers:
  - src/renderer/primitives/modal/
  - src/renderer/primitives/form/
  - src/renderer/primitives/layout/
  - src/renderer/primitives/feedback/
  - src/renderer/components/infoTip/
edges:
  - {type: part-of, target: modal-conventions.md}
  - {type: related, target: ui-guide.md}
last_verified: 2026-12-22
confidence: high
---

# Modal components and controls

How to use each building block of a modal, and the rules for a control's edge, a segmented control
and help text. The map of the modal pages is [modal-conventions](modal-conventions.md).

## Component Details

### `ModalContent`

Wraps the scrollable body. Provides:
- `flex-1 min-h-0` around an `overflow-y-auto` area, and no `max-height` of its own
- Inner padding: `p-4 space-y-4`

Usage:
```tsx
<ModalContent>
  {/* All form sections and alerts go here */}
</ModalContent>
```

### `ModalBreadcrumb`

Shows the resource path (connection > database > collection). Render it when the modal acts on one of them, even when some segments are optional.

```tsx
// Database-level modal
<ModalBreadcrumb segments={[
  { label: connection?.name || connectionId },
  { label: dbName, highlight: true }
]} />

// Collection-level modal
<ModalBreadcrumb segments={[
  { label: connection?.name || connectionId },
  { label: dbName },
  { label: collectionName, highlight: true }
]} />
```

Rules:
- The last segment is highlighted by default (uses `--color-primary` + `font-mono font-medium`)
- Non-highlighted segments use `--color-foreground-tertiary`
- Override highlighting with `highlight: true/false` on any segment
- Always show at least the connection name

### `ModalFooter`

Renders the bottom action bar with a Cancel button and an action slot. Supports an optional left-side content area.

```tsx
<ModalFooter
  onCancel={() => closeModal(id)}
  cancelLabel="Cancel"    // Optional, defaults to "Cancel"
  loading={isSaving}      // A short submit in flight. Disables Cancel
>
  {/* Primary action button(s) */}
  <Button onClick={handleAction} variant="primary" size="sm">
    Action
  </Button>
</ModalFooter>
```

With left-side content (e.g. test button, status indicator):
```tsx
<ModalFooter
  onCancel={() => closeModal(id)}
  loading={isLoading}
  leftContent={<Button variant="secondary" size="sm">Test Connection</Button>}
>
  <Button onClick={handleSubmit} variant="primary" size="sm">Save</Button>
</ModalFooter>
```

Rules:
- Cancel is always next to the primary action (right side)
- Primary action is rightmost
- `leftContent` renders on the opposite side (justify-between layout)
- `cancelVariant` is `ghost` for the dismiss of a confirm. A running task has its own `cancelVariant` inside `task`
- `loading` is for a short submit that cannot be stopped, such as a save. A long task that can be
  stopped passes `task` instead (see Cancellation on [modal-conventions-tasks](modal-conventions-tasks.md))
- For wizard modals, add Back/Next buttons via `children`

### `ModalTabBar`

Tab bar with optional icons and indicator dots, for a modal with several sections, such as the connection modal. It wraps. With `size="compact"` it stays on one line and scrolls sideways.

```tsx
import { ModalTabBar, type ModalTab } from '@renderer/primitives/modal/modalTabBar';

const tabs: ModalTab[] = [
  { key: 'general', label: 'General', icon: MdStorage, hasError: !!errors.host },
  { key: 'security', label: 'Security', icon: MdSecurity, indicator: sshEnabled },
  { key: 'advanced', label: 'Advanced', icon: MdSettings, indicator: fastMode }
];

<ModalTabBar tabs={tabs} activeTab={activeTab} onTabChange={setActiveTab} />
```

Props for each tab:
- `key` — unique identifier
- `label` — display text
- `icon` — optional, a react-icons `IconType`
- `indicator` — shows a primary-colored dot (e.g. feature enabled)
- `hasError` — shows an error-colored dot (takes precedence over `indicator`)

### `TagList`

Renders a list of removable tags/chips. Use for filter lists, selected items, etc.

```tsx
import { TagList } from '@renderer/primitives/form/tagList';

<TagList
  items={filteredDatabases}
  onRemove={(db) => setFilteredDatabases(prev => prev.filter(d => d !== db))}
/>
```

Rules:
- Renders nothing when `items` is empty (no empty state)
- Each tag shows a `×` remove button with error-color hover
- Uses theme variables for all colors

### `AlertBox`

Info, warning, error or success callout box. Do not hand-roll one.

Its body is `text-xs`, the size of a `FormField` label, so a caveat is not larger than the field it
advises about. A box in the result panel passes `size="panel"` and takes that panel's body size,
`text-12`.

```tsx
<AlertBox variant="info" title="How it works:">
  <p>Explanation text.</p>
</AlertBox>

<AlertBox variant="warning" title="Important:">
  This will delete existing data.
</AlertBox>

<AlertBox variant="error" title="Error:">
  Something went wrong.
</AlertBox>
```

Rules:
- `variant` controls border color and icon: `info`, `warning`, `error` or `success`
- `title` is optional. The icon of the variant shows with it and without it
- Always use `--color-foreground-secondary` for body text (never `--color-foreground`)

### `FormSection`

Groups related form fields under a titled section with an optional icon.

```tsx
<FormSection title="Import Strategy" icon={MdSettings} variant="outlined">
  <FormField label="Write Mode" description="How to handle duplicates">
    <Select ... />
  </FormField>
</FormSection>
```

Variants, as the `cva` recipe in `primitives/layout/formSection/index.tsx` draws them:
- `default` — a `--color-background-secondary` fill and a `--color-border` edge (the default)
- `outlined` — the edge only, with no fill
- `subtle` — the fill only, with no edge

**The icon is decoration and is drawn as decoration.** It renders at 13px on
`--color-foreground-tertiary`, under the 10px label it sits beside, so the two read as one
heading. A `--color-primary` icon would compete with the two places primary carries meaning: the
breadcrumb's current database and the submit button. Pass `iconColor` only where the colour is the
message, such as a warning or an error. `Disclosure`'s `icon` is the same treatment at the same
numbers, because a disclosure heading and a section heading in one dialog are the same thing.

A `--color-primary` icon shows state, such as the check on a selected option in `Select` or the sort
arrow in the table header. An icon that is coloured but
says nothing spends the colour those rely on.

## A control's edge, and what it is not

**Two tokens, and they are different jobs.**

| Token | For |
|---|---|
| `--color-border` | a divider hairline — a panel edge, a table rule, a card |
| `--color-border-control` | the boundary of a control, solved per theme for 1.4.11's contrast (`theme/resolver.ts`, `controlBorderColor`) |

Field edges take the second (`primitives/form/fieldSurface.ts`), and so do `Button`'s `secondary`
variant and `ColorPicker`'s trigger. A control that stands beside a field with the divider token
shows two border colours in one row, as a `FileLocationPicker`'s `Input` and Browse button would.

**A disabled control keeps `--color-border`.** 1.4.11 exempts an inactive component outright, and
the dimmer edge is part of what says "not now" — see the compound variants of `primary` and `danger` in `Button`. A disabled `secondary` button keeps
its control edge and fades.

## Segmented controls: use `SegmentedGroup`

Use `primitives/form/segmentedGroup`. Do not hand-roll one, because copies drift apart.

```tsx
<SegmentedGroup
  options={[
    { key: 'metrics', label: 'Metrics' },
    { key: 'operations', label: 'Operations' }
  ]}
  value={ctrl.monitorView}
  onChange={ctrl.setMonitorView}
  size="sm"              // the 24 / 28 / 36 ladder; `xs` is the default
  ariaLabel="Monitor view"
  testIdPrefix="monitor-view"
/>
```

Reach for [`ModalTabBar`](#modaltabbar) instead when the control is a modal's or a drawer's own
tab strip. That is a tray rather than a bordered row, it wraps, and it carries indicator dots.

What an option can carry, beside its `key` and `label`:

| Field | For |
|---|---|
| `icon` | drawn at 13px before the label, per the query toolbar's rule: 13px beside a label |
| `labelClass` | hides the words at a width and keeps the icon, as Slow Queries does on a container query. The name survives, because the input carries `aria-label={label}` |
| `badge` | rendered after the label — Slow Queries' history count |
| `testId` | overrides `${testIdPrefix}-${key}`, for a hook keyed on something the key is not. The poll interval names its segments `monitor-interval-1s`, because `1s` is what is on screen |
| `description`, `preview`, `disabled` | a second line, a drawing above the label, and an option nobody can pick |

The group also takes `layout`, for tiles or a row that wraps, and `fill`, for segments that share the width.

**It does not take these.** A `--color-primary` fill, which is
the action treatment and reads as already pressed beside a real submit button. A
`--color-primary` label on the selection wash, whose contrast is too low in some built-in
themes, because both colours derive from the brand and move together. And a ring or an
inset shadow, which doubles the group's own border inside its `overflow-hidden` and leaves a stub
at the seam. `src/renderer/primitives/form/segmentedGroup/__tests__/segmentedGroup.client.test.tsx`
fails on each of them.

**`onChange(key)` is the whole API. There is no per-option handler.** The connection dialog's two
halves do different work: switching to a URI asks before dropping a credential the URI cannot
describe. That is a function of the key, so the call site branches inside `onChange`.

**Re-selecting the chosen segment writes nothing.** The segments are real
`<input type="radio">`s, and React calls `onChange` only for a radio whose checked value moved. If a view needs
a refresh gesture, give it a Refresh control.

## A control beside a control shares its box

A button in a row with a field takes the field's height, the field's corner and the field's edge
token. A smaller or dimmer button beside a field, such as an ASC/DESC toggle, is barely
noticeable.

## Help text: the label is the trigger

**`InfoTip` wraps the words it explains**, rather than sitting beside them as a small ⓘ.

```tsx
<InfoTip text="Open connections right now">Current</InfoTip>
```

The label gets a dashed underline at 40% of its own colour, going to full strength on hover and
keyboard focus. It inherits type and colour from its surroundings, so it drops into a `text-10
font-mono` row or a `text-sm` card title without being restyled. The target is then a word and not a glyph, and a screen reader announces the thing being
explained and not a generic "More information". Pass `underline="hover"` or `underline="none"` where a
line under every label would be too much.

**Use the ⓘ form only where a label cannot be the trigger.** Pass no children when:

1. **The label is already inside another control** — nesting a button in a button. The sortable
   column headers in `slowQueriesCells.tsx`.
2. **The thing explained is not words** — a `Pill`, a chip. An underline inside a pill is noise.
3. **There is no label at all** — a tip about a group of buttons, such as the Live/History/Profiler
   modes in `slowQueriesModeControls.tsx`.

The `className` prop is for the wrapper's own layout (`truncate`, `min-w-0`) and never for its
colour or type.
