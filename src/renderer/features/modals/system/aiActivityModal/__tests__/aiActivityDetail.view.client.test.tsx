/**
 * The AI Activity detail pane's lines: "Edited by you before it ran" for a call whose code the
 * user changed in the review, and the operation the call named or ran.
 */

import { AiActivityDetail } from '@renderer/features/modals/system/aiActivityModal/aiActivityDetail.view';
import type { LogsAi } from '@renderer/features/modals/system/aiActivityModal/aiActivityModal.types';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const ROW = {
  id: 'act-0',
  type: 'tool_call',
  toolName: 'query_execute',
  sessionId: 'sess-1',
  clientName: 'Claude Code',
  riskClass: 'write',
  connectionId: 'conn-staging',
  connectionName: 'Staging',
  dbName: 'shop',
  title: 'Run a query on Staging / shop',
  outcome: 'success',
  approvalDecision: 'approved',
  approvalLatencyMs: 1200,
  durationMs: 40,
  createdAt: 0
};

function renderPane(row: Record<string, unknown>) {
  const ai = {
    selection: {
      row,
      rowId: row['id'],
      detail: undefined,
      isDetailLoading: false,
      handleSelectActivity: vi.fn(),
      code: null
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
  render(
    <AiActivityDetail
      ai={ai}
      codeBlocks={{ collapsedBlocks: new Set(), toggleCollapsed: vi.fn() }}
      onCopy={vi.fn()}
    />
  );
}

describe('AiActivityDetail — the review edit and the operation', () => {
  it('says the user edited the code when the row says so', () => {
    renderPane({ ...ROW, modifiedByUser: true });
    expect(screen.getByTestId('logs-ai-modified')).toHaveTextContent('Edited by you before it ran');
  });

  it('says nothing of an edit for an unedited row', () => {
    renderPane({ ...ROW, modifiedByUser: false });
    expect(screen.queryByTestId('logs-ai-modified')).toBeNull();
  });

  it('says nothing of an edit for a row with no flag', () => {
    renderPane(ROW);
    expect(screen.queryByTestId('logs-ai-modified')).toBeNull();
  });

  it('shows the operation ID', () => {
    renderPane({ ...ROW, operationId: 'k2Vq8aP1zR.orders-archive' });
    expect(screen.getByTestId('logs-ai-operation')).toHaveTextContent('k2Vq8aP1zR.orders-archive');
  });

  it('shows the submitted and the approved digest of the by-id read', () => {
    renderPane({
      ...ROW,
      operationId: 'G.op-1',
      submittedDigest: 'sub-1234',
      executedDigest: 'exe-5678'
    });
    const digests = screen.getByTestId('logs-ai-digests');
    expect(digests).toHaveTextContent('Submittedsub-1234');
    expect(digests).toHaveTextContent('Approvedexe-5678');
  });

  it('shows no digests for a call that recorded none', () => {
    renderPane({ ...ROW, operationId: 'G.op-1' });
    expect(screen.queryByTestId('logs-ai-digests')).toBeNull();
  });

  it('shows no Operation block for a row without an operation', () => {
    renderPane(ROW);
    expect(screen.queryByTestId('logs-ai-operation')).toBeNull();
  });
});

describe('AiActivityDetail — an unknown outcome', () => {
  it('titles a lost COMMIT reply "Outcome unknown", not "Error"; a failure keeps "Error"', () => {
    const message =
      'The commit was not confirmed, so the write may be saved. Check the database before you run it again.';
    renderPane({ ...ROW, outcome: 'unknown', error: message });
    expect(screen.getByText('Outcome unknown')).toBeInTheDocument();
    expect(screen.queryByText('Error')).toBeNull();
    expect(screen.getByText(message)).toBeInTheDocument();
  });

  it('keeps "Error" for a failed call', () => {
    renderPane({ ...ROW, outcome: 'error', error: 'relation "x" does not exist' });
    expect(screen.getByText('Error')).toBeInTheDocument();
  });
});
