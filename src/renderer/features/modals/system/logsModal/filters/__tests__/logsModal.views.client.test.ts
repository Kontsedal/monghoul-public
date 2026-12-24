/** The four built-in views as filters, and the closed preset. */
import {
  derivedViewId,
  LOG_VIEWS,
  logViewOf,
  presetValues,
  typeInView,
  viewFilter
} from '@renderer/features/modals/system/logsModal/filters/logsModal.views';
import { describe, expect, it } from 'vitest';

const view = (id: string) => logViewOf(id);

describe('logsModal.views — the base filter of each view', () => {
  it('lists the roots in All, with no other field', () => {
    expect(viewFilter(view('all'), 'all', 'all', null)).toEqual({});
  });

  it('keeps Queries and changes to its four categories, as roots', () => {
    expect(viewFilter(view('work'), 'all', 'all', null)).toEqual({
      categories: ['query', 'mutation', 'transfer', 'administration']
    });
  });

  it('lists every connection row flat in Connections, so a query child shows', () => {
    expect(viewFilter(view('connections'), 'all', 'all', null)).toEqual({
      categories: ['connection'],
      mode: 'all'
    });
  });

  it('sets the error state itself in Failed connections, whatever Status holds', () => {
    expect(viewFilter(view('failed-connections'), 'all', 'success', null)).toEqual({
      categories: ['connection'],
      states: ['error'],
      mode: 'all'
    });
  });

  it('narrows the view with a Type of a category or of one action', () => {
    expect(viewFilter(view('connections'), 'connection.open', 'all', null)).toEqual({
      categories: ['connection'],
      actions: ['open'],
      mode: 'all'
    });
    expect(viewFilter(view('work'), 'administration', 'all', null)).toEqual({
      categories: ['administration']
    });
  });

  it('lists a connection or catalog Type flat in All, since such a row can be a child', () => {
    expect(viewFilter(view('all'), 'connection', 'all', null)).toEqual({
      categories: ['connection'],
      mode: 'all'
    });
    expect(viewFilter(view('all'), 'catalog.list', 'all', null).mode).toBe('all');
    expect(viewFilter(view('all'), 'query.execute', 'all', null).mode).toBeUndefined();
  });

  it('reads one run`s children for the attempts filter, with no mode', () => {
    expect(viewFilter(view('connections'), 'all', 'error', 'op-run')).toEqual({
      categories: ['connection'],
      states: ['error'],
      parentOperationId: 'op-run'
    });
  });

  it('filters Running on both active states', () => {
    expect(viewFilter(view('all'), 'all', 'running', null).states).toEqual(['queued', 'running']);
  });
});

describe('logsModal.views — a Type inside a view', () => {
  it('keeps a Type of the view and drops one of another view', () => {
    expect(typeInView(view('connections'), 'connection.test')).toBe('connection.test');
    expect(typeInView(view('connections'), 'query.execute')).toBe('all');
    expect(typeInView(view('work'), 'catalog')).toBe('all');
    expect(typeInView(view('all'), 'catalog')).toBe('catalog');
  });

  it('reads an unknown view as All and does not throw', () => {
    expect(logViewOf('saved-by-a-newer-build').id).toBe('all');
    expect(logViewOf(undefined).id).toBe('all');
    expect(LOG_VIEWS.map((v) => v.label)).toEqual([
      'All',
      'Queries and changes',
      'Connections',
      'Failed connections'
    ]);
  });
});

describe('logsModal.views — the closed preset (a view is Type and Status)', () => {
  it('applies the Connections view as Type Connections, and a connection', () => {
    expect(presetValues({ viewId: 'connections', connectionId: 'conn-1' })).toEqual({
      type: 'connection',
      status: 'all',
      connection: 'conn-1',
      provider: 'all',
      parentOperationId: null
    });
  });

  it('applies Failed connections as Type Connections and Status Error', () => {
    const values = presetValues({ viewId: 'failed-connections' });
    expect([values.type, values.status]).toEqual(['connection', 'error']);
    // A state the caller set wins.
    expect(presetValues({ viewId: 'failed-connections', states: ['success'] }).status).toBe(
      'success'
    );
  });

  it('takes the first value of a list, and the caller`s own Type wins over the view', () => {
    const values = presetValues({
      viewId: 'connections',
      categories: ['connection', 'query'],
      actions: ['test'],
      states: ['error', 'success'],
      providers: ['redis']
    });
    expect(values.type).toBe('connection.test');
    expect(values.status).toBe('error');
    expect(values.provider).toBe('redis');
    // `query` alone is the 2.0 type, which maps to `query.execute`.
    expect(presetValues({ viewId: 'connections', categories: ['query'] }).type).toBe(
      'query.execute'
    );
  });

  it('reads an unknown view id, or none, as no filter', () => {
    expect(presetValues({ viewId: 'nope' as never }).type).toBe('all');
    expect(presetValues(undefined).type).toBe('all');
  });

  it('names the view the filters amount to, for the empty list`s words', () => {
    expect(derivedViewId('all', 'all')).toBe('all');
    expect(derivedViewId('query.execute', 'error')).toBe('all');
    expect(derivedViewId('connection', 'all')).toBe('connections');
    expect(derivedViewId('connection.test', 'error')).toBe('failed-connections');
  });
});
