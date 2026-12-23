/**
 * The code block's layout of stored code in the Logs and AI activity windows: a whole request
 * draws laid out by its engine's format, a block with no format draws as stored, Copy copies the
 * text on view, and the AI window reads a row's query in its connection's language.
 */

import { clearDisplayFormats } from '@renderer/editor/displayFormat';
import { AiActivityDetail } from '@renderer/features/modals/system/aiActivityModal/aiActivityDetail.view';
import type { LogsAi } from '@renderer/features/modals/system/aiActivityModal/aiActivityModal.types';
import { CodeBlock } from '@renderer/features/modals/system/logsModal/logsModalBlocks';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/editor/lazy', () => ({
  LazyMonacoViewer: ({ value, language }: { value: string; language: string }) => (
    <pre data-testid="viewer" data-language={language}>
      {value}
    </pre>
  )
}));

beforeEach(() => clearDisplayFormats());

const viewerText = () => screen.getByTestId('viewer').textContent;
const SQL = 'select id, name from users where age > 21 order by name';

describe('CodeBlock with a format', () => {
  it('draws a one-line SQL request on several lines, and Copy copies what it shows', async () => {
    const onCopy = vi.fn();
    render(
      <CodeBlock title="Query Code" code={SQL} language="sql" format="sqlite" onCopy={onCopy} />
    );
    await waitFor(() => expect(viewerText()?.split('\n').length).toBeGreaterThan(3));
    expect(viewerText()?.replace(/\s+/g, ' ')).toBe(SQL);
    fireEvent.click(screen.getByLabelText('Copy Query Code to clipboard'));
    expect(onCopy).toHaveBeenCalledWith(viewerText());
  });

  it('draws a text it formatted before laid out on the first render', async () => {
    const first = render(
      <CodeBlock title="Query Code" code={SQL} language="sql" format="sqlite" onCopy={vi.fn()} />
    );
    await waitFor(() => expect(viewerText()?.split('\n').length).toBeGreaterThan(3));
    const laidOut = viewerText();
    first.unmount();
    render(
      <CodeBlock title="Query Code" code={SQL} language="sql" format="sqlite" onCopy={vi.fn()} />
    );
    expect(viewerText()).toBe(laidOut);
  });

  it('draws a block with no format, and code that does not format, as stored', async () => {
    const plain = render(
      <CodeBlock title="Commands" code={SQL} language="plaintext" onCopy={vi.fn()} />
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(viewerText()).toBe(SQL);
    plain.unmount();
    const cut = 'db.orders.find({ status: "pa';
    render(<CodeBlock title="Query Code" code={cut} format="javascript" onCopy={vi.fn()} />);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(viewerText()).toBe(cut);
  });
});

describe('the AI activity detail reads a query in its connection language', () => {
  function renderPane(code: { code: string; truncated: boolean }, codeProviderId?: string) {
    const row = {
      id: 'act-0',
      type: 'tool_call',
      toolName: 'query_execute',
      sessionId: 'sess-1',
      clientName: 'Claude Code',
      riskClass: 'read',
      connectionId: 'conn-1',
      connectionName: 'Staging',
      dbName: 'shop',
      title: 'Run a query on Staging / shop',
      outcome: 'success',
      durationMs: 40,
      createdAt: 0,
      argsSummary: { code: code.code }
    };
    const ai = {
      selection: {
        row,
        rowId: row.id,
        detail: undefined,
        isDetailLoading: false,
        handleSelectActivity: vi.fn(),
        code,
        codeProviderId
      },
      actions: {
        handleClearActivity: vi.fn(),
        isClearActivityPending: false,
        handleOpenOperationLog: vi.fn(),
        handleGoToTab: vi.fn(),
        canGoToTab: false,
        handleOpenInNewTab: vi.fn(),
        canOpenInNewTab: false,
        tabWasClosed: false
      }
    } as unknown as LogsAi;
    return render(
      <AiActivityDetail
        ai={ai}
        codeBlocks={{ collapsedBlocks: new Set(), toggleCollapsed: vi.fn() }}
        onCopy={vi.fn()}
      />
    );
  }

  it('a PostgreSQL row draws as SQL, laid out', async () => {
    renderPane({ code: SQL, truncated: false }, 'postgresql');
    expect(screen.getByTestId('viewer').getAttribute('data-language')).toBe('sql');
    await waitFor(() => expect(viewerText()?.split('\n').length).toBeGreaterThan(3));
  });

  it('a MongoDB row draws as JavaScript, laid out', async () => {
    renderPane(
      { code: 'db.users.find({age:{$gt:21}}).limit(5).toArray()', truncated: false },
      'mongodb'
    );
    expect(screen.getByTestId('viewer').getAttribute('data-language')).toBe('javascript');
    await waitFor(() => expect(viewerText()).toContain('{ age: { $gt: 21 } }'));
  });

  it('a Redis row draws as plain text, as recorded', async () => {
    renderPane({ code: 'GET "user:1"', truncated: false }, 'redis');
    expect(screen.getByTestId('viewer').getAttribute('data-language')).toBe('plaintext');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(viewerText()).toBe('GET "user:1"');
  });

  it('a cut query and a row of an unknown connection draw as recorded', async () => {
    const cut = renderPane({ code: SQL, truncated: true }, 'postgresql');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(viewerText()).toBe(SQL);
    cut.unmount();
    renderPane({ code: SQL, truncated: false }, undefined);
    expect(screen.getByTestId('viewer').getAttribute('data-language')).toBe('javascript');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(viewerText()).toBe(SQL);
  });
});
