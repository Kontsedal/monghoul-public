/**
 * `StageEditor`'s `autoFocus`, the one part of it that is not Monaco's own behaviour. Monaco is
 * replaced by a stand-in that mounts a fake editor, so the case reads what `onMount` does with it.
 */
import { render } from '@testing-library/react';
import React, { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  focus: vi.fn()
}));

function fakeEditor() {
  return {
    focus: mocks.focus,
    getContentHeight: () => 56,
    getDomNode: () => null,
    layout: () => {},
    onDidContentSizeChange: () => {},
    onDidDispose: () => {},
    addCommand: () => {},
    getModel: () => null,
    getValue: () => '{}',
    setValue: () => {},
    getPosition: () => null,
    setPosition: () => {}
  };
}

vi.mock('@monaco-editor/react', () => ({
  default: ({ onMount }: { onMount: (editor: unknown) => void }) => {
    // Once, as Monaco does: the real component calls the first `onMount` it was given.
    // biome-ignore lint/correctness/useExhaustiveDependencies: the stand-in mounts one editor, the way Monaco reads `onMount` once; tracking it would mount a second editor on a rerender.
    useEffect(() => onMount(fakeEditor()), []);
    return React.createElement('div', { 'data-testid': 'monaco' });
  }
}));

vi.mock('@renderer/editor/useMonacoEditor', () => ({
  useMonacoEditor: () => ({
    themeId: 'monghoul-dark',
    fontOptions: {},
    beforeMount: () => {},
    onMount: () => {}
  })
}));

vi.mock('@renderer/editor/monacoSetup', () => ({
  monaco: { KeyMod: { CtrlCmd: 2048 }, KeyCode: { Enter: 3 } }
}));

vi.mock('@renderer/editor/mongodb/completion/stageCompletions', () => ({
  editorContextMap: new Map(),
  ensureGlobalProvider: () => {}
}));

import { StageEditor } from '@renderer/editor/mongodb/stageEditor';

describe('StageEditor autoFocus', () => {
  beforeEach(() => {
    mocks.focus.mockClear();
  });

  it('takes the focus when it mounts with autoFocus, and says so', () => {
    const onAutoFocus = vi.fn();
    render(<StageEditor value="{}" onChange={() => {}} autoFocus onAutoFocus={onAutoFocus} />);
    expect(mocks.focus).toHaveBeenCalledTimes(1);
    expect(onAutoFocus).toHaveBeenCalledTimes(1);
  });

  it('leaves the focus alone without it, and a later autoFocus does not move it', () => {
    const onAutoFocus = vi.fn();
    const { rerender } = render(
      <StageEditor value="{}" onChange={() => {}} onAutoFocus={onAutoFocus} />
    );
    rerender(<StageEditor value="{}" onChange={() => {}} autoFocus onAutoFocus={onAutoFocus} />);
    expect(mocks.focus).not.toHaveBeenCalled();
    expect(onAutoFocus).not.toHaveBeenCalled();
  });
});
