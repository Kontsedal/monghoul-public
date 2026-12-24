/**
 * A ClickHouse object's details. ATTACH, not construct: the
 * controller is owned by the root's modal child, keyed by the id this modal was opened with. The
 * frame is every SQL engine's (`../catalogDetails/catalogDetailsFrame.tsx`).
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type {
  ClickhouseDetailsModalProps,
  clickhouseDetailsModalController
} from '@renderer/features/modals/catalog/clickhouseDetailsModal/clickhouseDetailsModal.controller';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { CatalogDetailsFrame } from '../catalogDetails/catalogDetailsFrame';
import {
  ClickhouseDefinition,
  ClickhouseDetailsHeader,
  ClickhouseDetailsSections
} from './sections';

type Api = CtrlApi<typeof clickhouseDetailsModalController>;

export const ClickhouseDetailsModal = (_props: Omit<ClickhouseDetailsModalProps, 'modalId'>) => {
  const api = useModalApi<Api>();
  if (api === null) return null;
  return <ClickhouseDetailsModalBound api={api} />;
};

function ClickhouseDetailsModalBound({ api }: { api: Api }) {
  const name = useValue(api.name);
  const described = useValue(api.description);
  const problem = useValue(api.problem);
  const { locator } = api;

  return (
    <CatalogDetailsFrame
      api={api}
      testIdPrefix="clickhouse-details"
      breadcrumb={[
        { label: api.connectionName },
        { label: locator.database },
        { label: locator.name, highlight: true }
      ]}
      header={
        <ClickhouseDetailsHeader
          name={name}
          kind={locator.kind}
          kindLabel={api.kindLabel}
          described={problem ? null : (described ?? null)}
        />
      }
      sections={described ? <ClickhouseDetailsSections described={described} /> : null}
      // Every ClickHouse object has columns and a definition: the two tabs.
      definition={
        described ? (
          <ClickhouseDefinition described={described} onCopy={api.copyDefinition} />
        ) : undefined
      }
    />
  );
}
