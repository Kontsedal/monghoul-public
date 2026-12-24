import { pushPhaseOf, readRendererFile } from '@tests/helpers/client/sourceText';
import { sampleSource } from '@tests/helpers/sourceCode';
import { describe, expect, it } from 'vitest';

/** The push-phase reader the bridge tests use: the innermost effect around a push, not its text. */
describe('pushPhaseOf', () => {
  const bridge = sampleSource(
    'src/renderer/x.bridge.tsx',
    [
      '// api.setLate(value) is pushed in a layout effect, says this comment',
      'useEffect(() => {',
      '  api.setLate(value);',
      '});',
      'useLayoutEffect(() => {',
      '  api.setData(data);',
      '  const later = () => api.setHandler(handler);',
      '  useEffect(() => api.setInner(1));',
      '});',
      'api.setOutside(1);'
    ].join('\n')
  );

  it('names the innermost effect around the push, and skips a comment', () => {
    expect(pushPhaseOf(bridge, 'api.setLate(')).toBe('passive');
    expect(pushPhaseOf(bridge, 'api.setData(')).toBe('layout');
    expect(pushPhaseOf(bridge, 'api.setHandler(')).toBe('layout');
    expect(pushPhaseOf(bridge, 'api.setInner(')).toBe('passive');
    expect(pushPhaseOf(bridge, 'api.setOutside(')).toBe('none');
    expect(pushPhaseOf(bridge, 'api.setMissing(')).toBeNull();
  });

  it('reads a real bridge: the sidebar pushes its tree in a layout effect', () => {
    const file = readRendererFile('features/sidebar/sidebar.bridge.tsx');
    expect(file.calls.filter((name) => name === 'useLayoutEffect').length).toBeGreaterThan(0);
  });
});
