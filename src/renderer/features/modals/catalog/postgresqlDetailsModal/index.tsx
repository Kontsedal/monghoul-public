/**
 * A PostgreSQL object's details. ATTACH, not construct: the controller is
 * owned by the root's modal child, keyed by the id this modal was opened with. The frame is every
 * SQL engine's (`../catalogDetails/catalogDetailsFrame.tsx`).
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type {
  PostgresqlDetailsModalProps,
  postgresqlDetailsModalController
} from '@renderer/features/modals/catalog/postgresqlDetailsModal/postgresqlDetailsModal.controller';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { CatalogDetailsFrame } from '../catalogDetails/catalogDetailsFrame';
import { DdlSection } from '../catalogDetails/ddlSection';
import { DetailsHeader, DetailsSections, RelationDefinition } from './sections';

type Api = CtrlApi<typeof postgresqlDetailsModalController>;

export const PostgresqlDetailsModal = (_props: Omit<PostgresqlDetailsModalProps, 'modalId'>) => {
  const api = useModalApi<Api>();
  if (api === null) return null;
  return <PostgresqlDetailsModalBound api={api} />;
};

function PostgresqlDetailsModalBound({ api }: { api: Api }) {
  const name = useValue(api.name);
  const described = useValue(api.description);
  const problem = useValue(api.problem);
  const { locator } = api;
  const relation = described && 'columns' in described ? described : null;

  return (
    <CatalogDetailsFrame
      api={api}
      testIdPrefix="postgresql-details"
      breadcrumb={[
        { label: api.connectionName },
        { label: locator.database },
        { label: locator.schema },
        { label: locator.name, highlight: true }
      ]}
      header={
        <DetailsHeader
          name={name}
          kind={locator.kind}
          kindLabel={api.kindLabel}
          described={problem ? null : (described ?? null)}
        />
      }
      // A relation has the Structure and Definition tabs; the other kinds one scroll.
      sections={
        described ? (
          relation ? (
            <DetailsSections described={described} />
          ) : (
            <>
              <DetailsSections described={described} />
              {api.hasDdl && <DdlSection api={api} testId="postgresql-details-ddl" />}
            </>
          )
        ) : null
      }
      definition={
        relation ? (
          <>
            <RelationDefinition described={relation} onCopy={api.copyDefinition} />
            {api.hasDdl && <DdlSection api={api} testId="postgresql-details-ddl" />}
          </>
        ) : undefined
      }
    />
  );
}
