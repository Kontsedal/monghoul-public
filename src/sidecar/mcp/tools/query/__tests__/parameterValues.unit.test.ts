import { describe, expect, it } from 'bun:test';
import { withoutParameterValues } from '@sidecar/mcp/tools/query/parameterValues';

/** A tab or a favorite as an assistant reads it: names and types, no saved value. */

describe('withoutParameterValues', () => {
  it('drops each parameter text and keeps the rest', () => {
    const tab = {
      id: 't1',
      type: 'provider-query',
      request: {
        text: 'SELECT $1',
        parameters: [
          { name: '1', typeOid: null, text: 'secret' },
          { typeOid: 23, text: null }
        ]
      }
    };
    // The text is gone, so the answer does not have the input's type.
    expect(withoutParameterValues(tab) as unknown).toEqual({
      id: 't1',
      type: 'provider-query',
      request: {
        text: 'SELECT $1',
        parameters: [{ name: '1', typeOid: null }, { typeOid: 23 }]
      }
    });
    expect(tab.request.parameters[0]?.text).toBe('secret');
  });

  it('passes anything with no request parameters as it is', () => {
    const query = { id: 'q', code: 'db.x.find()' };
    expect(withoutParameterValues(query)).toBe(query);
    expect(withoutParameterValues(null)).toBeNull();
  });
});
