import { WriteProtectionNotice } from '@renderer/features/modals/prompts/confirmModal/protectionNotice';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

/**
 * The confirm's strip: MongoDB's protected scope, and a SQL write's destructive kind with its
 * schema and its exact statement.
 */
describe('WriteProtectionNotice', () => {
  it("draws MongoDB's protected scope as before: the lock, the scope, the writes", () => {
    render(
      <WriteProtectionNotice
        protection={{
          connectionName: 'Production',
          dbName: 'shop',
          collectionName: 'orders',
          operations: ['deleteMany']
        }}
      />
    );
    const notice = screen.getByTestId('write-protection-notice');
    expect(notice).toHaveTextContent('Write-protected');
    expect(notice).toHaveTextContent('collectionorders');
    expect(notice).toHaveTextContent('deleteMany');
    expect(screen.queryByTestId('write-protection-statement')).toBeNull();
  });

  it('draws a destructive SQL write with its schema, its reasons and its statement', () => {
    render(
      <WriteProtectionNotice
        protection={{
          kind: 'destructive',
          connectionName: 'Shop',
          dbName: 'shop',
          schemaName: 'public',
          operations: ['every row (no WHERE)'],
          statement: 'DELETE FROM orders'
        }}
      />
    );
    const notice = screen.getByTestId('write-protection-notice');
    expect(notice).toHaveTextContent('Destructive write');
    expect(notice).not.toHaveTextContent('Write-protected');
    expect(notice).toHaveTextContent('schemapublic');
    expect(notice).toHaveTextContent('every row (no WHERE)');
    expect(screen.getByTestId('write-protection-statement')).toHaveTextContent(
      'DELETE FROM orders'
    );
    expect(screen.queryByTestId('write-protection-values')).toBeNull();
  });

  it('draws the values a write binds under its statement, NULL as NULL', () => {
    render(
      <WriteProtectionNotice
        protection={{
          kind: 'destructive',
          connectionName: 'Shop',
          dbName: 'shop',
          operations: ['every row (no WHERE)'],
          statement: 'DELETE FROM orders WHERE status = $1 OR note = $2',
          values: [
            { label: '$1', text: 'shipped' },
            { label: '$2', text: null }
          ]
        }}
      />
    );
    const values = screen.getByTestId('write-protection-values');
    expect(values).toHaveTextContent('$1shipped$2NULL');
    expect(screen.getByText('NULL')).toHaveAttribute('title', 'NULL');
  });
});
