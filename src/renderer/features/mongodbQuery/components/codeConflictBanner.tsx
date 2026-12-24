/**
 * The code conflict banner. Something else saved this tab's code (an assistant over MCP, or a
 * second window) after the text this window based its edits on, so the window's save lane holds the
 * local text and waits for a choice: "Use mine" saves it over the stored text, "Use theirs" loads
 * the stored text.
 *
 * It attaches to the tab's member and renders nothing while there is no conflict, so the query
 * tab view does not change shape for the common case.
 */
import { useValue } from '@kontsedal/olas-react';
import type { QueryTabApi } from '@renderer/features/mongodbQuery/queryTab.controller';
import { useTabMember } from '@renderer/hooks/useTabMember';
import { Button } from '@renderer/primitives/form/button';

export function CodeConflictBanner({ tabId }: { tabId: string }): React.JSX.Element | null {
  const api = useTabMember<QueryTabApi>(tabId);
  if (api === null) return null;
  return <CodeConflictBannerBound api={api} />;
}

/** Split out so the hooks below are never called conditionally. */
function CodeConflictBannerBound({ api }: { api: QueryTabApi }): React.JSX.Element | null {
  const conflict = useValue(api.codeConflict);
  if (conflict === null) return null;
  return <ConflictBanner onTheirs={api.keepTheirCode} onMine={api.keepMyCode} />;
}

/**
 * The banner itself, for every engine's editor: a PostgreSQL draft shows the same one over its
 * request.
 */
export function ConflictBanner({
  text = 'This query was saved from elsewhere while you edited it.',
  onTheirs,
  onMine
}: {
  /** What was saved; a Redis console names itself. */
  text?: string;
  onTheirs: () => void;
  onMine: () => void;
}): React.JSX.Element {
  return (
    <div
      data-testid="code-conflict-banner"
      role="alert"
      className="shrink-0 flex items-center gap-2 h-8 px-2 border-b text-11"
      style={{
        backgroundColor: 'color-mix(in srgb, var(--color-warning) 8%, var(--color-background))',
        borderColor: 'var(--color-border)',
        color: 'var(--color-foreground-secondary)'
      }}
    >
      <span className="flex-1 truncate" title={text}>
        {text}
      </span>
      <Button size="sm" variant="secondary" onClick={onTheirs} data-testid="code-conflict-theirs">
        Use theirs
      </Button>
      <Button size="sm" variant="primary" onClick={onMine} data-testid="code-conflict-mine">
        Use mine
      </Button>
    </div>
  );
}
