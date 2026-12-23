import { cn } from '@renderer/utils/cn';
import { cva } from 'class-variance-authority';
import type React from 'react';
import { type ReactNode, useLayoutEffect, useRef } from 'react';
import type { IconType } from 'react-icons';
import { MdExpandMore } from 'react-icons/md';

/**
 * A collapsible section on native `<details>` and `<summary>`, one for the whole app. The native
 * elements give the keyboard and screen-reader behaviour for free: `<summary>` is focusable,
 * toggles on Enter and Space, and announces its state.
 *
 * The browser marker is removed (`list-none` and the WebKit pseudo-element) and replaced with a
 * rotating chevron, with `motion-reduce:transition-none`.
 *
 * React cannot own a `<details>` outright: the browser toggles it itself. With `open`, the
 * browser's toggle is overwritten unless `onOpenChange` accepts it. Pass `open` only when a
 * controller needs the state; otherwise use `defaultOpen`.
 */
type DisclosureVariant = 'compact' | 'heading' | 'inline';

export interface DisclosureProps {
  /** The always-visible label. A string gets the variant's own type treatment. */
  summary: ReactNode;
  children: ReactNode;
  /**
   * Both presentations are boxless and differ only in the summary's type. `compact`: sentence case
   * at `text-sm`, for an "advanced options" reveal. `heading`: the house micro-label (`uppercase`
   * mono), matching `FormSection`'s `h3`. `inline`: `text-11`, as wide as its words with the
   * chevron right after them, for a reveal in a dense band. There is no boxed variant: a bordered
   * disclosure around `FormSection`s nests a tinted box in a tinted box (`guides/ui-guide.md`).
   */
  variant?: DisclosureVariant;
  /**
   * Leading icon on the summary. Matches `FormSection`'s `icon` exactly in both variants — 13px
   * on `--color-foreground-tertiary` — so a disclosure heading and a section heading in one
   * dialog are the same thing drawn the same way.
   */
  icon?: IconType;
  /** Uncontrolled initial state. Ignored when `open` is passed. */
  defaultOpen?: boolean;
  /** Controlled state. Requires `onOpenChange` — see the note above about native `<details>`. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  /** Spacing/typography for the revealed body. Defaults to the variant's own. */
  bodyClassName?: string;
  'data-testid'?: string;
}

const root = cva('group', {
  variants: { variant: { compact: '', heading: '', inline: '' } },
  defaultVariants: { variant: 'compact' }
});

/*
 * `list-none` and the WebKit pseudo-element cover different browsers. `cursor-pointer` is explicit:
 * `main.css` gives it to `button:not(:disabled)`, and a `<summary>` is not a button.
 */
/*
 * The summary is a control and hovers like one, so it does not look like a static section heading;
 * not `text-primary`. No horizontal padding or negative margin: the summary already fills the
 * `<details>`, and a `-mx-2 px-2` bleed would overflow it by 8px, which `bun run layout:check`
 * reports. `-my-1 py-1` grows the band within the flow.
 */
const SUMMARY_BASE =
  'flex items-center gap-2 cursor-pointer list-none select-none ' +
  '[&::-webkit-details-marker]:hidden focus-visible:ring-1 focus-visible:ring-border-focus ' +
  '-my-1 py-1 rounded-md transition-colors hover:bg-hover';

const summaryStyle = cva(SUMMARY_BASE, {
  variants: {
    variant: {
      compact: 'text-sm text-foreground-secondary hover:text-foreground',
      /* Matches `FormSection`'s `h3` exactly — `uppercase` with NO tracking, which is the house
         micro-label rule `bun run lint:tokens` enforces. */
      heading: 'text-10 font-mono uppercase text-foreground-secondary hover:text-foreground',
      inline: 'w-fit gap-1 text-11 text-foreground-secondary hover:text-foreground'
    }
  },
  defaultVariants: { variant: 'compact' }
});

const bodyStyle = cva('', {
  variants: {
    variant: { compact: 'mt-2 space-y-2.5', heading: 'mt-2.5 space-y-2.5', inline: 'mt-1.5' }
  },
  defaultVariants: { variant: 'compact' }
});

export const Disclosure: React.FC<DisclosureProps> = ({
  summary,
  children,
  variant = 'compact',
  icon: Icon,
  defaultOpen,
  open,
  onOpenChange,
  className,
  bodyClassName,
  'data-testid': testId
}) => {
  const controlled = open !== undefined;
  const ref = useRef<HTMLDetailsElement>(null);

  /*
   * A second guard for controlled mode. `preventDefault` on the summary click is the real
   * mechanism, but happy-dom toggles `<details>` anyway, and React writes nothing when `open` stays
   * the same while the DOM differs. This reasserts the owner's value after every render; no
   * dependency array, because the DOM can diverge without `open` changing.
   */
  useLayoutEffect(() => {
    const el = ref.current;
    if (!controlled || !el || open === undefined) return;
    if (el.open !== open) el.open = open;
  });

  return (
    <details
      ref={ref}
      className={cn(root({ variant }), className)}
      /*
       * One attribute for both modes: `<details>` has no `defaultOpen`, and a spread of one would
       * render a dead `defaultopen` attribute. Uncontrolled works because React diffs against its
       * own previous props, not the DOM, so an unchanged `open` never overwrites the browser's
       * toggle.
       */
      open={controlled ? open : defaultOpen}
      /*
       * UNCONTROLLED only. In controlled mode the click handler below has already stopped the
       * native toggle, so `toggle` never fires and reporting through it would be silent.
       */
      onToggle={
        !controlled && onOpenChange
          ? (event) => onOpenChange((event.currentTarget as HTMLDetailsElement).open)
          : undefined
      }
      data-testid={testId}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: `<summary>` is NOT a static element — it is the disclosure's own button per the HTML spec: focusable with no `tabIndex`, activated by Enter and Space, and announced with its expanded state. Biome's interactive-element allowlist simply does not include it, and the rule's suggested fix is worse than the finding: a `role` on a `<summary>` REPLACES the native disclosure semantics this primitive exists to get for free. A sixth blind-spot family — see `pitfalls/biome-a11y-rules-and-their-blind-spots.md`. */}
      <summary
        className={summaryStyle({ variant })}
        /*
         * Controlled mode prevents the native toggle rather than correcting it: if an owner ignores
         * a change, `open` stays `false`, React writes nothing, and the element would stay open.
         * Enter and Space on a `<summary>` dispatch a click, so the keyboard comes through here
         * too.
         */
        onClick={
          controlled
            ? (event) => {
                event.preventDefault();
                onOpenChange?.(!open);
              }
            : undefined
        }
      >
        {/* 13px on `--color-foreground-tertiary`, the same treatment `FormSection` gives its
            own icon and for the same reason: the icon decorates the label, so it does not
            out-shout it. */}
        {Icon && <Icon size={13} className="shrink-0 text-foreground-tertiary" />}
        <span className="flex-1 min-w-0">{summary}</span>
        {/*
          The chevron points DOWN closed and up open, rotating in place. `aria-hidden` because
          `<summary>` already announces the state, and a second announcement of "expanded" from
          an icon is noise.

          The rotation reads the chevron's OWN `<details>` through a child selector. `group-open:`
          matches any open `.group` above the chevron, so a closed Disclosure inside an open one
          would point up. A named group does not help, because both Disclosures carry the same
          name.
        */}
        <MdExpandMore
          size={variant === 'compact' ? 16 : 14}
          aria-hidden="true"
          className="shrink-0 transition-transform duration-150 motion-reduce:transition-none [details[open]>summary>&]:-rotate-180"
        />
      </summary>
      <div className={cn(bodyStyle({ variant }), bodyClassName)}>{children}</div>
    </details>
  );
};
