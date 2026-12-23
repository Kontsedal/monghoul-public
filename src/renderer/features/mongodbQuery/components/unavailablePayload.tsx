/**
 * The view of a query tab saved by a newer version of Monghoul.
 *
 * The tab holds the stored code and no connection. It shows the notice, the code read-only and
 * Copy query, and nothing else: there is no editor to type into, so nothing saves over the row,
 * and no toolbar, so nothing runs. The newer build that wrote the row opens it as it was.
 */
// `editor/lazy`, not the `@renderer/editor` barrel: see `jsonViewer.view.tsx`.
import { LazyMonacoViewer } from '@renderer/editor/lazy';
import { Button } from '@renderer/primitives/form/button';
import { UNAVAILABLE_TAB_TEXT } from '@shared/providers/mongodb/mongoTabPayload';
import { MdContentCopy } from 'react-icons/md';

export function UnavailablePayload({
  code,
  onCopy
}: {
  code: string;
  onCopy: () => void;
}): React.JSX.Element {
  return (
    <div className="h-full flex flex-col" data-testid="query-tab-unavailable-payload">
      <div
        className="shrink-0 flex items-center gap-2 h-8 px-2 border-b text-11"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--color-warning) 8%, var(--color-background))',
          borderColor: 'var(--color-border)',
          color: 'var(--color-foreground-secondary)'
        }}
      >
        <span role="status" className="flex-1 truncate" title={UNAVAILABLE_TAB_TEXT}>
          {UNAVAILABLE_TAB_TEXT}
        </span>
        {code !== '' && (
          <Button size="sm" variant="secondary" onClick={onCopy} data-testid="unavailable-copy">
            <MdContentCopy size={13} />
            Copy query
          </Button>
        )}
      </div>
      <div className="flex-1 overflow-hidden bg-background-secondary">
        <LazyMonacoViewer value={code} language="javascript" readOnly={true} />
      </div>
    </div>
  );
}
