import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type FontPickerType =
  typeof import('@renderer/features/themeEditor/components/fontPicker').FontPicker;

/**
 * The module memoises the font list in a private module-level cache, so every test imports a
 * fresh copy after arranging what `queryLocalFonts` / `document.fonts.check` will answer.
 */
/**
 * `FontPicker`'s mount effect is `loadSystemFonts().then(setFonts)` — a bare promise, not a
 * query — so a case that never awaits leaves that `setFonts` to land outside `act` after the
 * test body has returned. One macrotask inside `act` covers both hops of the chain.
 */
const fontsLoaded = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

const loadPicker = async (): Promise<FontPickerType> => {
  vi.resetModules();
  const mod = await import('@renderer/features/themeEditor/components/fontPicker');
  return mod.FontPicker;
};

const withQueryLocalFonts = (families: string[] | Error) => {
  Object.defineProperty(window, 'queryLocalFonts', {
    configurable: true,
    writable: true,
    value: vi.fn(async () => {
      if (families instanceof Error) throw families;
      return families.map((family) => ({ family }));
    })
  });
};

/** happy-dom has no FontFaceSet, so stand one up for the availability probe. */
const availableFonts = (available: (family: string) => boolean) => {
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    writable: true,
    value: {
      check: (font: string) => available(font.replace(/^16px\s+"/, '').replace(/"$/, ''))
    }
  });
};

describe('FontPicker', () => {
  beforeEach(() => {
    availableFonts(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    // The picker feature-detects with `in window`, so the property must actually be absent
    // — not undefined — for the fallback path to run.
    delete (window as { queryLocalFonts?: unknown }).queryLocalFonts;
  });

  it('lists the OS fonts, skipping system-internal families', async () => {
    withQueryLocalFonts(['.AppleSystemUIFont', 'Inter', 'Inter', 'Arial']);
    const FontPicker = await loadPicker();
    render(<FontPicker label="UI Font" value="Inter" onChange={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Inter/ }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Arial' })).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /AppleSystemUIFont/ })).toBeNull();
    // Sorted, and de-duplicated by family.
    const list = screen.getByRole('button', { name: 'Arial' }).parentElement!;
    const options = [...list.children].map((b) => b.textContent);
    expect(options).toEqual(['Arial', 'Inter']);
  });

  it('falls back to the curated list when the API is missing', async () => {
    const FontPicker = await loadPicker();
    render(<FontPicker label="UI Font" value="Inter" onChange={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Inter/ }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Consolas/ })).toBeInTheDocument()
    );
    expect(screen.getByRole('button', { name: /Georgia/ })).toBeInTheDocument();
  });

  it('falls back when the API throws, and when it answers with nothing', async () => {
    withQueryLocalFonts(new Error('permission denied'));
    let FontPicker = await loadPicker();
    const denied = render(<FontPicker label="UI Font" value="Inter" onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Inter/ }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Georgia/ })).toBeInTheDocument()
    );
    denied.unmount();

    // An empty answer must not be cached as "this machine has no fonts".
    withQueryLocalFonts([]);
    FontPicker = await loadPicker();
    render(<FontPicker label="UI Font" value="Inter" onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Inter/ }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Georgia/ })).toBeInTheDocument()
    );
    expect(screen.queryByText('No fonts found')).toBeNull();
  });

  it('drops fonts the browser cannot actually render', async () => {
    availableFonts((family) => family !== 'Georgia');
    const FontPicker = await loadPicker();
    render(<FontPicker label="UI Font" value="Inter" onChange={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Inter/ }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Consolas/ })).toBeInTheDocument()
    );
    expect(screen.queryByRole('button', { name: 'Georgia' })).toBeNull();
  });

  it('tags monospace families and can restrict the list to them', async () => {
    const FontPicker = await loadPicker();
    const { unmount } = render(<FontPicker label="UI Font" value="Inter" onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Inter/ }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Georgia' })).toBeInTheDocument()
    );
    expect(screen.getByRole('button', { name: 'Consolas mono' })).toBeInTheDocument();
    unmount();

    render(<FontPicker label="Mono Font" value="Consolas" onChange={vi.fn()} monoOnly />);
    fireEvent.click(screen.getByRole('button', { name: /Consolas/ }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Menlo mono' })).toBeInTheDocument()
    );
    expect(screen.queryByRole('button', { name: 'Georgia' })).toBeNull();
  });

  it('classifies a monospace family by keyword on the fallback path too', async () => {
    // "Roboto Mono" is not in the curated mono set — only the keyword test catches it.
    withQueryLocalFonts(['Roboto Mono']);
    const FontPicker = await loadPicker();
    render(<FontPicker label="Mono Font" value="" onChange={vi.fn()} monoOnly />);

    fireEvent.click(screen.getByRole('button', { name: /Default/ }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Roboto Mono mono' })).toBeInTheDocument()
    );
  });

  it('reports the chosen family and closes', async () => {
    const onChange = vi.fn();
    const FontPicker = await loadPicker();
    render(<FontPicker label="UI Font" value="Inter" onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: /Inter/ }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Georgia' })).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Georgia' }));

    expect(onChange).toHaveBeenCalledWith('Georgia');
    expect(screen.queryByLabelText('Search fonts')).toBeNull();
  });

  it('shows the head of a font stack, or Default when there is none', async () => {
    const FontPicker = await loadPicker();
    const { rerender } = render(
      <FontPicker label="UI Font" value={'"IBM Plex Sans", Inter, sans-serif'} onChange={vi.fn()} />
    );
    expect(screen.getByRole('button', { name: /IBM Plex Sans/ })).toHaveAttribute(
      'aria-haspopup',
      'listbox'
    );

    rerender(<FontPicker label="UI Font" value="" onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Default/ })).toBeInTheDocument();

    await fontsLoaded();
  });

  it('filters as you search and says when nothing matches', async () => {
    const FontPicker = await loadPicker();
    render(<FontPicker label="UI Font" value="Inter" onChange={vi.fn()} />);
    await fontsLoaded();
    fireEvent.click(screen.getByRole('button', { name: /Inter/ }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Georgia' })).toBeInTheDocument()
    );

    fireEvent.change(screen.getByLabelText('Search fonts'), { target: { value: 'geor' } });
    expect(screen.getByRole('button', { name: 'Georgia' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Consolas/ })).toBeNull();

    fireEvent.change(screen.getByLabelText('Search fonts'), { target: { value: 'zzzz' } });
    expect(screen.getByText('No fonts found')).toBeInTheDocument();
  });

  // The list is a portal outside the panel, so it names its keyboard context itself: Cmd+S from
  // the list saves the theme rather than formatting the query tab behind the panel.
  it('marks the list as part of the themeEditor keyboard context', async () => {
    const FontPicker = await loadPicker();
    render(<FontPicker label="UI Font" value="Inter" onChange={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Inter/ }));
    await waitFor(() => expect(screen.getByLabelText('Search fonts')).toBeInTheDocument());

    const search = screen.getByLabelText('Search fonts');
    expect(search.closest('[data-kb-context="themeEditor"]')).not.toBeNull();
    await fontsLoaded();
  });

  it('clears the search when closed by Escape or an outside click', async () => {
    const FontPicker = await loadPicker();
    render(<FontPicker label="UI Font" value="Inter" onChange={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: /Inter/ });

    fireEvent.click(trigger);
    await waitFor(() => expect(screen.getByLabelText('Search fonts')).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('Search fonts'), { target: { value: 'geor' } });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(trigger);
    expect(screen.getByLabelText('Search fonts')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Search fonts'), { target: { value: 'geor' } });
    fireEvent.mouseDown(document.body);
    fireEvent.click(trigger);
    expect(screen.getByLabelText('Search fonts')).toHaveValue('');
    // Each open leaves a `loadSystemFonts().then(setFonts)` in flight, so the last one
    // needs draining too — without this the `setFonts` lands after the case returns.
    await fontsLoaded();
  });

  it('keeps the dropdown on screen when it flips above a control near the top', async () => {
    window.innerHeight = 300;
    vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 60,
      bottom: 84,
      left: 20,
      right: 220,
      width: 200,
      height: 24,
      x: 20,
      y: 60,
      toJSON: () => ({})
    } as DOMRect);

    const FontPicker = await loadPicker();
    render(<FontPicker label="UI Font" value="Inter" onChange={vi.fn()} />);
    await fontsLoaded();
    fireEvent.click(screen.getByRole('button', { name: /Inter/ }));
    await fontsLoaded();

    // 216px below is less than the 280px the dropdown needs, so it flips — and a naive
    // flip would land at -222.
    const dropdown = screen.getByLabelText('Search fonts').closest('.fixed')!;
    expect(dropdown).toHaveStyle({ top: '8px', width: '240px' });
  });

  /**
   * The font list is cached, and the cache expires so that a font installed while Monghoul runs
   * appears without a restart. Opening the picker is where the cache gets a chance to expire.
   */
  describe('the cache', () => {
    it('is not re-read on an open inside the TTL', async () => {
      withQueryLocalFonts(['Inter', 'Arial']);
      const FontPicker = await loadPicker();
      render(<FontPicker label="UI Font" value="Inter" onChange={vi.fn()} />);
      await fontsLoaded();
      const queried = (window as { queryLocalFonts?: unknown }).queryLocalFonts as ReturnType<
        typeof vi.fn
      >;
      const callsAfterMount = queried.mock.calls.length;

      fireEvent.click(screen.getByRole('button', { name: /Inter/ }));
      await fontsLoaded();

      expect(queried.mock.calls.length).toBe(callsAfterMount);
    });

    it('picks up a font installed since, once the TTL has passed', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      withQueryLocalFonts(['Inter', 'Arial']);
      const FontPicker = await loadPicker();
      render(<FontPicker label="UI Font" value="Inter" onChange={vi.fn()} />);
      await fontsLoaded();

      // The user installs a font, then opens the picker more than a minute later.
      withQueryLocalFonts(['Inter', 'Arial', 'Brand Sans']);
      await vi.advanceTimersByTimeAsync(61_000);
      fireEvent.click(screen.getByRole('button', { name: /Inter/ }));
      await fontsLoaded();

      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Brand Sans' })).toBeInTheDocument()
      );
      vi.useRealTimers();
    });
  });
});
