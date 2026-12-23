import type { ProfilerEntry } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import {
  CommandDetail,
  ProfilerCommandDetail
} from '@renderer/features/clusterMonitor/slowQueries/slowQueriesDetail';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/** The content height the fake editor reports, set by a case. */
const contentHeight = vi.hoisted(() => ({ value: 0 }));

// Monaco can't render under happy-dom: the fake viewer surfaces its value, and reports a content
// height to `onEditorMount` as Monaco does once it has wrapped the text.
vi.mock('@renderer/editor/lazy', async () => {
  const { useEffect } = await import('react');
  return {
    LazyMonacoViewer: ({
      value,
      onEditorMount
    }: {
      value: string;
      onEditorMount?: (editor: unknown) => void;
    }) => {
      useEffect(() => {
        onEditorMount?.({
          getContentHeight: () => contentHeight.value,
          onDidContentSizeChange: () => ({ dispose: () => undefined })
        });
      }, [onEditorMount]);
      return <pre data-testid="monaco">{value}</pre>;
    }
  };
});

const baseOp = {
  opid: 42,
  type: 'query',
  namespace: 'db.users',
  client: '',
  appName: '',
  numYields: 0,
  waitingForLock: false
};

describe('CommandDetail', () => {
  it('renders detail chips, the description, and the formatted command', () => {
    render(
      <CommandDetail
        commandShape='{"find":"users"}'
        rawCommand={null}
        description="A slow find"
        op={baseOp}
      />
    );
    expect(screen.getByText('Op ID:')).toBeInTheDocument();
    expect(screen.getByText('42')).toBeInTheDocument();
    expect(screen.getByText('query')).toBeInTheDocument();
    expect(screen.getByText('A slow find')).toBeInTheDocument();
    expect(screen.getByTestId('monaco').textContent).toContain('"find": "users"');
  });

  it('takes the editor`s own content height, to the cap (a long query showed two rows)', () => {
    const sql = 'UPDATE sales.orders SET status = 1 WHERE id = 2';
    const height = (content: number, tall = false) => {
      contentHeight.value = content;
      const { unmount } = render(
        <CommandDetail
          commandShape={sql}
          rawCommand={null}
          description=""
          op={baseOp}
          detail={{
            idLabel: 'PID',
            typeLabel: 'State',
            targetLabel: 'Database',
            language: 'sql',
            fields: []
          }}
          {...(tall ? { tall: true } : {})}
        />
      );
      const px = Number.parseFloat(screen.getByTestId('monaco').parentElement!.style.height);
      unmount();
      return px;
    };
    // The wrapped rows Monaco measured, and the box's 2 px border.
    expect(height(140)).toBe(142);
    // A row's cap, and the side detail's taller one.
    expect(height(900)).toBe(200);
    expect(height(900, true)).toBe(480);
  });

  it('shows a lock-wait badge when the operation is waiting for a lock', () => {
    render(
      <CommandDetail
        commandShape=""
        rawCommand={null}
        description=""
        op={{ ...baseOp, waitingForLock: true }}
      />
    );
    expect(screen.getByText('Waiting for lock')).toBeInTheDocument();
  });
});

const baseEntry: ProfilerEntry = {
  ts: '2026-07-25T10:00:00.000Z',
  millis: 1200,
  op: 'query',
  ns: 'db.orders',
  planSummary: 'COLLSCAN',
  keysExamined: 0,
  docsExamined: 5000,
  nreturned: 1,
  responseLength: 2048,
  client: '',
  appName: '',
  user: '',
  command: { find: 'orders' },
  commandShape: '{"find":"orders"}'
};

describe('ProfilerCommandDetail', () => {
  it('renders the operation chip and the formatted command', () => {
    render(<ProfilerCommandDetail entry={baseEntry} />);
    expect(screen.getByText('Operation:')).toBeInTheDocument();
    expect(screen.getByText('query')).toBeInTheDocument();
    expect(screen.getByTestId('monaco').textContent).toContain('"find": "orders"');
  });
});
