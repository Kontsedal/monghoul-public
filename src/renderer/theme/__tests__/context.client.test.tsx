/**
 * `ThemeProvider`'s resolution chain (`theme/context.tsx:58-129`) — which theme the app boots
 * with, and 68% covered before this file with the whole database branch and every fallback
 * unreached.
 *
 * This is a **boot path**, which is what makes it worth the mocks below: it runs before the user
 * can do anything, it has four ordered candidates, and a wrong answer is not an error — it is the
 * app opening in the wrong colours, or in a theme the user replaced weeks ago. The order is:
 *
 * 1. the persisted theme's own config from the database, but only if its `id` matches the
 *    persisted *active id* — the two are separate reads, so they can disagree while a switch is
 *    in flight, and applying a stale config would flash the previous theme;
 * 2. a built-in with that id, which is how the shipped themes resolve without a config row;
 * 3. the **system** default (`prefers-color-scheme`), plus a one-shot `setActive` write so the
 *    next boot has something persisted;
 * 4. `monghoul-dark` from the catch arm, if resolving threw at all.
 *
 * Two guards sit across it. `previewActiveRef` makes the theme editor's live preview immune to a
 * database refetch landing mid-edit — without it, typing a colour and having any theme query
 * settle would snap the panel back. And `currentThemeJSONRef` compares by VALUE, so a refetch
 * that returns an identical theme does not re-apply ~90 CSS variables to `document`.
 *
 * **What is faked and why it has to be.** The three reads are olas subscriptions off the root, so
 * `useQuery` and `useThemeReads` are mocked to hand back `{data, isLoading, refetch}` directly —
 * that is the seam the provider actually consumes, and driving it is the only way to express
 * "the id resolved but its config has not yet" or "the query threw". `trpcClient` is mocked
 * because the one-shot branch WRITES, and `applyThemeToDocument` is spied on rather than stubbed
 * so the "did it re-apply?" cases can count calls against the real implementation's effects.
 */
import type { ThemeConfig } from '@renderer/theme/types';
import { act, render, renderHook, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The three query results the provider reads, swappable per case. */
const queries = {
  all: { data: undefined as unknown, isLoading: false, refetch: vi.fn(async () => {}) },
  activeId: { data: undefined as unknown, isLoading: false, refetch: vi.fn(async () => {}) },
  active: { data: undefined as unknown, isLoading: false, refetch: vi.fn(async () => {}) }
};

vi.mock('@renderer/theme/useThemeReads', () => ({
  useThemeReads: () => ({ all: 'all', activeId: 'activeId', active: 'active' })
}));

vi.mock('@kontsedal/olas-react', () => ({
  useQuery: (key: 'all' | 'activeId' | 'active') => queries[key]
}));

const setActive = vi.fn(async (_themeId: string) => {});
vi.mock('@renderer/platform/client', () => ({
  trpcClient: { themes: { setActive: { mutate: (id: string) => setActive(id) } } }
}));

const loggedErrors: string[] = [];
vi.mock('@renderer/utils/logger', () => ({
  logger: {
    error: (message: string) => {
      loggedErrors.push(message);
    }
  }
}));

const applySpy = vi.fn();
vi.mock('@renderer/theme/resolver', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    applyThemeToDocument: (theme: ThemeConfig) => {
      applySpy(theme.id);
      (actual['applyThemeToDocument'] as (t: ThemeConfig) => void)(theme);
    }
  };
});

import { ThemeProvider, useTheme } from '@renderer/theme/context';
import { getDefaultTheme } from '@renderer/theme/defaults';

/** What `prefers-color-scheme: dark` answers. `undefined` removes matchMedia entirely. */
function setSystemDark(dark: boolean | undefined) {
  if (dark === undefined) {
    Object.defineProperty(window, 'matchMedia', { value: undefined, configurable: true });
    return;
  }
  Object.defineProperty(window, 'matchMedia', {
    value: (query: string) => ({ matches: query.includes('dark') ? dark : !dark }),
    configurable: true
  });
}

beforeEach(() => {
  queries.all = { data: undefined, isLoading: false, refetch: vi.fn(async () => {}) };
  queries.activeId = { data: undefined, isLoading: false, refetch: vi.fn(async () => {}) };
  queries.active = { data: undefined, isLoading: false, refetch: vi.fn(async () => {}) };
  setActive.mockClear();
  applySpy.mockClear();
  loggedErrors.length = 0;
  setSystemDark(true);
});

/** Renders the provider and returns the context value, kept up to date across re-renders. */
function setup() {
  let value: ReturnType<typeof useTheme> | null = null;
  const Probe = () => {
    value = useTheme();
    return <span data-testid="theme-id">{value.currentTheme.id}</span>;
  };
  const view = render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>
  );
  const tree = (
    <ThemeProvider>
      <Probe />
    </ThemeProvider>
  );
  return {
    ...view,
    get value() {
      return value!;
    },
    /** Re-renders the SAME tree — dropping the probe would take the assertion target with it. */
    rerenderWithProbe: () => {
      view.rerender(tree);
    },
    themeId: () => screen.getByTestId('theme-id').textContent
  };
}

const CUSTOM: Partial<ThemeConfig> = {
  ...getDefaultTheme('monghoul-dark'),
  id: 'my-custom',
  name: 'My Custom'
};

describe('ThemeProvider — resolving the theme to boot with', () => {
  it('applies the persisted theme’s own config from the database', () => {
    // The first and preferred candidate — the only one that can carry a theme the user built.
    queries.activeId.data = 'my-custom';
    queries.active.data = { config: CUSTOM };

    const s = setup();

    expect(s.themeId()).toBe('my-custom');
    expect(applySpy).toHaveBeenCalledWith('my-custom');
  });

  it('ignores a database config whose id does not match the active id', () => {
    // The two reads are separate subscriptions and can disagree while a switch is in flight.
    // Applying the stale config would flash the previous theme before the right one lands.
    queries.activeId.data = 'monghoul-light';
    queries.active.data = { config: CUSTOM };

    const s = setup();

    expect(s.themeId()).toBe('monghoul-light');
  });

  it('ignores a database config with no id or name', () => {
    // `dbTheme.id && dbTheme.name` — a half-written row falls through to the built-in rather
    // than being validated into a theme with undefined fields.
    queries.activeId.data = 'monghoul-dark';
    queries.active.data = { config: { colors: {} } };

    const s = setup();

    expect(s.themeId()).toBe('monghoul-dark');
  });

  it('ignores an empty config object', () => {
    // `Object.keys(...).length > 0`. An empty `{}` is what a themes row with no config looks
    // like, and it is truthy.
    queries.activeId.data = 'monghoul-dark';
    queries.active.data = { config: {} };

    const s = setup();

    expect(s.themeId()).toBe('monghoul-dark');
  });

  it('waits rather than resolving from a config query still in flight', () => {
    // `!activeThemeQuery.isLoading`. Reading `data` mid-fetch is how the built-in gets applied
    // first and the custom theme a moment later — a visible flash on every cold start.
    queries.activeId.data = 'my-custom';
    queries.active = { data: { config: CUSTOM }, isLoading: true, refetch: vi.fn(async () => {}) };

    const s = setup();

    expect(s.themeId()).not.toBe('my-custom');
  });

  it('falls back to a built-in theme with the persisted id', () => {
    // How the shipped themes resolve: they have an active id but no config row of their own.
    queries.activeId.data = 'monghoul-light';

    const s = setup();

    expect(s.themeId()).toBe('monghoul-light');
  });

  it('falls back to the system default when nothing is persisted', () => {
    setSystemDark(false);

    const s = setup();

    expect(s.themeId()).toBe('monghoul-light');
  });

  it('prefers dark when the system says dark', () => {
    setSystemDark(true);

    const s = setup();

    expect(s.themeId()).toBe('monghoul-dark');
  });

  it('prefers dark when the platform cannot be asked at all', () => {
    // `window.matchMedia?.(...)?.matches ?? true`. This is a desktop app whose own chrome is
    // dark, so a light default on a platform with no preference API would look broken rather
    // than neutral.
    setSystemDark(undefined);

    const s = setup();

    expect(s.themeId()).toBe('monghoul-dark');
  });
});

describe('ThemeProvider — the first boot with nothing persisted', () => {
  it('persists the system-derived default so it stops being re-derived', () => {
    // **The default theme is written on the first launch.** The derived `defaultThemeId` is itself
    // a built-in, so with no persisted id it resolves before the "last resort" arm, and the write
    // must happen there. Without it the theme would be re-derived from `prefers-color-scheme` at
    // every launch: a user who never picked a theme would see the app change colour when their OS
    // appearance changed, with no "System" entry in the picker for that to be the meaning of.
    setSystemDark(false);

    const s = setup();

    expect(setActive).toHaveBeenCalledWith('monghoul-light');
    expect(s.themeId()).toBe('monghoul-light');
  });

  it('applies the derived theme immediately rather than waiting for the write', () => {
    // The theme is applied in the same pass as the write, so the first painted frame is the real
    // theme and not the neutral initial values a refetch round trip later.
    setSystemDark(true);

    setup();

    expect(applySpy).toHaveBeenCalledWith('monghoul-dark');
  });

  it('refetches both reads so the persisted id becomes the resolved one', async () => {
    setup();

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(queries.activeId.refetch).toHaveBeenCalled();
    expect(queries.active.refetch).toHaveBeenCalled();
  });

  it('writes once, however many times the effect re-runs', async () => {
    // The one-shot latch. `activeThemeIdQuery.data` stays empty until the refetch lands, and the
    // effect re-runs whenever the other query settles — without the ref that is a second write
    // (and a third) for the same first boot.
    const s = setup();

    s.rerenderWithProbe();
    await act(async () => {
      queries.active = { data: undefined, isLoading: false, refetch: vi.fn(async () => {}) };
    });
    s.rerenderWithProbe();

    expect(setActive).toHaveBeenCalledTimes(1);
  });

  it('lets a later pass retry after a failed write', async () => {
    // The latch is released in the `catch`: a write that failed because the sidecar was not up
    // yet must not leave the choice unrecorded for the rest of the session.
    setActive.mockRejectedValueOnce(new Error('sidecar not ready'));
    const s = setup();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(loggedErrors).toContain('Failed to set default theme');

    // A dep has to actually change for the effect to run again — re-rendering the same tree
    // with the same query data is a no-op, which is the whole reason the latch is safe.
    queries.active = { data: { config: {} }, isLoading: false, refetch: vi.fn(async () => {}) };
    s.rerenderWithProbe();

    expect(setActive).toHaveBeenCalledTimes(2);
  });

  it('resolves nothing at all while either query is still loading', () => {
    // The guard at `:59`, which is what keeps the boot from painting a theme twice: resolving
    // against a half-loaded pair would apply a built-in first and the real theme a frame later,
    // which is a visible flash on every cold start. The provider stays on its neutral initial
    // values instead.
    queries.activeId = { data: 'monghoul-light', isLoading: true, refetch: vi.fn(async () => {}) };

    const s = setup();

    expect(applySpy).not.toHaveBeenCalled();
    expect(s.themeId()).toBe('default');
  });

  it('waits on the theme LIST too, not only on the active reads', () => {
    // `themesQuery.isLoading` is in the same guard even though the list feeds only the selector.
    // It is the read that tells the provider the themes table has been seeded at all.
    queries.all = { data: undefined, isLoading: true, refetch: vi.fn(async () => {}) };
    queries.activeId.data = 'monghoul-light';

    const s = setup();

    expect(s.themeId()).toBe('default');
  });

  it('does not write again once an id is persisted', () => {
    queries.activeId.data = 'monghoul-dark';

    setup();

    expect(setActive).not.toHaveBeenCalled();
  });

  it('does not write while the id read is still in flight', () => {
    // The effect's own top guard. Writing before the read has settled would persist a default
    // over a theme the user does have, which is the one outcome worse than not persisting.
    queries.activeId = { data: undefined, isLoading: true, refetch: vi.fn(async () => {}) };

    setup();

    expect(setActive).not.toHaveBeenCalled();
  });
});

describe('ThemeProvider — not re-applying what is already applied', () => {
  it('applies once for a repeated resolution of the same theme', () => {
    // `currentThemeJSONRef` compares by value, so a refetch returning an identical theme does
    // not rewrite ~90 CSS custom properties on `document`.
    queries.activeId.data = 'monghoul-dark';
    const s = setup();
    expect(applySpy).toHaveBeenCalledTimes(1);

    s.rerenderWithProbe();

    expect(applySpy).toHaveBeenCalledTimes(1);
  });

  it('reports the loading flag as settled once a theme is resolved', () => {
    queries.activeId.data = 'monghoul-dark';

    const s = setup();

    expect(s.value.isLoading).toBe(false);
  });
});

describe('ThemeProvider — when resolving throws', () => {
  it('falls back to monghoul-dark and logs, rather than leaving the app unstyled', () => {
    // The catch arm. Anything in the try can throw — a malformed stored config reaching
    // `validateTheme`, or the platform query itself, as here. What must not happen is the
    // provider giving up: `currentTheme` would stay on its neutral initial values, which is a
    // window with none of the app's colours applied.
    Object.defineProperty(window, 'matchMedia', {
      value: () => {
        throw new Error('no such API');
      },
      configurable: true
    });

    const s = setup();

    expect(s.themeId()).toBe('monghoul-dark');
    expect(loggedErrors).toContain('Failed to load theme');
  });

  it('reports itself settled even after failing', () => {
    // `finally { setIsLoading(false) }`. A provider stuck on `isLoading` would leave every
    // consumer showing a spinner forever over a window that is otherwise usable.
    Object.defineProperty(window, 'matchMedia', {
      value: () => {
        throw new Error('no such API');
      },
      configurable: true
    });

    const s = setup();

    expect(s.value.isLoading).toBe(false);
  });

  it('does not re-apply the fallback it is already on', () => {
    // `fallbackTheme.id !== currentTheme.id` — with the theme already dark, a second failing
    // pass must not rewrite every CSS variable again.
    queries.activeId.data = 'monghoul-dark';
    const s = setup();
    expect(applySpy).toHaveBeenCalledTimes(1);

    Object.defineProperty(window, 'matchMedia', {
      value: () => {
        throw new Error('no such API');
      },
      configurable: true
    });
    queries.activeId = { data: 'monghoul-dark', isLoading: false, refetch: vi.fn(async () => {}) };
    s.rerenderWithProbe();

    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(s.themeId()).toBe('monghoul-dark');
  });
});

describe('ThemeProvider — the preview escape hatch', () => {
  it('applies a previewed theme without touching the database', () => {
    queries.activeId.data = 'monghoul-dark';
    const s = setup();
    const preview = { ...getDefaultTheme('monghoul-light'), id: 'preview-1' } as ThemeConfig;

    act(() => {
      s.value.previewTheme(preview);
    });

    expect(s.themeId()).toBe('preview-1');
    expect(setActive).not.toHaveBeenCalled();
  });

  it('holds the preview against a query that settles mid-edit', () => {
    // The whole point of `previewActiveRef`. Without it, any theme query resolving while the
    // editor panel is open snaps the live preview back to the persisted theme — which is every
    // keystroke that triggers a refetch.
    queries.activeId.data = 'monghoul-dark';
    const s = setup();
    act(() => {
      s.value.previewTheme({
        ...getDefaultTheme('monghoul-light'),
        id: 'preview-1'
      } as ThemeConfig);
    });

    queries.activeId = { data: 'monghoul-light', isLoading: false, refetch: vi.fn(async () => {}) };
    s.rerenderWithProbe();

    expect(s.themeId()).toBe('preview-1');
  });

  it('resumes database-driven themes when the preview ends', () => {
    // A query that settles AFTER the preview ended is applied normally again — the flag is
    // down, so this is the ordinary resolution path. What ending the preview does on its own is
    // the case below.
    queries.activeId.data = 'monghoul-dark';
    const s = setup();
    act(() => {
      s.value.previewTheme({
        ...getDefaultTheme('monghoul-light'),
        id: 'preview-1'
      } as ThemeConfig);
    });

    act(() => {
      s.value.previewTheme(null);
    });
    queries.activeId = { data: 'monghoul-light', isLoading: false, refetch: vi.fn(async () => {}) };
    s.rerenderWithProbe();

    expect(s.themeId()).toBe('monghoul-light');
  });

  it('restores the resolved theme the moment the preview ends, with no refetch to prompt it', () => {
    /**
     * The footer's theme label is `currentTheme.name` (`themeSelector.controller.ts`), and it
     * kept reading "My Theme" after the user renamed a generated theme and saved it.
     *
     * The shape: the theme editor renames through its own `themeName` signal and previews the
     * UNRENAMED config, so once Save has written the row, the database carries the new name and
     * the preview object still carries the old one. `setActiveTheme`'s refetches land while the
     * preview is still active and this provider skips them by design, so by the time the flag
     * comes down there is no pending change left to re-resolve on — the label corrected itself
     * on the next unrelated refetch, which is what made it look intermittent.
     *
     * So: nothing is changed on `queries` here and nothing re-renders the tree from outside.
     * Ending the preview has to be the thing that restores the name.
     */
    queries.activeId.data = 'my-custom';
    queries.active.data = { config: { ...CUSTOM, name: 'Sunset' } };
    const s = setup();
    expect(s.value.currentTheme.name).toBe('Sunset');

    act(() => {
      s.value.previewTheme({ ...CUSTOM, name: 'My Theme' } as ThemeConfig);
    });
    expect(s.value.currentTheme.name).toBe('My Theme');

    act(() => {
      s.value.previewTheme(null);
    });

    expect(s.value.currentTheme.name).toBe('Sunset');
    expect(s.themeId()).toBe('my-custom');
  });

  it('re-applies to the document when the preview ends on the theme it started from', () => {
    // The value dedupe (`currentThemeJSONRef`) holds what was last APPLIED, and a preview never
    // updates it. Backing out of a preview therefore lands on a theme the ref already names, so
    // without clearing it the resolve is skipped and `currentTheme` stays on the draft.
    queries.activeId.data = 'my-custom';
    queries.active.data = { config: { ...CUSTOM, name: 'Sunset' } };
    const s = setup();

    act(() => {
      s.value.previewTheme({ ...CUSTOM, name: 'Draft' } as ThemeConfig);
    });
    applySpy.mockClear();

    act(() => {
      s.value.previewTheme(null);
    });

    expect(applySpy).toHaveBeenCalledWith('my-custom');
    expect(s.value.currentTheme.name).toBe('Sunset');
  });
});

describe('ThemeProvider — switching and refreshing', () => {
  it('persists the switch, then refetches both reads the theme resolves from', async () => {
    // Both, not just the id: the config is a separate subscription, and refetching only the id
    // would resolve the new id against the OLD config and be rejected by the id check.
    queries.activeId.data = 'monghoul-dark';
    const s = setup();

    await act(async () => {
      await s.value.setActiveTheme('monghoul-light');
    });

    expect(setActive).toHaveBeenCalledWith('monghoul-light');
    expect(queries.activeId.refetch).toHaveBeenCalled();
    expect(queries.active.refetch).toHaveBeenCalled();
  });

  it('rethrows a failed switch after logging it', async () => {
    // The caller is a UI control that has to be able to show the failure; swallowing it here
    // would leave the selector showing a theme that was never saved.
    queries.activeId.data = 'monghoul-dark';
    setActive.mockRejectedValueOnce(new Error('db is gone'));
    const s = setup();

    let caught: unknown;
    await act(async () => {
      await s.value.setActiveTheme('monghoul-light').catch((error: unknown) => {
        caught = error;
      });
    });

    expect((caught as Error).message).toBe('db is gone');
    expect(loggedErrors).toContain('Failed to set active theme');
  });

  it('refreshes all three reads together', async () => {
    queries.activeId.data = 'monghoul-dark';
    const s = setup();

    await act(async () => {
      await s.value.refreshThemes();
    });

    expect(queries.all.refetch).toHaveBeenCalled();
    expect(queries.active.refetch).toHaveBeenCalled();
    expect(queries.activeId.refetch).toHaveBeenCalled();
  });
});

describe('ThemeProvider — the theme list', () => {
  it('is empty until the list query resolves', () => {
    const s = setup();

    expect(s.value.themes).toEqual([]);
  });

  it('normalises isBuiltIn to a boolean', () => {
    // The server sends it as a SQLite integer, and the selector branches on it — `1` and `0`
    // would both be truthy as `!!undefined` is not, so the coercion is what makes the flag mean
    // anything downstream.
    queries.activeId.data = 'monghoul-dark';
    queries.all.data = [
      { id: 'monghoul-dark', name: 'Dark', isBuiltIn: 1 },
      { id: 'mine', name: 'Mine', isBuiltIn: 0 }
    ];

    const s = setup();

    expect(s.value.themes).toEqual([
      { id: 'monghoul-dark', name: 'Dark', isBuiltIn: true },
      { id: 'mine', name: 'Mine', isBuiltIn: false }
    ]);
  });
});

describe('useTheme', () => {
  it('refuses to be used outside a provider', () => {
    expect(() => renderHook(() => useTheme())).toThrow(
      'useTheme must be used within a ThemeProvider'
    );
  });
});
