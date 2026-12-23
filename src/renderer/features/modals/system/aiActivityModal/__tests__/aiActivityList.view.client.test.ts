/**
 * `activityRowContext`: the connection and database an AI Activity row prints beside its title.
 *
 * The row leaves them out when the title already names them. A plain `includes` of the connection
 * name is not enough: a connection named "data" matches "databases", and the row would hide where
 * the call ran. The titles below are the forms `src/sidecar/mcp/toolInfo/toolPresenters.ts` writes.
 */
import { activityRowContext } from '@renderer/features/modals/system/aiActivityModal/aiActivityList.view';
import { describe, expect, it } from 'vitest';

const call = (label: string, connectionName?: string, dbName?: string) => ({
  type: 'tool_call' as const,
  label,
  ...(connectionName === undefined ? {} : { connectionName }),
  ...(dbName === undefined ? {} : { dbName })
});

describe('activityRowContext', () => {
  it('leaves the target out when the title ends with it', () => {
    expect(
      activityRowContext(call('Run a query on Production / analytics', 'Production', 'analytics'))
    ).toBe('');
    expect(activityRowContext(call('Open the Database Map on Production', 'Production'))).toBe('');
  });

  it('leaves the target out when the title names it mid-sentence', () => {
    expect(
      activityRowContext(
        call("Pin collection 'orders' on Production / shop to the sidebar", 'Production', 'shop')
      )
    ).toBe('');
  });

  it('leaves the target out when the title names the connection itself', () => {
    expect(activityRowContext(call("Go to connection 'Production'", 'Production'))).toBe('');
    expect(activityRowContext(call("Delete saved connection 'Production'", 'Production'))).toBe('');
  });

  it('keeps the target when the connection name is only part of a word in the title', () => {
    expect(
      activityRowContext(call('Refresh the list of databases on a connection', 'data', 'shop'))
    ).toBe('data · shop');
    expect(activityRowContext(call("Go to database 'datastore'", 'data', 'datastore'))).toBe(
      'data · datastore'
    );
  });

  it('keeps the target when the title names a longer database than the row', () => {
    expect(
      activityRowContext(call('Run a query on Production / analytics2', 'Production', 'analytics'))
    ).toBe('Production · analytics');
  });

  it('keeps the target when the title does not name it', () => {
    expect(activityRowContext(call('query_execute', 'Production', 'analytics'))).toBe(
      'Production · analytics'
    );
  });

  it('gives a connection row the client that connected', () => {
    expect(
      activityRowContext({
        type: 'session_init',
        label: 'Assistant connected',
        clientName: 'Claude'
      })
    ).toBe('Claude');
  });
});
