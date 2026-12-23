import { Button } from '@renderer/primitives/form/button';
import { type ImgHTMLAttributes, useState } from 'react';
import { MdImage } from 'react-icons/md';

/** What the sidecar answers for a remote image (`system.remoteImage`). */
type ImageAnswer = { dataUrl: string } | { error: string };
export type LoadImage = (url: string) => Promise<ImageAnswer>;

/** An address on the internet, which the window does not load itself. */
function remoteUrl(src: string | undefined): URL | null {
  if (!src) return null;
  try {
    const url = new URL(src);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

type State =
  | { kind: 'waiting' }
  | { kind: 'loading' }
  | { kind: 'loaded'; dataUrl: string }
  | { kind: 'failed'; reason: string };

/** The box that stands where an image is not drawn, with what the user can do about it. */
function Placeholder({ children }: { children: React.ReactNode }) {
  return (
    <span
      className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 rounded border px-2 py-1 text-11 align-middle"
      style={{
        borderColor: 'var(--color-border)',
        color: 'var(--color-foreground-secondary)',
        backgroundColor: 'var(--color-background-secondary)'
      }}
      data-testid="markdown-image-placeholder"
    >
      <MdImage size={14} className="shrink-0" />
      {children}
    </span>
  );
}

/**
 * A Markdown image under the window's Content Security Policy, which loads images only from the
 * app and `data:` URLs. A `data:` image and one of the app's own files are drawn. An image from
 * the internet shows a placeholder, and Load reads it through the sidecar as a `data:` URL, so the
 * window makes no request of its own. An image that fails to draw becomes a placeholder too, never
 * a silent broken image.
 */
export function MarkdownImage({
  src,
  alt,
  title,
  load
}: Pick<ImgHTMLAttributes<HTMLImageElement>, 'alt' | 'title'> & {
  src?: string | undefined;
  load: LoadImage;
}) {
  const remote = remoteUrl(src);
  const [state, setState] = useState<State>({ kind: 'waiting' });
  const [broken, setBroken] = useState(false);
  const name = alt ? `“${alt}”` : 'An image';

  if (!src) {
    return <Placeholder>{name} has no address the preview can show.</Placeholder>;
  }
  if (!remote || state.kind === 'loaded') {
    if (broken) return <Placeholder>{name} could not be shown.</Placeholder>;
    return (
      // biome-ignore lint/a11y/noNoninteractiveElementInteractions: `onError` is the image failing to draw, not a user's action; it swaps in the placeholder.
      <img
        src={state.kind === 'loaded' ? state.dataUrl : src}
        alt={alt ?? ''}
        title={title}
        onError={() => setBroken(true)}
      />
    );
  }

  const onLoad = async () => {
    setState({ kind: 'loading' });
    const answer = await load(remote.href).catch((error: unknown) => ({
      error: error instanceof Error ? error.message : 'The image could not be read.'
    }));
    setState(
      'dataUrl' in answer
        ? { kind: 'loaded', dataUrl: answer.dataUrl }
        : { kind: 'failed', reason: answer.error }
    );
  };

  return (
    <Placeholder>
      <span>
        {name} from {remote.host} is not loaded: the app loads no image from the internet by itself.
      </span>
      {state.kind === 'failed' ? (
        <>
          <span>{state.reason}</span>
          <a href={remote.href} target="_blank" rel="noopener noreferrer">
            Open in browser
          </a>
        </>
      ) : (
        <Button
          variant="link"
          size="xs"
          disabled={state.kind === 'loading'}
          onClick={() => void onLoad()}
          aria-label="Load image"
        >
          {state.kind === 'loading' ? 'Loading…' : 'Load'}
        </Button>
      )}
    </Placeholder>
  );
}
