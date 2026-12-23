import type { AppInfoController } from '@renderer/features/footer/components/appInfo/appInfo.types';
import { memo } from 'react';
import { MdSettings } from 'react-icons/md';

export const AppInfoView = memo(function AppInfoView({
  controller
}: {
  controller: AppInfoController;
}) {
  const { version, onToggle, onVersionClick } = controller;

  return (
    /*
      Shrinkable, and the version goes before the wordmark does. A button that cannot give way
      overflows the footer's left group in a narrow window, and `tauri.conf.json` sets no
      `minWidth`. The version is the part nobody reads at that size and it is still one click away
      in the panel this button opens; `sm` is where the footer already collapses its right-hand
      controls. The wordmark truncates only if that is not enough, and the `title` keeps it
      readable.
    */
    <div className="relative shrink min-w-0">
      {/*
        The gear and the colour both say CLICKABLE. Every other footer button carries an icon and
        takes `.footer-btn`'s `--color-foreground-secondary`; tertiary is the shade the footer
        uses for text nobody can act on, and this button opens the Settings drawer.
      */}
      <button
        type="button"
        onClick={onToggle}
        className="footer-btn text-11 font-medium min-w-0 max-w-full"
        title="Settings, and about Monghoul"
        data-testid="footer-app-info-btn"
      >
        <MdSettings size={14} style={{ color: 'inherit' }} className="shrink-0" />
        {/*
          The wordmark and the version share a BASELINE, not a box. `.footer-btn` centres each
          child's line box, but `Monghoul` is IBM Plex Sans and the version is the mono face, and
          two fonts put their baseline at different heights inside the same line box. The gear
          stays a direct child, so it is centred on the row rather than hung from a text baseline.
        */}
        <span className="flex items-baseline gap-1.5 min-w-0">
          <span className="truncate min-w-0">Monghoul</span>
          {/*
            Addressable so `bun run visual:check` can mask it: the version changes on every release.
            No `opacity`: over `.footer-btn` it falls to 2.53-3.80:1 in every built-in theme, and
            `themeContrast.client.test.ts` reads token pairs, so it cannot see an alpha multiplier.

            The version is the seven-click gesture's target. The button around it toggles the
            settings drawer, so the click stops here and `onVersionClick` does the button's job for
            a lone click. A `<span>`, because a button may not contain interactive content.
          */}
          {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: the interactive element is the <button> this span sits inside, which is keyboard-operable and named already. */}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: same element, same reason — the control is the button around it, not this span. */}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: a key handler here would SHADOW the parent button's Enter and Space, and a <button> may not contain interactive content, so the span cannot become a control of its own. The gesture is a hidden pointer shortcut that support asks for, not a control. */}
          <span
            data-testid="footer-app-version"
            className="font-mono shrink-0 hidden sm:inline text-[var(--color-foreground-tertiary)]"
            onClick={(e) => {
              e.stopPropagation();
              onVersionClick();
            }}
          >
            v{version}
          </span>
        </span>
      </button>
    </div>
  );
});
