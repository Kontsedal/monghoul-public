/** The badge over the query editor while its types load, and for a moment once they are in. */
import { FORMAT_BUTTON_CLEAR_RIGHT_PX } from '../formatButton';
import type { IntellisenseReadiness } from './useIntellisenseReadiness';

export const IntellisenseBadge = ({ status }: { status: IntellisenseReadiness }) => {
  if (status === 'hidden') return null;
  return (
    <div
      // Named so a caller can wait for the editor to be SETTLED rather than merely mounted.
      // `.storybook/scene.tsx` does: a screenshot taken while this is up shows a spinner
      // pinned to the editor, which reads as a stuck UI rather than as the half-second it
      // really is. Matching on the copy instead would break the moment it is reworded.
      data-testid="intellisense-status"
      data-status={status}
      style={{
        position: 'absolute',
        top: 6,
        // Left of the Format button, never under it.
        right: FORMAT_BUTTON_CLEAR_RIGHT_PX,
        display: 'flex',
        alignItems: 'center',
        gap: 5,
        padding: '2px 8px',
        borderRadius: 4,
        fontSize: 11,
        lineHeight: '16px',
        pointerEvents: 'none',
        zIndex: 10,
        backgroundColor: 'var(--color-background-secondary)',
        color: status === 'ready' ? 'var(--color-success)' : 'var(--color-foreground-secondary)',
        opacity: status === 'ready' ? 0.8 : 0.9,
        transition: 'opacity 0.3s ease, color 0.3s ease'
      }}
    >
      {status === 'loading' && (
        <span
          className="intellisense-spinner"
          style={{
            display: 'inline-block',
            width: 8,
            height: 8,
            borderRadius: '50%',
            border: '1.5px solid currentColor',
            borderTopColor: 'transparent'
          }}
        />
      )}
      {status === 'loading' ? 'IntelliSense loading...' : 'IntelliSense ready'}
    </div>
  );
};
