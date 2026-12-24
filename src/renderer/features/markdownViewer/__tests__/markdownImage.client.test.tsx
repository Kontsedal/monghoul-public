import { MarkdownPreview } from '@renderer/features/markdownViewer/markdownViewer.view';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The Markdown preview's images under the window's Content Security Policy, which loads images
 * only from the app and `data:` URLs. A remote image is never a silent broken image: it shows a
 * placeholder that says it is not loaded, and Load reads it through the sidecar.
 */

const PIXEL = 'data:image/png;base64,iVBORw0KGgo=';

describe('a Markdown image', () => {
  it('shows a remote image as a placeholder with no request, and loads it on Load', async () => {
    const load = vi.fn(async (_url: string) => ({ dataUrl: PIXEL }));
    const { container } = render(
      <MarkdownPreview content="![Diagram](https://example.com/d.png)" loadImage={load} />
    );

    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText(/Diagram/)).toBeInTheDocument();
    expect(screen.getByText(/example\.com/)).toBeInTheDocument();
    expect(screen.getByText(/not loaded/)).toBeInTheDocument();
    expect(load).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Load image' }));
    });
    await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe(PIXEL));
    expect(load).toHaveBeenCalledWith('https://example.com/d.png');
    expect(container.querySelector('img')?.getAttribute('alt')).toBe('Diagram');
  });

  it('says why when Load fails, and offers the browser', async () => {
    const load = vi.fn(async () => ({ error: 'The server answered 404.' }));
    render(<MarkdownPreview content="![Chart](https://example.com/c.png)" loadImage={load} />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Load image' }));
    });
    await waitFor(() => expect(screen.getByText(/The server answered 404\./)).toBeInTheDocument());
    const open = screen.getByRole('link', { name: 'Open in browser' });
    expect(open.getAttribute('href')).toBe('https://example.com/c.png');
  });

  it('draws a data image and an image of the app itself at once', () => {
    const { container } = render(
      <MarkdownPreview
        content={`![dot](${PIXEL})\n\n![logo](./assets/logo.svg)`}
        loadImage={vi.fn()}
      />
    );
    const sources = [...container.querySelectorAll('img')].map((img) => img.getAttribute('src'));
    expect(sources).toEqual([PIXEL, './assets/logo.svg']);
  });

  it('turns an image that fails to draw into a placeholder, not a broken image', async () => {
    const { container } = render(
      <MarkdownPreview content="![gone](./assets/missing.png)" loadImage={vi.fn()} />
    );
    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    await act(async () => {
      fireEvent.error(img as HTMLImageElement);
    });
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText(/could not be shown/)).toBeInTheDocument();
  });

  it('keeps a loaded image when the preview draws again, as it does while the note is edited', async () => {
    const load = vi.fn(async (_url: string) => ({ dataUrl: PIXEL }));
    const content = 'Text\n\n![Diagram](https://example.com/d.png)';
    const { container, rerender } = render(<MarkdownPreview content={content} loadImage={load} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Load image' }));
    });
    await waitFor(() => expect(container.querySelector('img')).not.toBeNull());

    rerender(<MarkdownPreview content={`${content}\n\nMore text`} loadImage={load} />);

    expect(container.querySelector('img')?.getAttribute('src')).toBe(PIXEL);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
