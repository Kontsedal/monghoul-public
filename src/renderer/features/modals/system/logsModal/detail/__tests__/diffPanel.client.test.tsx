import { DiffPanel } from '@renderer/features/modals/system/logsModal/detail/diffPanel';
import type { ActivityDetail } from '@shared/activity';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface DiffEditorProbeProps {
  original: string;
  modified: string;
  originalLanguage: string;
  modifiedLanguage: string;
  theme: string;
  options: Record<string, unknown>;
}

const mocks = vi.hoisted(() => ({
  editors: [] as DiffEditorProbeProps[]
}));

vi.mock('@monaco-editor/react', () => ({
  DiffEditor: (props: DiffEditorProbeProps) => {
    mocks.editors.push(props);
    return React.createElement('div', { 'data-testid': 'diff-editor' });
  }
}));

vi.mock('@renderer/editor/useMonacoEditor', () => ({
  useMonacoEditor: () => ({
    themeId: 'monghoul-dark',
    fontOptions: { fontFamily: 'JetBrains Mono', fontSize: 12, lineHeight: 0 },
    beforeMount: vi.fn()
  })
}));

interface SideSpec {
  queryCode?: string | null;
  connectionName?: string | null;
  dbName?: string;
  collectionName?: string | null;
  createdAt?: Date | string | null;
}

/** One side as `getActivity` answers it: the record and its stored request. */
const log = (over: SideSpec = {}): ActivityDetail => {
  const spec: SideSpec = {
    queryCode: 'db.orders.find({})',
    connectionName: 'Local',
    dbName: 'shop',
    collectionName: 'orders',
    createdAt: new Date(Date.UTC(2026, 7, 30, 12, 13, 30)),
    ...over
  };
  const started =
    spec.createdAt instanceof Date ? spec.createdAt.toISOString() : (spec.createdAt ?? '');
  return {
    activity: {
      version: 1,
      logId: 'x',
      operationId: 'x',
      parentOperationId: null,
      providerId: 'mongodb',
      category: 'query',
      action: 'execute',
      origin: 'user',
      source: 'editor',
      connectionId: 'conn-1',
      targetSnapshot: {
        kind: 'saved',
        version: 1,
        profileId: 'conn-1',
        label: spec.connectionName ?? '',
        native: {
          providerId: 'mongodb',
          ...(spec.dbName ? { database: spec.dbName } : {}),
          ...(spec.collectionName ? { collection: spec.collectionName } : {})
        }
      },
      state: 'success',
      startedAt: started,
      finishedAt: started,
      durationMs: 1,
      summary: 'query.execute',
      capture: { request: 'stored', response: 'unavailable' }
    },
    ...(spec.queryCode
      ? { request: { version: 1, providerId: 'mongodb', kind: 'javascript', text: spec.queryCode } }
      : {})
  };
};

describe('DiffPanel', () => {
  beforeEach(() => {
    mocks.editors.length = 0;
  });

  it('asks for two logs when neither has been picked', () => {
    render(
      <DiffPanel
        diffLogA={undefined}
        diffLogB={undefined}
        diffLogIds={[null, null]}
        isReady={false}
      />
    );

    expect(screen.getByText('Select two logs to compare')).toBeInTheDocument();
    expect(screen.queryByTestId('diff-editor')).toBeNull();
  });

  it('asks for the second log once the first is picked', () => {
    render(
      <DiffPanel diffLogA={log()} diffLogB={undefined} diffLogIds={['a', null]} isReady={false} />
    );

    expect(screen.getByText('Select a second log to compare')).toBeInTheDocument();
  });

  it('waits while the logs are still loading', () => {
    render(<DiffPanel diffLogA={undefined} diffLogB={undefined} diffLogIds={['a', 'b']} isReady />);
    expect(screen.getByText('Loading comparison...')).toBeInTheDocument();
  });

  /*
   * There is no Monaco readiness state to wait for. What the panel owes the user is the theme font
   * at creation time.
   */
  it('creates the diff with the theme font rather than the Monaco default', () => {
    render(<DiffPanel diffLogA={log()} diffLogB={log()} diffLogIds={['a', 'b']} isReady />);

    expect(mocks.editors).toHaveLength(1);
    expect(mocks.editors[0]?.options).toMatchObject({
      fontFamily: 'JetBrains Mono',
      fontSize: 12
    });
  });

  it('labels each side with its connection, database and collection', () => {
    render(
      <DiffPanel
        diffLogA={log({ connectionName: 'Local', dbName: 'shop', collectionName: 'orders' })}
        diffLogB={log({ connectionName: 'Staging', dbName: 'shop', collectionName: 'carts' })}
        diffLogIds={['a', 'b']}
        isReady
      />
    );

    expect(screen.getByText(/Local · shop\.orders/)).toBeInTheDocument();
    expect(screen.getByText(/Staging · shop\.carts/)).toBeInTheDocument();
  });

  it('tells two runs of one query apart by their time', () => {
    // Same connection and namespace on both sides, so the time is what tells the two labels apart.
    const timeA = new Date(Date.UTC(2026, 7, 30, 12, 13, 30));
    const timeB = new Date(Date.UTC(2026, 7, 30, 14, 2, 5));
    render(
      <DiffPanel
        diffLogA={log({ createdAt: timeA })}
        diffLogB={log({ createdAt: timeB })}
        diffLogIds={['a', 'b']}
        isReady
      />
    );

    const sides = screen.getAllByText(/Local · shop\.orders · /);
    expect(sides).toHaveLength(2);
    expect(sides[0]!.textContent).toContain(timeA.toLocaleString());
    expect(sides[1]!.textContent).toContain(timeB.toLocaleString());
  });

  it('leaves the time out when the log has none', () => {
    render(
      <DiffPanel
        diffLogA={log({ createdAt: null })}
        diffLogB={log({ createdAt: 'not a date' })}
        diffLogIds={['a', 'b']}
        isReady
      />
    );

    const sides = screen.getAllByText(/Local · shop\.orders/);
    expect(sides.map((side) => side.textContent)).toEqual([
      'A: Local · shop.orders',
      'B: Local · shop.orders'
    ]);
  });

  it('names an unknown connection and omits a missing collection', () => {
    render(
      <DiffPanel
        diffLogA={log({ connectionName: null, collectionName: null })}
        diffLogB={log({ connectionName: undefined, collectionName: '' })}
        diffLogIds={['a', 'b']}
        isReady
      />
    );

    const sides = screen.getAllByText(/Unknown · shop/);
    expect(sides).toHaveLength(2);
    expect(sides[0]!.textContent).not.toContain('shop.');
  });

  it('feeds both queries to the diff editor, read-only and side by side', () => {
    render(
      <DiffPanel
        diffLogA={log({ queryCode: 'db.a.find()' })}
        diffLogB={log({ queryCode: 'db.b.find()' })}
        diffLogIds={['a', 'b']}
        isReady
      />
    );

    const editor = mocks.editors.at(-1)!;
    expect(editor.original).toBe('db.a.find()');
    expect(editor.modified).toBe('db.b.find()');
    expect(editor.originalLanguage).toBe('javascript');
    expect(editor.modifiedLanguage).toBe('javascript');
    expect(editor.theme).toBe('monghoul-dark');
    expect(editor.options).toMatchObject({ readOnly: true, renderSideBySide: true });
  });

  it('draws a SQL request as SQL, each side by its own engine', () => {
    const sql = (text: string, providerId: string): ActivityDetail => {
      const base = log();
      return {
        ...base,
        activity: { ...base.activity, providerId },
        request: { version: 1, providerId, kind: 'sql', text }
      } as ActivityDetail;
    };
    render(
      <DiffPanel
        diffLogA={sql('SELECT 1', 'postgresql')}
        diffLogB={log({ queryCode: 'db.b.find()' })}
        diffLogIds={['a', 'b']}
        isReady
      />
    );
    const mixed = mocks.editors.at(-1)!;
    expect(mixed.originalLanguage).toBe('sql');
    expect(mixed.modifiedLanguage).toBe('javascript');

    render(
      <DiffPanel
        diffLogA={sql('', 'clickhouse')}
        diffLogB={sql('SELECT 2', 'clickhouse')}
        diffLogIds={['a', 'b']}
        isReady
      />
    );
    const both = mocks.editors.at(-1)!;
    expect(both.originalLanguage).toBe('sql');
    expect(both.modifiedLanguage).toBe('sql');
    // A SQL side with no text stands in with a SQL comment.
    expect(both.original).toBe('-- No query code');
  });

  it('stands in for a log that recorded no query text', () => {
    render(
      <DiffPanel
        diffLogA={log({ queryCode: '' })}
        diffLogB={log({ queryCode: null })}
        diffLogIds={['a', 'b']}
        isReady
      />
    );

    const editor = mocks.editors.at(-1)!;
    expect(editor.original).toBe('// No query code');
    expect(editor.modified).toBe('// No query code');
  });
});
