import { cn } from '@renderer/utils/cn';
import { useState } from 'react';
import { MdClose, MdDownload, MdUpdate } from 'react-icons/md';

interface UpdateBannerProps {
  version?: string;
  /** The app cannot install the update, so the button opens the download page. */
  manual?: boolean;
  installing?: boolean;
  error?: string | null;
  onInstall?: () => void;
}

/**
 * A dismissal hides what the banner said at that moment, and nothing after it: an install started
 * from the App Menu still shows its banner and its failure, and a newer version found by a later
 * check is still announced.
 */
export function UpdateBanner({ version, manual, installing, error, onInstall }: UpdateBannerProps) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  const shown = `${version ?? ''}\n${error ?? ''}`;

  if (!version) return null;
  if (!installing && dismissed === shown) return null;

  // Functional theme-tinted gradient (accent depends on error vs info) — kept inline
  // because the accent color is computed at runtime.
  const accent = error ? 'var(--color-error)' : 'var(--color-info)';

  return (
    <div
      className="flex items-center justify-center gap-2 px-3 py-1.5 text-11 font-medium shrink-0"
      style={{
        background: `linear-gradient(135deg, color-mix(in srgb, ${accent} 15%, var(--color-background)) 0%, color-mix(in srgb, ${accent} 5%, var(--color-background)) 100%)`,
        borderBottom: `1px solid color-mix(in srgb, ${accent} 20%, transparent)`
      }}
    >
      {installing ? (
        <MdDownload
          size={14}
          className={cn('shrink-0 animate-pulse', error ? 'text-error' : 'text-info')}
        />
      ) : (
        <MdUpdate size={14} className={cn('shrink-0', error ? 'text-error' : 'text-info')} />
      )}
      <span className="text-foreground-secondary">
        {error ? error : installing ? `Installing v${version}...` : `v${version} is available`}
      </span>
      {!installing && (
        <button
          type="button"
          onClick={onInstall}
          className={cn(
            'text-10 font-semibold px-2 py-0.5 rounded transition-colors text-action-text',
            error ? 'bg-error' : 'bg-info'
          )}
        >
          {error ? 'Retry' : manual ? 'Open Download Page' : 'Update & Restart'}
        </button>
      )}
      {!installing && (
        <button
          type="button"
          onClick={() => setDismissed(shown)}
          aria-label="Dismiss"
          title="Dismiss"
          className="flex p-0 ml-1 transition-colors text-foreground-tertiary"
        >
          <MdClose size={14} />
        </button>
      )}
    </div>
  );
}
