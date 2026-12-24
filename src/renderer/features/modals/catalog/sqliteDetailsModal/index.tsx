/**
 * A SQLite object's details. ATTACH, not construct: the
 * controller is owned by the root's modal child, keyed by the id this modal was opened with. The
 * frame is every SQL engine's (`../catalogDetails/catalogDetailsFrame.tsx`).
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type {
  SqliteDetailsModalProps,
  sqliteDetailsModalController
} from '@renderer/features/modals/catalog/sqliteDetailsModal/sqliteDetailsModal.controller';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { CatalogDetailsFrame } from '../catalogDetails/catalogDetailsFrame';
import {
  hasSqliteTabs,
  SqliteDefinition,
  SqliteDetailsHeader,
  SqliteDetailsSections
} from './sections';

type Api = CtrlApi<typeof sqliteDetailsModalController>;

export const SqliteDetailsModal = (_props: Omit<SqliteDetailsModalProps, 'modalId'>) => {
  const api = useModalApi<Api>();
  if (api === null) return null;
  return <SqliteDetailsModalBound api={api} />;
};

function SqliteDetailsModalBound({ api }: { api: Api }) {
  const name = useValue(api.name);
  const described = useValue(api.description);
  const problem = useValue(api.problem);
  const { locator } = api;

  return (
    <CatalogDetailsFrame
      api={api}
      testIdPrefix="sqlite-details"
      breadcrumb={[{ label: api.connectionName }, { label: locator.name, highlight: true }]}
      header={
        <SqliteDetailsHeader
          name={name}
          kind={locator.kind}
          kindLabel={api.kindLabel}
          described={problem ? null : (described ?? null)}
        />
      }
      sections={described ? <SqliteDetailsSections described={described} /> : null}
      // A table or a view has the Structure and Definition tabs.
      definition={
        described && hasSqliteTabs(described) ? (
          <SqliteDefinition described={described} onCopy={api.copyDefinition} />
        ) : undefined
      }
    />
  );
}
