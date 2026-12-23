import { exportMapImageModalController } from '@renderer/features/modals/database/exportMapImageModal/exportMapImageModal.controller';
import type { DatabaseMap, DatabaseMapRelationship } from '@shared/databaseMap/databaseMap';
import { getBuiltInThemes } from '@shared/theme/defaults';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderAttachedModal } from '@tests/helpers/client/attachedModal';
import { createFakeTrpc } from '@tests/helpers/client/fakeTrpc';
import React from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// The modal frame needs the modal stack; the dialog's content is the subject.
vi.mock('@renderer/workspace/modals/modalSystem', async (original) => ({
  ...(await original<object>()),
  Modal: ({ title, children }: { title: string; children: React.ReactNode }) =>
    React.createElement('section', { 'data-title': title }, children)
}));

import { ExportMapImageModal } from '@renderer/features/modals/database/exportMapImageModal';

/**
 * Database Map's Export image, as the tab opens it: the Collections choice and its words, the
 * Fields choice that the current view fixes, the preview that is the file, PNG's scale, the
 * choices that change the image, and Save of an SVG. The PNG's canvas step needs a real canvas.
 */

const field = (path: string) => ({ path, depth: 0, type: 'ObjectId', optional: false });
const REL: DatabaseMapRelationship = {
  id: 'r1',
  source: { collection: 'orders', path: 'customerId' },
  target: { collection: 'customers', path: '_id' },
  tier: 'likely',
  score: 70,
  evidence: null,
  verdict: null,
  origin: 'scan',
  updatedAt: 'x'
};
const MAP: DatabaseMap = {
  connectionId: 'c',
  dbName: 'shop',
  collections: [
    {
      name: 'orders',
      kind: 'collection',
      status: 'done',
      fields: ['_id', 'customerId', ...Array.from({ length: 10 }, (_, i) => `f${i}`)].map(field)
    },
    { name: 'customers', kind: 'collection', status: 'done', fields: [field('_id')] }
  ],
  relationships: [REL],
  findings: [],
  scan: null
};

// The layout is a chunk the dialog loads with `import()`: loaded here, each test draws at once.
beforeAll(async () => {
  await import('@renderer/features/databaseMap/canvas/mapLayout');
});

async function open(screenState: { selectedCollection?: string } = {}) {
  const trpc = createFakeTrpc();
  trpc.answers.set('themes.getAll', []);
  trpc.answers.set('system.writeFile', {});
  const deps = {
    trpc: trpc.client,
    dialog: { saveFileGrant: vi.fn(async () => ({ path: 'C:/out/map.svg', grant: 'g-write' })) },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    theme: { current: () => getBuiltInThemes()[0] },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => Date.parse('2026-09-29T10:00:00Z')
  };
  const { api } = renderAttachedModal(
    exportMapImageModalController,
    {
      connectionName: 'prod',
      dbName: 'shop',
      map: MAP,
      shown: [REL],
      screen: { fieldsMode: 'keys', expanded: [], ...screenState },
      modalId: 'export-map-image'
    },
    deps as never,
    <ExportMapImageModal
      connectionName="prod"
      dbName="shop"
      map={MAP}
      shown={[REL]}
      screen={{ fieldsMode: 'keys', expanded: [] }}
    />
  );
  // The preview is decorative (`alt=""`), so it has no role to find it by.
  await waitFor(() => expect(previewImage()).not.toBeNull(), { timeout: 10_000 });
  return { api, deps, trpc };
}

/** The preview image, or null while there is none. */
const previewImage = () =>
  document.querySelector<HTMLImageElement>('img[src^="data:image/svg+xml"]');
/** The SVG the preview draws, which is the file. */
const previewSvg = () =>
  decodeURIComponent(
    (previewImage() as HTMLImageElement).src.replace('data:image/svg+xml;charset=utf-8,', '')
  );
/** A choice of a segmented control, by the control's name and its own. */
const radio = (group: string, name: string) =>
  within(screen.getByRole('radiogroup', { name: group })).getByRole('radio', { name });

describe('Export image of the map', () => {
  it('offers the whole map and the current view, and the neighbours of a selected collection', async () => {
    await open();
    expect(screen.queryByRole('radio', { name: 'Neighbours' })).toBeNull();
    expect(screen.getByTestId('export-map-image-scope-hint')).toHaveTextContent(
      'Every collection with a reference'
    );
    await act(async () => {
      fireEvent.click(radio('Collections', 'Current view'));
    });
    expect(screen.getByTestId('export-map-image-scope-hint')).toHaveTextContent(
      'What the tab draws now'
    );
    // The current view keeps the tab's fields, so the choice is off and shows the tab's.
    expect(radio('Fields', 'Keys')).toBeChecked();
    expect(radio('Fields', 'All fields')).toBeDisabled();
  });

  it('names the selected collection in the neighbours words', async () => {
    await open({ selectedCollection: 'orders' });
    await act(async () => {
      fireEvent.click(radio('Collections', 'Neighbours'));
    });
    expect(screen.getByTestId('export-map-image-scope-hint')).toHaveTextContent(
      'orders and the collections it references or is referenced by.'
    );
  });

  it('the preview is the file: the title and the likely line go when their boxes are cleared', async () => {
    await open();
    expect(previewSvg()).toContain('shop on prod · 29 Sep 2026');
    await act(async () => {
      fireEvent.click(screen.getByRole('checkbox', { name: /^Title/ }));
    });
    expect(previewSvg()).not.toContain('shop on prod');
    // The one line is Likely: without it, nothing is left to draw.
    await act(async () => {
      fireEvent.click(screen.getByRole('checkbox', { name: 'Likely relationships' }));
    });
    expect(previewImage()).toBeNull();
    expect(screen.getByText('Nothing to draw with these choices.')).toBeInTheDocument();
    expect(screen.getByTestId('export-map-image-save')).toBeDisabled();
  });

  it('every field warns how tall the tallest box grows', async () => {
    await open();
    expect(screen.getByText(/The tallest has 12 fields\./)).toBeInTheDocument();
  });

  it('a PNG has a scale, which sets its size; an SVG has none', async () => {
    const { api } = await open();
    expect(screen.getByText(/px at 2×$/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(radio('Format', 'SVG'));
    });
    expect(api.format.peek()).toBe('svg');
    expect(screen.queryByText('Scale')).toBeNull();
    expect(screen.getByText(/ KB$/)).toBeInTheDocument();
  });

  it('Save writes the SVG the preview shows through the save dialog', async () => {
    const { deps, trpc } = await open();
    await act(async () => {
      fireEvent.click(radio('Format', 'SVG'));
    });
    const shown = previewSvg();
    await act(async () => {
      fireEvent.click(screen.getByTestId('export-map-image-save'));
    });
    expect(deps.dialog.saveFileGrant).toHaveBeenCalledWith('svg', 'shop-map-2026-09-29');
    const written = trpc.calls.filter((call) => call.path === 'system.writeFile');
    expect(written.at(-1)?.input).toMatchObject({ grant: 'g-write', content: shown });
  });
});
