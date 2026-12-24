import type { CapabilityFlags } from '@renderer/features/userManagement/capability';
import { memo } from 'react';
import { MdInfoOutline, MdWarningAmber } from 'react-icons/md';

/**
 * ONE table, and both readers take it from here.
 *
 * The chip draws it in the toolbar and the tab's narrow summary draws it below the floor, where
 * the chip itself is not rendered. A second copy is how one mode ends up with two names — the
 * same reason `components/tabs/tabIcons.ts` is the only table of tab glyphs.
 */
export const CAPABILITY_WORD: Partial<Record<CapabilityFlags['mode'], string>> = {
  'self-only': 'read-only · self',
  'atlas-readonly': 'read-only · atlas',
  'auth-disabled': 'no auth'
};

/**
 * Compact indicator for a degraded capability mode: a pill at toolbar-control height
 * (`guides/tab-conventions.md`) with a short label and the full explanation on hover. Its border is
 * `--color-border-control` (the `--color-border` hairline measures 1.29:1 here). `text-10`,
 * matching the row's numeric family. The ground stays untinted `background-secondary`, so it does
 * not collide with the amber-washed risk chips in the table.
 */
export const CapabilityChip = memo(function CapabilityChip({
  cap,
  compact = false
}: {
  cap: CapabilityFlags;
  /**
   * Drop the word and keep the glyph, at the narrowest toolbar tier.
   *
   * It is the LAST thing the row sheds, after every button's label, because the glyph says
   * severity and nothing else: a warning triangle cannot tell `no auth` from `read-only · self`.
   * The full message stays in `title` at every tier, and a visually hidden span carries the word
   * as well as the message, so a screen reader is unaffected by the width.
   */
  compact?: boolean;
}) {
  if (!cap.banner) return null;
  const warning = cap.banner.variant === 'warning';
  const label = CAPABILITY_WORD[cap.mode] ?? cap.mode;
  return (
    <span
      className="inline-flex items-center gap-1 h-6 px-2 rounded-md border text-10 font-medium whitespace-nowrap shrink-0"
      style={{
        color: warning ? 'var(--color-warning)' : 'var(--color-foreground-secondary)',
        borderColor: 'var(--color-border-control)',
        backgroundColor: 'var(--color-background-secondary)'
      }}
      title={cap.banner.message}
    >
      {warning ? <MdWarningAmber size={13} /> : <MdInfoOutline size={13} />}
      {!compact && label}
      {/*
        HTML first, ARIA second. An `aria-label` on a bare `<span>` is not supported — the span
        has no role to carry it — and `guides/ui-guide.md` names exactly that habit: a control
        assembled from what a control looks like rather than from what one IS. A visually hidden
        span says the whole thing instead, so the width costs a screen reader nothing: it carries
        the word as well when the word is not drawn.
      */}
      <span className="sr-only">
        {compact ? `${label} — ${cap.banner.message}` : cap.banner.message}
      </span>
    </span>
  );
});
