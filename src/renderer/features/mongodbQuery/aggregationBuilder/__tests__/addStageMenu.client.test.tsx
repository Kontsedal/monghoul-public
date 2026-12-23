import { AddStageMenu } from '@renderer/features/mongodbQuery/aggregationBuilder/addStageMenu';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const openMenu = (name: RegExp | string = /Add Stage/) => {
  const trigger = screen.getByRole('button', { name });
  fireEvent.click(trigger);
  return trigger;
};

/** Place the trigger button somewhere specific in a viewport of a given height. */
const placeTrigger = (rect: { top: number; bottom: number; left: number }) => {
  vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect').mockReturnValue({
    ...rect,
    right: rect.left + 100,
    width: 100,
    height: rect.bottom - rect.top,
    x: rect.left,
    y: rect.top,
    toJSON: () => ({})
  } as DOMRect);
};

describe('AddStageMenu', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('opens the stage list grouped by category and adds the chosen operator', () => {
    const onAdd = vi.fn();
    render(<AddStageMenu onAdd={onAdd} />);

    expect(screen.queryByPlaceholderText('Search stages...')).toBeNull();
    openMenu();

    expect(screen.getByText('Filter & Sort')).toBeInTheDocument();
    expect(screen.getByText('Group & Aggregate')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('option', { name: /\$group/ }));
    expect(onAdd).toHaveBeenCalledWith('$group');
    // Selecting closes the menu.
    expect(screen.queryByPlaceholderText('Search stages...')).toBeNull();
  });

  it('draws no category dot beside a stage: the groups name the families', () => {
    render(<AddStageMenu onAdd={vi.fn()} />);
    openMenu();

    const row = screen.getByRole('option', { name: /\$match/ });
    // A dot would be a span with an inline background in the MongoDB value-type colours.
    expect(row.querySelector('[style*="background"]')).toBeNull();
    expect(row.querySelector('.rounded-full')).toBeNull();
  });

  it('filters by operator and by description, and reports an empty search', () => {
    render(<AddStageMenu onAdd={vi.fn()} />);
    openMenu();
    const search = screen.getByPlaceholderText('Search stages...');

    fireEvent.change(search, { target: { value: 'unwind' } });
    expect(screen.getByRole('option', { name: /\$unwind/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /\$group/ })).toBeNull();

    // The description is searchable too, not just the operator name.
    fireEvent.change(search, { target: { value: 'randomly' } });
    expect(screen.getByRole('option', { name: /\$sample/ })).toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'zzzz' } });
    expect(screen.getByText('No stages found')).toBeInTheDocument();
  });

  it('clears the search whenever the menu closes, however it was closed', () => {
    render(<AddStageMenu onAdd={vi.fn()} />);

    // 1. Toggled shut with the trigger button.
    openMenu();
    fireEvent.change(screen.getByPlaceholderText('Search stages...'), {
      target: { value: 'unwind' }
    });
    openMenu();
    openMenu();
    expect(screen.getByPlaceholderText('Search stages...')).toHaveValue('');

    // 2. Escape.
    fireEvent.change(screen.getByPlaceholderText('Search stages...'), {
      target: { value: 'unwind' }
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    openMenu();
    expect(screen.getByPlaceholderText('Search stages...')).toHaveValue('');

    // 3. Click outside.
    fireEvent.change(screen.getByPlaceholderText('Search stages...'), {
      target: { value: 'unwind' }
    });
    act(() => {
      vi.advanceTimersByTime(1);
    });
    fireEvent.mouseDown(document.body);
    expect(screen.queryByPlaceholderText('Search stages...')).toBeNull();
    openMenu();
    expect(screen.getByPlaceholderText('Search stages...')).toHaveValue('');
  });

  it('opens on the side with more room, and no taller than that room', () => {
    window.innerHeight = 500;
    window.innerWidth = 1200;
    // 358px below the button is less than the 380px the menu wants, but 88px above is less
    // still. The menu must not flip up and clamp its top to 8, over the button it came from.
    placeTrigger({ top: 100, bottom: 130, left: 40 });
    const { unmount } = render(<AddStageMenu onAdd={vi.fn()} />);
    openMenu();
    expect(screen.getByTestId('add-stage-menu')).toHaveStyle({ top: '134px', maxHeight: '358px' });
    unmount();

    // Near the bottom there is more room above: 380px tall, ending 4px above the button.
    placeTrigger({ top: 400, bottom: 430, left: 40 });
    render(<AddStageMenu onAdd={vi.fn()} />);
    openMenu();
    expect(screen.getByTestId('add-stage-menu')).toHaveStyle({ top: '16px', maxHeight: '380px' });
  });

  it('fits a 280px window', () => {
    // A fixed 300px wide menu would run 28px past the right edge of a 280px window.
    window.innerHeight = 800;
    window.innerWidth = 280;
    placeTrigger({ top: 100, bottom: 130, left: 40 });
    render(<AddStageMenu onAdd={vi.fn()} />);
    openMenu();
    expect(screen.getByTestId('add-stage-menu')).toHaveStyle({ left: '8px', width: '264px' });
  });

  it('adds a stage from the keyboard: arrows move, Enter adds, and unsupported rows are skipped', () => {
    const onAdd = vi.fn();
    render(<AddStageMenu onAdd={onAdd} serverVersion="4.2.0" />);
    const trigger = openMenu();
    const search = screen.getByPlaceholderText('Search stages...');

    // Typing and pressing Enter adds the first match.
    fireEvent.change(search, { target: { value: 'grou' } });
    expect(search).toHaveAttribute(
      'aria-activedescendant',
      screen.getByRole('option', { name: /\$group/ }).id
    );
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onAdd).toHaveBeenLastCalledWith('$group');
    // Adding closes the menu and gives focus back to the button that opened it.
    expect(screen.queryByPlaceholderText('Search stages...')).toBeNull();
    expect(trigger).toHaveFocus();

    // $setWindowFields needs 5.0, so nothing can be added for this term.
    openMenu();
    const again = screen.getByPlaceholderText('Search stages...');
    fireEvent.change(again, { target: { value: 'setWindow' } });
    expect(again).not.toHaveAttribute('aria-activedescendant');
    fireEvent.keyDown(again, { key: 'Enter' });
    expect(onAdd).toHaveBeenCalledTimes(1);

    fireEvent.change(again, { target: { value: '' } });
    const first = again.getAttribute('aria-activedescendant');
    fireEvent.keyDown(again, { key: 'ArrowDown' });
    expect(again.getAttribute('aria-activedescendant')).not.toBe(first);
    fireEvent.keyDown(again, { key: 'ArrowUp' });
    expect(again.getAttribute('aria-activedescendant')).toBe(first);
  });

  it('leaves the focus alone on an add when told the view will move it', () => {
    // The empty pipeline's trigger unmounts when its first stage arrives, so the view gives the
    // focus to that stage's editor. Escape still gives it back, because the trigger is there then.
    const onAdd = vi.fn();
    render(<AddStageMenu onAdd={onAdd} returnFocus={false} />);
    const trigger = openMenu();
    const search = screen.getByPlaceholderText('Search stages...');
    search.focus();
    fireEvent.change(search, { target: { value: 'grou' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onAdd).toHaveBeenCalledWith('$group');
    expect(trigger).not.toHaveFocus();

    openMenu();
    fireEvent.keyDown(screen.getByPlaceholderText('Search stages...'), { key: 'Escape' });
    expect(trigger).toHaveFocus();
  });

  it('drops the menu below the button when there is room, and clamps its left edge', () => {
    window.innerHeight = 1000;
    window.innerWidth = 1200;
    placeTrigger({ top: 100, bottom: 130, left: 1150 });

    render(<AddStageMenu onAdd={vi.fn()} />);
    openMenu();

    const menu = screen.getByTestId('add-stage-menu');
    expect(menu).toHaveStyle({ top: '134px', left: '892px' });
  });

  it('disables stages the connected server is too old for', () => {
    const onAdd = vi.fn();
    render(<AddStageMenu onAdd={onAdd} serverVersion="4.2.0" />);
    openMenu();

    // $setWindowFields needs 5.0.
    const windowFields = screen.getByRole('option', { name: /\$setWindowFields/ });
    expect(windowFields).toBeDisabled();
    expect(windowFields).toHaveAttribute('title', 'Requires MongoDB 5.0+');
    expect(screen.getAllByText('5.0+').length).toBeGreaterThan(0);
    // The reason is in words on the row, not only in the tooltip.
    expect(windowFields).toHaveTextContent('Needs MongoDB 5.0. This server runs 4.2.0.');

    fireEvent.click(windowFields);
    expect(onAdd).not.toHaveBeenCalled();

    // A stage with no minimum stays available and shows its description instead.
    const match = screen.getByRole('option', { name: /\$match/ });
    expect(match).toBeEnabled();
    expect(match).toHaveAttribute('title', 'Filter documents by conditions');
  });

  it('leaves every stage available when the server version is unknown', () => {
    render(<AddStageMenu onAdd={vi.fn()} />);
    openMenu();

    expect(screen.getByRole('option', { name: /\$setWindowFields/ })).toBeEnabled();
    expect(screen.queryByText('5.0+')).toBeNull();
  });

  it('marks destructive stages on a write-protected connection', () => {
    const { unmount } = render(<AddStageMenu onAdd={vi.fn()} isWriteProtected />);
    openMenu();
    expect(screen.getAllByTitle('Write-protected connection')).toHaveLength(2);

    unmount();
    render(<AddStageMenu onAdd={vi.fn()} />);
    openMenu();
    expect(screen.queryByTitle('Write-protected connection')).toBeNull();
  });

  it('renders the inline variant as an icon-only trigger', () => {
    render(<AddStageMenu onAdd={vi.fn()} variant="inline" data-testid="ignored" />);

    const trigger = screen.getByTitle('Insert a stage here');
    expect(trigger).toHaveTextContent('');
    fireEvent.mouseEnter(trigger);
    fireEvent.mouseLeave(trigger);
    fireEvent.click(trigger);
    expect(screen.getByPlaceholderText('Search stages...')).toBeInTheDocument();
  });

  it('exposes the test id on the button and primary variants', () => {
    const { unmount } = render(<AddStageMenu onAdd={vi.fn()} data-testid="add-stage" />);
    const dashed = screen.getByTestId('add-stage');
    fireEvent.mouseEnter(dashed);
    fireEvent.mouseLeave(dashed);

    unmount();
    render(<AddStageMenu onAdd={vi.fn()} variant="primary" data-testid="add-stage" />);
    const primary = screen.getByTestId('add-stage');
    fireEvent.mouseEnter(primary);
    fireEvent.mouseLeave(primary);
    expect(primary).toHaveTextContent('Add Stage');
  });

  it('repositions on scroll while open and stops listening once closed', () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    render(<AddStageMenu onAdd={vi.fn()} />);
    openMenu();
    expect(addSpy).toHaveBeenCalledWith('scroll', expect.any(Function), true);

    fireEvent.scroll(window);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(removeSpy).toHaveBeenCalledWith('scroll', expect.any(Function), true);
  });
});
