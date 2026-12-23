import { useKeepRowFocus } from '@renderer/features/clusterMonitor/slowQueries/useKeepRowFocus';
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

/**
 * The table and the stacked rows are different row components, so a switch unmounts the focused
 * row or its Kill and the focus falls to `body`. The hook puts it back on the same row, or the
 * same control in it, by `data-row-key` and the control's `aria-label`.
 */
function List({ stacked }: { stacked: boolean }) {
  const setBox = useKeepRowFocus(String(stacked));
  return (
    <div ref={setBox}>
      {stacked ? (
        <table aria-label="Stacked">
          <tbody>
            {['7', '8'].map((key) => (
              <tr key={`s${key}`} data-row-key={key} tabIndex={0} data-testid={`stacked-${key}`}>
                <td>
                  <span>{key}</span>
                  <button type="button" aria-label={`Kill operation ${key}`}>
                    Kill
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <table>
          <tbody>
            {['7', '8'].map((key) => [
              <tr key={`t${key}`} data-row-key={key} tabIndex={0} data-testid={`table-${key}`}>
                <td>
                  <button type="button" aria-label={`Kill operation ${key}`}>
                    Kill
                  </button>
                </td>
              </tr>,
              // An expanded row's detail, with a control of its own (the code viewer).
              <tr key={`d${key}`} data-detail-of={key}>
                <td>
                  <textarea data-testid={`detail-${key}`} />
                </td>
              </tr>
            ])}
          </tbody>
        </table>
      )}
    </div>
  );
}

describe('useKeepRowFocus', () => {
  it('puts the focus back on the same row after a layout switch', () => {
    const { rerender } = render(<List stacked={false} />);
    act(() => screen.getByTestId('table-8').focus());
    rerender(<List stacked />);
    expect(screen.getByTestId('stacked-8')).toHaveFocus();
    rerender(<List stacked={false} />);
    expect(screen.getByTestId('table-8')).toHaveFocus();
  });

  it('puts the focus back on the same Kill in that row', () => {
    const { rerender } = render(<List stacked={false} />);
    act(() => screen.getAllByRole('button', { name: 'Kill operation 7' })[0]!.focus());
    rerender(<List stacked />);
    expect(screen.getByRole('button', { name: 'Kill operation 7' })).toHaveFocus();
    expect(screen.getByTestId('stacked-7')).toContainElement(document.activeElement as HTMLElement);
  });

  it('moves no focus when the list had none', () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    const { rerender } = render(<List stacked={false} />);
    act(() => screen.getByTestId('table-7').focus());
    act(() => outside.focus());
    rerender(<List stacked />);
    expect(outside).toHaveFocus();
    outside.remove();
  });

  it("brings a focus inside an expanded row's detail back to that row", () => {
    const { rerender } = render(<List stacked={false} />);
    act(() => screen.getByTestId('detail-8').focus());
    rerender(<List stacked />);
    expect(screen.getByTestId('stacked-8')).toHaveFocus();
  });
});
