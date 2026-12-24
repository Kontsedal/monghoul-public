/**
 * The frame of a SQL object's details window: the modal, breadcrumb, the engine's header and
 * sections, Browse's reason, a problem with Retry, and the footer's Refresh, Copy qualified name
 * and Browse; `testIdPrefix` names each part. An object with columns and a definition gets two
 * tabs, Structure (with a column search from `SEARCH_FROM` columns, held here) and Definition (the
 * whole CREATE text or query); a kind with only one has no tabs, so no tab is ever empty.
 */
import type { ReadSignal } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type {
  CatalogDetailsBrowse,
  CatalogDetailsProblem
} from '@renderer/features/modals/catalog/catalogDetails.controller';
import { Button } from '@renderer/primitives/form/button';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { ModalTabBar } from '@renderer/primitives/modal/modalTabBar';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import type React from 'react';
import { useMemo, useState } from 'react';
import { MdContentCopy, MdRefresh } from 'react-icons/md';
import { ColumnFilterContext } from './detailsParts';

/** What the frame reads of an engine's details controller. */
export interface CatalogDetailsFrameApi {
  readonly kindLabel: string;
  readonly problem: ReadSignal<CatalogDetailsProblem | null>;
  readonly loading: ReadSignal<boolean>;
  readonly refreshing: ReadSignal<boolean>;
  readonly browse: ReadSignal<CatalogDetailsBrowse | null>;
  refresh(): void;
  openBrowse(): void;
  copyName(): void;
  close(): void;
}

const PROBLEM_TEXT = {
  denied: 'The connection’s user may not read this object.',
  missing: 'This object no longer exists.',
  password: 'Password needed.',
  error: 'The details could not be read.',
  connection: 'The connection no longer exists.'
} as const;

export function CatalogDetailsFrame({
  api,
  testIdPrefix,
  breadcrumb,
  header,
  sections,
  definition
}: {
  api: CatalogDetailsFrameApi;
  testIdPrefix: string;
  breadcrumb: { label: string; highlight?: boolean }[];
  header: React.ReactNode;
  /** The engine's sections; null while the description loads or cannot be read. */
  sections: React.ReactNode;
  /** The Definition tab's content; absent for a kind with no tabs. */
  definition?: React.ReactNode;
}) {
  const [tab, setTab] = useState<'structure' | 'definition'>('structure');
  const [filter, setFilter] = useState('');
  const filterContext = useMemo(() => ({ filter, setFilter }), [filter]);
  const problem = useValue(api.problem);
  const loading = useValue(api.loading);
  const refreshing = useValue(api.refreshing);
  const browse = useValue(api.browse);
  const reasonId = `${testIdPrefix}-browse-reason`;

  return (
    <Modal size="lg" title={`${api.kindLabel} details`} data-testid={`${testIdPrefix}-modal`}>
      <ModalContent>
        <ModalBreadcrumb segments={breadcrumb} />
        <div className="flex flex-col gap-4 text-xs">
          {header}
          {browse?.state === 'unavailable' && (
            // The reason Browse is off, as text a keyboard and a screen reader reach.
            <p
              id={reasonId}
              className="m-0 text-foreground-tertiary break-words"
              data-testid={reasonId}
            >
              Browse is off: {browse.reason}
            </p>
          )}
          {problem && (
            <div
              role="alert"
              className="flex flex-col gap-1"
              data-testid={`${testIdPrefix}-problem`}
            >
              <p className="m-0 font-medium">{PROBLEM_TEXT[problem.kind]}</p>
              <p className="m-0 text-foreground-tertiary break-words">{problem.message}</p>
              {problem.kind !== 'connection' && (
                <div>
                  <Button variant="secondary" size="sm" onClick={api.refresh}>
                    Retry
                  </Button>
                </div>
              )}
            </div>
          )}
          {!problem && loading && <p className="m-0 text-foreground-tertiary">Loading…</p>}
          {!problem && sections && definition ? (
            <>
              <ModalTabBar
                ariaLabel="Details"
                tabs={[
                  { key: 'structure', label: 'Structure', testId: `${testIdPrefix}-tab-structure` },
                  {
                    key: 'definition',
                    label: 'Definition',
                    testId: `${testIdPrefix}-tab-definition`
                  }
                ]}
                activeTab={tab}
                onTabChange={(key) => setTab(key === 'definition' ? 'definition' : 'structure')}
              />
              {/* The tab's content is its panel. */}
              {tab === 'structure' ? (
                <div className="flex flex-col gap-4" role="tabpanel" aria-label="Structure">
                  <ColumnFilterContext.Provider value={filterContext}>
                    {sections}
                  </ColumnFilterContext.Provider>
                </div>
              ) : (
                <div
                  className="flex flex-col gap-4"
                  role="tabpanel"
                  aria-label="Definition"
                  data-testid={`${testIdPrefix}-definition-tab`}
                >
                  {definition}
                </div>
              )}
            </>
          ) : (
            !problem && (
              <ColumnFilterContext.Provider value={filterContext}>
                {sections}
              </ColumnFilterContext.Provider>
            )
          )}
        </div>
      </ModalContent>
      <ModalFooter
        onCancel={api.close}
        cancelLabel="Close"
        leftContent={
          <div className="flex items-center gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              onClick={api.refresh}
              loading={refreshing}
              data-testid={`${testIdPrefix}-refresh`}
            >
              <MdRefresh size={14} />
              Refresh
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={api.copyName}
              data-testid={`${testIdPrefix}-copy`}
            >
              <MdContentCopy size={14} />
              Copy qualified name
            </Button>
          </div>
        }
      >
        {browse && (
          <Button
            variant="primary"
            size="sm"
            onClick={api.openBrowse}
            disabled={browse.state !== 'available'}
            title={browse.state === 'available' ? 'Open a SELECT draft' : browse.reason}
            aria-describedby={browse.state === 'available' ? undefined : reasonId}
            data-testid={`${testIdPrefix}-browse`}
          >
            Browse
          </Button>
        )}
      </ModalFooter>
    </Modal>
  );
}
