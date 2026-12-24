/**
 * The Visual view: the result panel's summary rendering for write results, counts and bare
 * primitives. It is a pure presentational switch (no controller, no bridge, no olas), so the tests
 * render it directly and assert on what the user reads off the panel: the operation title, the
 * success/failure subtitle, and the counts.
 *
 * `PrimitiveResultView` takes a `SerializedMongoValue` (`{ __type: 'objectId', value: … }`, see
 * `src/shared/types.ts`), unwraps it to `rawData`, and records `valueType = mongoValue.__type`.
 * The `if/else` chain underneath must not reassign `valueType`, or an ObjectId result is labelled
 * `String` and painted with the string colour. See "the MongoDB type label" below.
 */

import { ResultType } from '@renderer/results/values/resultTypes';
import { VisualView } from '@renderer/results/views/visualView';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

/**
 * Counts go through `toLocaleString()` with no explicit locale, so the grouping separator
 * follows the host locale — the runner here produces a narrow no-break space (U+202F), not a
 * comma. Expectations call `toLocaleString()` too rather than hardcoding a separator, and read
 * `textContent` directly: `getByText` normalises whitespace in the *element* but not in the
 * string it is matched against, so U+202F never compares equal through that path.
 */

/** The single big number the count view renders. */
const countText = (c: HTMLElement): string => c.querySelector('.text-6xl')?.textContent ?? '';

/** The label/value rows are `<div>`s, so read the value off the row containing the label. */
const rowValue = (label: string): string => {
  const labelEl = screen.getByText(label);
  const row = labelEl.closest('div.flex.justify-between');
  if (!row) throw new Error(`no metric row for "${label}"`);
  const value = row.querySelector('.font-mono');
  return value?.textContent ?? '';
};

describe('VisualView — delete results', () => {
  it('reports the deleted count and a successful acknowledgement', () => {
    render(
      <VisualView
        resultType={ResultType.DELETE_RESULT}
        data={{ acknowledged: true, deletedCount: 1234 }}
      />
    );

    expect(screen.getByText('Delete Result')).toBeTruthy();
    expect(screen.getByText('Operation Successful')).toBeTruthy();
    expect(rowValue('Deleted Documents')).toBe((1234).toLocaleString());
    expect(rowValue('Acknowledged')).toBe('Yes');
  });

  it('reports an unacknowledged delete as a failure', () => {
    render(
      <VisualView
        resultType={ResultType.DELETE_RESULT}
        data={{ acknowledged: false, deletedCount: 0 }}
      />
    );

    expect(screen.getByText('Operation Failed')).toBeTruthy();
    expect(rowValue('Acknowledged')).toBe('No');
    expect(rowValue('Deleted Documents')).toBe('0');
  });

  it('defaults a missing count to zero rather than rendering undefined', () => {
    render(<VisualView resultType={ResultType.DELETE_RESULT} data={{ acknowledged: true }} />);

    expect(rowValue('Deleted Documents')).toBe('0');
  });

  it('unwraps an extended-JSON count', () => {
    render(
      <VisualView
        resultType={ResultType.DELETE_RESULT}
        data={{ acknowledged: true, deletedCount: { $numberLong: '5000' } }}
      />
    );

    expect(rowValue('Deleted Documents')).toBe((5000).toLocaleString());
  });
});

describe('VisualView — update results', () => {
  it('reports matched and modified counts', () => {
    render(
      <VisualView
        resultType={ResultType.UPDATE_RESULT}
        data={{ acknowledged: true, matchedCount: 10, modifiedCount: 7, upsertedCount: 0 }}
      />
    );

    expect(screen.getByText('Update Result')).toBeTruthy();
    expect(rowValue('Matched Documents')).toBe('10');
    expect(rowValue('Modified Documents')).toBe('7');
  });

  it('hides the upserted row when nothing was upserted', () => {
    render(
      <VisualView
        resultType={ResultType.UPDATE_RESULT}
        data={{ acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0 }}
      />
    );

    expect(screen.queryByText('Upserted Documents')).toBeNull();
  });

  it('shows the upserted row once something was upserted', () => {
    render(
      <VisualView
        resultType={ResultType.UPDATE_RESULT}
        data={{ acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 3 }}
      />
    );

    expect(rowValue('Upserted Documents')).toBe('3');
  });
});

describe('VisualView — insert results', () => {
  it('shows a plain inserted id', () => {
    render(
      <VisualView
        resultType={ResultType.INSERT_ONE_RESULT}
        data={{ acknowledged: true, insertedId: '507f1f77bcf86cd799439011' }}
      />
    );

    expect(screen.getByText('Insert One')).toBeTruthy();
    expect(rowValue('Inserted ID')).toBe('507f1f77bcf86cd799439011');
  });

  it('unwraps an extended-JSON $oid rather than printing [object Object]', () => {
    render(
      <VisualView
        resultType={ResultType.INSERT_ONE_RESULT}
        data={{ acknowledged: true, insertedId: { $oid: '507f1f77bcf86cd799439011' } }}
      />
    );

    expect(rowValue('Inserted ID')).toBe('507f1f77bcf86cd799439011');
  });

  it('reports the inserted count for insertMany', () => {
    render(
      <VisualView
        resultType={ResultType.INSERT_MANY_RESULT}
        data={{ acknowledged: true, insertedCount: 42 }}
      />
    );

    expect(screen.getByText('Insert Many')).toBeTruthy();
    expect(rowValue('Inserted Documents')).toBe('42');
  });
});

describe('VisualView — count results', () => {
  it('renders a bare number', () => {
    const { container } = render(<VisualView resultType={ResultType.COUNT_RESULT} data={128000} />);

    expect(countText(container)).toBe((128000).toLocaleString());
  });

  it('renders zero rather than falling through to the primitive view', () => {
    const { container } = render(<VisualView resultType={ResultType.COUNT_RESULT} data={0} />);

    expect(countText(container)).toBe('0');
  });

  it('unwraps an extended-JSON count', () => {
    const { container } = render(
      <VisualView resultType={ResultType.COUNT_RESULT} data={{ $numberLong: '900' }} />
    );

    expect(countText(container)).toBe('900');
  });

  it('falls back to the primitive view for a count that is not a number at all', () => {
    render(<VisualView resultType={ResultType.COUNT_RESULT} data="not a count" />);

    expect(screen.getByText('String')).toBeTruthy();
    expect(screen.getByText('not a count')).toBeTruthy();
  });
});

describe('VisualView — primitives', () => {
  it.each([
    ['a string', 'hello', 'String', 'hello'],
    ['a number', 42, 'Number', '42'],
    ['a boolean', true, 'Boolean', 'true'],
    ['null', null, 'Null', 'null']
  ])('labels and renders %s', (_name, data, type, shown) => {
    render(<VisualView resultType={ResultType.PRIMITIVE} data={data} />);

    expect(screen.getByText(type)).toBeTruthy();
    expect(screen.getByText(shown)).toBeTruthy();
  });

  it('groups a large number with separators', () => {
    const { container } = render(<VisualView resultType={ResultType.PRIMITIVE} data={1234567} />);

    expect(container.querySelector('pre')?.textContent).toBe((1234567).toLocaleString());
  });

  it('truncates a very long string', () => {
    render(<VisualView resultType={ResultType.PRIMITIVE} data={'x'.repeat(250)} />);

    const shown = screen.getByText(/^x+…$/);
    expect(shown.textContent).toHaveLength(101);
  });

  it('pretty-prints an object', () => {
    render(<VisualView resultType={ResultType.PRIMITIVE} data={{ a: 1 }} />);

    expect(screen.getByText('Object')).toBeTruthy();
    expect(screen.getByText(/"a": 1/)).toBeTruthy();
  });

  it('truncates a very large object', () => {
    const big = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`key${i}`, i]));
    render(<VisualView resultType={ResultType.PRIMITIVE} data={big} />);

    expect(screen.getByText(/…$/).textContent).toHaveLength(201);
  });

  it('falls back to the primitive view for an unknown result type', () => {
    render(<VisualView resultType={'something_else' as never} data="fallback" />);

    expect(screen.getByText('fallback')).toBeTruthy();
  });
});

/**
 * `PrimitiveResultView` unwraps a `SerializedMongoValue` and reads its `__type`. Every branch of
 * the type chain below must keep it, so the Mongo type name labels the value rather than its
 * JavaScript type.
 */
describe('VisualView — the MongoDB type label on a serialized value', () => {
  it('labels an ObjectId as objectId, not String', () => {
    render(
      <VisualView
        resultType={ResultType.PRIMITIVE}
        data={{ __type: 'objectId', value: '507f1f77bcf86cd799439011' }}
      />
    );

    expect(screen.getByText('objectId')).toBeTruthy();
    expect(screen.queryByText('String')).toBeNull();
    expect(screen.getByText('507f1f77bcf86cd799439011')).toBeTruthy();
  });

  it('labels a Decimal128 as decimal128, not String', () => {
    render(
      <VisualView resultType={ResultType.PRIMITIVE} data={{ __type: 'decimal128', value: '1.5' }} />
    );

    expect(screen.getByText('decimal128')).toBeTruthy();
    expect(screen.queryByText('String')).toBeNull();
  });

  it('labels a Long as long, not Number, and still formats the value', () => {
    const { container } = render(
      <VisualView resultType={ResultType.PRIMITIVE} data={{ __type: 'long', value: 9007199254 }} />
    );

    expect(screen.getByText('long')).toBeTruthy();
    expect(screen.queryByText('Number')).toBeNull();
    expect(container.querySelector('pre')?.textContent).toBe((9007199254).toLocaleString());
  });

  /**
   * The colour is deliberately NOT asserted here. `getMongoTypeColorCSS` returns a nested fallback,
   * `var(--color-mongo-type-objectId, var(--color-foreground-tertiary))`, and happy-dom cannot
   * parse that, so it drops the whole declaration and the `style` attribute never lands
   * (`pre.getAttribute('style')` is `null`, `pre.style.color` is `''`). A real browser handles it,
   * and the helper is used app-wide already. Its own behaviour is covered directly in
   * `mongoTypes.client.test.ts` instead of through a DOM the environment cannot represent.
   */

  it('still labels a plain string String, so the fix did not invert the default', () => {
    render(<VisualView resultType={ResultType.PRIMITIVE} data="plain" />);

    expect(screen.getByText('String')).toBeTruthy();
  });
});
