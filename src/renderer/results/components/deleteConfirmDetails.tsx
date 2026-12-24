import { memo } from 'react';

interface DeleteConfirmDetailsProps {
  idPreviews: string[];
  remaining: number;
  isProtected: boolean;
}

export const DeleteConfirmDetails = memo<DeleteConfirmDetailsProps>(
  ({ idPreviews, remaining, isProtected }) => {
    return (
      <div className="space-y-2">
        <div
          className="rounded border px-2.5 py-2 font-mono text-11 leading-relaxed overflow-hidden"
          style={{
            backgroundColor: 'var(--color-background-secondary)',
            borderColor: 'var(--color-border)',
            color: 'var(--color-foreground)'
          }}
        >
          <ul className="space-y-0.5">
            {idPreviews.map((preview, i) => (
              <li key={i} className="truncate" title={preview}>
                {preview}
              </li>
            ))}
          </ul>
          {/* Metadata under the data, so a step DOWN in size from the ids it counts. */}
          {remaining > 0 ? (
            <div className="mt-1 text-10" style={{ color: 'var(--color-foreground-tertiary)' }}>
              + {remaining} more
            </div>
          ) : null}
        </div>
        {isProtected ? (
          <div
            className="rounded border px-2.5 py-1.5 text-11"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--color-warning) 12%, transparent)',
              borderColor: 'color-mix(in srgb, var(--color-warning) 40%, transparent)',
              color: 'var(--color-foreground-secondary)'
            }}
          >
            This connection is write-protected. Confirming will bypass write protection for this
            action.
          </div>
        ) : null}
      </div>
    );
  }
);

DeleteConfirmDetails.displayName = 'DeleteConfirmDetails';
