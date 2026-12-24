/**
 * A Redis server's information window: one
 * section a readable INFO section, in the server's order, with its `key:value` rows as facts; the
 * refused and failed sections in words; the read time, Refresh and Close. ATTACH, not construct:
 * the controller is owned by the root's modal child, keyed by the id this modal was opened with.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import {
  deniedNote,
  type RedisServerInfoModalProps,
  type redisServerInfoModalController
} from '@renderer/features/modals/catalog/redisServerInfoModal/redisServerInfoModal.controller';
import { Button } from '@renderer/primitives/form/button';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { MdRefresh } from 'react-icons/md';
import { Facts, Section } from '../catalogDetails/detailsParts';

type Api = CtrlApi<typeof redisServerInfoModalController>;

const PROBLEM_TEXT = {
  password: 'Password needed.',
  error: 'The server information could not be read.',
  connection: 'The connection no longer exists.'
} as const;

/** A section's title: `server` reads Server. */
const titleOf = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

export const RedisServerInfoModal = (_props: Omit<RedisServerInfoModalProps, 'modalId'>) => {
  const api = useModalApi<Api>();
  if (api === null) return null;
  return <RedisServerInfoModalBound api={api} />;
};

function RedisServerInfoModalBound({ api }: { api: Api }) {
  const info = useValue(api.info);
  const problem = useValue(api.problem);
  const loading = useValue(api.loading);
  const refreshing = useValue(api.refreshing);
  const note = info ? deniedNote(info) : null;

  return (
    <Modal size="lg" title="Server Info" data-testid="redis-server-info-modal">
      <ModalContent>
        <ModalBreadcrumb
          segments={[{ label: api.connectionName }, { label: 'Server Info', highlight: true }]}
        />
        <div className="flex flex-col gap-4 text-xs">
          {problem && (
            <div
              role="alert"
              className="flex flex-col gap-1"
              data-testid="redis-server-info-problem"
            >
              <p className="m-0 font-medium">{PROBLEM_TEXT[problem.kind]}</p>
              <p className="m-0 text-foreground-tertiary break-words">{problem.message}</p>
              {problem.kind !== 'connection' && (
                <div>
                  <Button variant="secondary" size="sm" onClick={api.refresh}>
                    {problem.kind === 'password' ? 'Enter Password' : 'Retry'}
                  </Button>
                </div>
              )}
            </div>
          )}
          {!problem && loading && <p className="m-0 text-foreground-tertiary">Loading…</p>}
          {!problem && info && (
            <>
              {note && <p className="m-0 text-foreground-secondary">{note}</p>}
              {info.failed.map((one) => (
                <p key={one.name} className="m-0 text-foreground-secondary break-words">
                  {titleOf(one.name)} could not be read: {one.error}
                </p>
              ))}
              {info.sections.map((section) => (
                <Section
                  key={section.name}
                  title={titleOf(section.name)}
                  testId={`redis-server-info-${section.name}`}
                >
                  <Facts
                    wideLabels
                    facts={section.rows.map(([label, value]) => [
                      label,
                      <span key={label} className="font-mono break-all">
                        {value}
                      </span>
                    ])}
                  />
                  {section.cut && (
                    <p className="m-0 text-foreground-tertiary">
                      Showing the first 4 KiB of this section.
                    </p>
                  )}
                </Section>
              ))}
            </>
          )}
        </div>
      </ModalContent>
      <ModalFooter
        onCancel={api.close}
        cancelLabel="Close"
        leftContent={
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="sm"
              onClick={api.refresh}
              loading={refreshing}
              data-testid="redis-server-info-refresh"
            >
              <MdRefresh size={14} />
              Refresh
            </Button>
            {info && (
              <span className="text-xs text-foreground-tertiary">
                Read at {new Date(info.observedAt).toLocaleTimeString('en-GB')}
              </span>
            )}
          </div>
        }
      />
    </Modal>
  );
}
