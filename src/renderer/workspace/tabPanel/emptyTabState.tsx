import { useKeybindings } from '@renderer/keybindings/useKeybindings';
import { Button } from '@renderer/primitives/form/button';
import { isMac } from '@renderer/utils/platform';

const modKey = isMac() ? '⌘' : 'Ctrl+';

/**
 * The empty workspace. It has a button because the `+` new-tab affordance lives in the tab strip,
 * which is absent here; the button runs the command through `executeCommand`, the dispatcher the
 * chord reaches, with the keycap inside as on the first-run screen.
 */
export const EmptyTabState = () => {
  const { executeCommand } = useKeybindings();
  return (
    <div
      className="@container flex flex-col h-full items-center justify-center animate-empty-state-in"
      style={{
        background: `linear-gradient(to bottom, var(--color-background-secondary) 0%, var(--color-background) 100%)`
      }}
    >
      {/* `px-4` until the PANEL has room for `px-8`: at a 320px panel, 64px of padding would push
          the content 16px past the box. The column is never wider than its panel. A container
          query, because a split panel is narrow in a wide window. */}
      <div className="flex flex-col items-center gap-6 max-w-[min(28rem,100%)] text-center px-4 @sm:px-8">
        <div className="space-y-3">
          <h3
            className="text-lg font-semibold tracking-tight"
            style={{ color: 'var(--color-foreground)' }}
          >
            No editor tabs open
          </h3>
          <p
            className="text-sm leading-relaxed"
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            <strong className="font-medium" style={{ color: 'var(--color-primary)' }}>
              Double-click
            </strong>{' '}
            a collection to open a new editor tab and start writing queries.
          </p>
        </div>
        {/*
          Below a 320px panel the key cap goes and the label may shorten, with the whole label
          as its title. The button is the screen's one action, so it stays: on one unbreakable
          line it would run 16px past a 280px window. The title is on the cut span, not on the
          button, so a screen reader does not read the label twice.
        */}
        <Button
          variant="secondary"
          size="md"
          onClick={() => executeCommand('app.toggleCommandPalette')}
          data-testid="empty-tab-search"
          className="max-w-full"
        >
          <span className="truncate min-w-0" title={`Find a collection or query (${modKey}K)`}>
            Find a collection or query
          </span>
          <kbd
            className="text-10 px-1 py-px rounded border ml-1 @max-[320px]:hidden"
            style={{
              borderColor: 'var(--color-border)',
              backgroundColor: 'var(--color-background-tertiary)',
              color: 'var(--color-foreground-tertiary)'
            }}
          >
            {modKey}K
          </kbd>
        </Button>
        <div className="text-xs" style={{ color: 'var(--color-foreground-tertiary)' }}>
          Or right-click a collection for more options
        </div>
      </div>
    </div>
  );
};
