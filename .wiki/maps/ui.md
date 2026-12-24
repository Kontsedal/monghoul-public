# Map: UI rules and smells

How the interface looks, and why. This map holds the rules under every view, the conventions for
modals and tabs, themes and colour, layout at every width, and the CSS traps that broke a view. Each line is one page
and the question it answers. Back to [the router](../index.md).

## The rules

- [ui-guide](../guides/ui-guide.md): how must a view look and behave, which patterns do I avoid, and how do I review one?
- [modal-conventions](../guides/modal-conventions.md): what shape must a modal have: sections, footers, confirms, sizes?
- [modal-conventions-components](../guides/modal-conventions-components.md): which block or control do I use?
- [modal-conventions-layout](../guides/modal-conventions-layout.md): which width, text size and colour?
- [modal-conventions-stack](../guides/modal-conventions-stack.md): who gets Escape, and how does a covered modal return?
- [modal-conventions-tasks](../guides/modal-conventions-tasks.md): how does a modal run, cancel and report a task?
- [modal-conventions-forms](../guides/modal-conventions-forms.md): how do I label formats and build row lists?
- [modal-id-from-context](../pitfalls/modal-id-from-context.md): where must `closeModal` get its id from?
- [tab-conventions](../guides/tab-conventions.md): what toolbar does every tab wear, and what goes in each group?
- [tab-strip-signal-channels](../decisions/tab-strip-signal-channels.md): what does a tab in the strip show, and why no dirty dot?
- [no-width-may-break-the-content](../decisions/no-width-may-break-the-content.md): why is `layout:check` red, at any width?
- [a-named-stacking-scale](../decisions/a-named-stacking-scale.md): which `--z-*` level does a floating surface take?

## Components

- [renderer-primitives](../modules/renderer-primitives.md): which design-system atoms exist for forms, feedback, layout and modals?
- [renderer-shared-components](../modules/renderer-shared-components.md): which composite components exist: Modal, Menu, Tree, Tabs?
- [native-html-vs-shared-primitives](../pitfalls/native-html-vs-shared-primitives.md): why not a native `<select>` or `<button>`?
- [biome-a11y-rules-and-their-blind-spots](../pitfalls/biome-a11y-rules-and-their-blind-spots.md): when is an a11y suppression correct?
- [ui-feature-visibility-debloater](../decisions/ui-feature-visibility-debloater.md): how can a user hide UI they do not use?
- [feature-visibility-guardrails](../pitfalls/feature-visibility-guardrails.md): what must never be hideable, and why is `featureId` global?

## Themes and colour

- [theme](../modules/theme.md): how does a palette become a full theme, with type colours and a Monaco theme?
- [the-brand-themes-are-fitted-not-picked](../decisions/the-brand-themes-are-fitted-not-picked.md): how were Monghoul Dark's colours chosen?
- [a-ported-palette-keeps-its-colours](../decisions/a-ported-palette-keeps-its-colours.md): which themes are fitted to the contrast floor?
- [a-control-border-at-3to1-is-a-stroke-at-text-contrast](../pitfalls/a-control-border-at-3to1-is-a-stroke-at-text-contrast.md): why is a control's border brighter than its text?
- [a-hue-offset-cannot-know-the-hue-it-landed-on](../pitfalls/a-hue-offset-cannot-know-the-hue-it-landed-on.md): why did a chart series land on the wrong hue?
- [two-font-size-scales-that-agree-only-at-the-default-theme](../pitfalls/two-font-size-scales-that-agree-only-at-the-default-theme.md): why is `text-xs` 10px, and what scales it?

## CSS and layout traps

- [unlayered-css-beats-every-tailwind-utility](../pitfalls/unlayered-css-beats-every-tailwind-utility.md): why does a utility do nothing?
- [tailwind-merge-eats-the-text-size](../pitfalls/tailwind-merge-eats-the-text-size.md): why did `cn()` drop `text-10`?
- [two-states-one-css-property](../pitfalls/two-states-one-css-property.md): why did a focus ring hide a search match?
- [a-flex-items-children-are-not-flex-items](../pitfalls/a-flex-items-children-are-not-flex-items.md): why did a wrapper move a button's icon?
- [a-container-query-measures-one-element-and-the-children-obey-another](../pitfalls/a-container-query-measures-one-element-and-the-children-obey-another.md): why does a breakpoint fire at the wrong width?
- [a-panel-measured-before-it-has-its-width](../pitfalls/a-panel-measured-before-it-has-its-width.md): why was a list placed far from its input?
- [a-rect-measured-mid-animation-is-scaled](../pitfalls/a-rect-measured-mid-animation-is-scaled.md): why did a menu end past the window?
- [a-badge-background-snaps-and-its-text-does-not](../pitfalls/a-badge-background-snaps-and-its-text-does-not.md): why is a digit off centre?
- [a-pointer-transparent-overlay-sends-clicks-to-what-it-hides](../pitfalls/a-pointer-transparent-overlay-sends-clicks-to-what-it-hides.md): why does a click go through an overlay?
- [visibility-visible-shows-through-a-hidden-tab](../pitfalls/visibility-visible-shows-through-a-hidden-tab.md): why did a hidden tab show?
