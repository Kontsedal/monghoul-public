/**
 * The two checkbox rows in the export options wrap rather than overflow.
 *
 * At a 280px window each row is two checkboxes that do not fit side by side, and `flex gap-4` with
 * no wrap runs the second one 6px past the section's edge. happy-dom computes no layout, so this
 * pins the classes that prevent it: the row wraps, and it keeps a gap between lines once it does.
 */
import { MongoDBExportOptions } from '@renderer/features/modals/dataTransfer/components/mongodbExportOptions';
import { fireEvent, render, screen } from '@testing-library/react';
import type React from 'react';
import { describe, expect, it, vi } from 'vitest';

const common = {
  limit: '',
  onLimitChange: vi.fn(),
  filter: '',
  onFilterChange: vi.fn(),
  compress: false,
  onCompressChange: vi.fn()
};

type Props = React.ComponentProps<typeof MongoDBExportOptions>;

const json: Props = {
  ...common,
  format: 'json',
  json: {
    ejsonMode: 'relaxed',
    onEjsonModeChange: vi.fn(),
    jsonFormat: 'array',
    onJSONFormatChange: vi.fn(),
    prettyPrint: true,
    onPrettyPrintChange: vi.fn()
  }
};

const csv: Props = {
  ...common,
  format: 'csv',
  csv: {
    delimiter: ',',
    onDelimiterChange: vi.fn(),
    flattenArrays: false,
    onFlattenArraysChange: vi.fn(),
    bom: true,
    onBomChange: vi.fn(),
    escapeFormulas: false,
    onEscapeFormulasChange: vi.fn()
  }
};

/** The row holding both checkboxes: the nearest box around the first that also holds the second. */
function rowOf(first: string, second: string): HTMLElement {
  let row = screen.getByText(first).parentElement;
  while (row && !row.textContent?.includes(second)) row = row.parentElement;
  if (!row) throw new Error(`no row holds both ${first} and ${second}`);
  return row;
}

describe('MongoDBExportOptions', () => {
  it.each([
    ['JSON', json, 'Pretty Print (Indented)'],
    ['CSV', csv, 'Expand Arrays by Index']
  ])('lets the %s checkbox row wrap at a narrow width', (_name, props, first) => {
    render(<MongoDBExportOptions {...props} />);

    const row = rowOf(first, 'Compress (.gz)');
    expect(row).toHaveClass('flex', 'flex-wrap', 'gap-x-4', 'gap-y-2');
  });

  it('offers to escape formulas in a CSV, off until asked for', () => {
    render(<MongoDBExportOptions {...csv} />);
    const box = screen.getByRole('checkbox', { name: /Escape Formulas/ });
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    expect(csv.format === 'csv' && csv.csv.onEscapeFormulasChange).toHaveBeenCalledWith(true);
  });
});
