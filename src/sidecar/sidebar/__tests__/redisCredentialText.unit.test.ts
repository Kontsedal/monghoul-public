import { describe, expect, it } from 'bun:test';
import { redisCredentialText } from '@sidecar/sidebar/favoriteQueries';

describe('redisCredentialText', () => {
  it('names one line, several lines, and counts the lines past five', () => {
    expect(redisCredentialText([1])).toBe(
      'Line 2 sends a password, so the text is not saved. Remove it first.'
    );
    expect(redisCredentialText([0, 3])).toBe(
      'Lines 1 and 4 send a password, so the text is not saved. Remove them first.'
    );
    expect(redisCredentialText([0, 1, 2, 3, 4, 5, 6])).toBe(
      'Lines 1, 2, 3, 4, 5 and 2 more send a password, so the text is not saved. Remove them first.'
    );
  });
});
