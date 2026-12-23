import { useValue } from '@kontsedal/olas-react';
import {
  type RunProfile,
  type RunProfileState,
  runProfileItems
} from '@renderer/features/sqlQuery/plan/providerQuery.runProfile';
import { Button } from '@renderer/primitives/form/button';
import { FindingMark } from '@renderer/results/views/explainView/components/planFindingsStrip';
import type { ClickhouseQueryLogProfile } from '@shared/providers/clickhouse/clickhouseQueryLog';
import { clickhouseProfileFindings } from '@shared/providers/plan/planFindings.clickhouse';
import type { ReactNode } from 'react';
import { MdClose } from 'react-icons/md';

/*
 * The profile of a ClickHouse read's run: a "Last run" button in
 * the result header and a section over the result, off by default. The sidecar reads the
 * server's `system.query_log` for the tab's last run only, so the action sits on a read's result:
 * after Explain the tab holds the EXPLAIN, and its read is gone.
 */

/** The header's button: it opens and closes the section. */
export function RunProfileButton({ profile }: { profile: RunProfile }) {
  const available = useValue(profile.available);
  const open = useValue(profile.open);
  if (!available) return null;
  return (
    <Button
      variant="ghost"
      size="2xs"
      onClick={profile.toggle}
      aria-expanded={open}
      title="What the server's query log says this run read, returned and used"
      data-testid="run-profile-toggle"
    >
      Last run
    </Button>
  );
}

/** The words of a state that is no profile. */
function StateLine({ text }: { text: string }) {
  return (
    <p className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
      {text}
    </p>
  );
}

/**
 * The findings of a run's profile above its numbers: what it read against what it
 * returned, what wrote to disk, and the distributed note. Each says its fact in its text.
 */
function ProfileFindings({ profile }: { profile: ClickhouseQueryLogProfile }) {
  const findings = clickhouseProfileFindings(profile);
  if (findings.length === 0) return null;
  return (
    <ul aria-label="Findings of the last run" className="flex flex-col gap-1">
      {findings.map((finding) => (
        <li key={finding.ruleId + finding.title} className="flex items-start gap-1.5 min-w-0">
          <FindingMark type={finding.type} />
          <span className="text-11 min-w-0">
            <span className="font-semibold" style={{ color: 'var(--color-foreground)' }}>
              {finding.title}.
            </span>{' '}
            <span style={{ color: 'var(--color-foreground-secondary)' }}>{finding.text}</span>
            {finding.actions.map((action) => (
              <span key={action.label} style={{ color: 'var(--color-foreground-secondary)' }}>
                {' '}
                {action.label}.
              </span>
            ))}
          </span>
        </li>
      ))}
    </ul>
  );
}

function ProfileBody({ state, onLoad }: { state: RunProfileState; onLoad: () => void }) {
  switch (state.state) {
    case 'idle':
    case 'loading':
      return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button
            variant="secondary"
            size="xs"
            onClick={onLoad}
            loading={state.state === 'loading'}
            data-testid="run-profile-load"
          >
            Load the profile of the last run
          </Button>
          <span className="text-11" style={{ color: 'var(--color-foreground-tertiary)' }}>
            Reads the server's query log. The query does not run again.
          </span>
        </div>
      );
    case 'pending':
    case 'failed':
      return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <StateLine text={state.text} />
          <Button variant="secondary" size="xs" onClick={onLoad} data-testid="run-profile-retry">
            Retry
          </Button>
        </div>
      );
    case 'no-access':
    case 'unavailable':
      return <StateLine text={state.text} />;
    case 'found': {
      const { profile } = state;
      return (
        <div className="flex flex-col gap-1.5">
          <ProfileFindings profile={profile} />
          <dl className="flex flex-wrap gap-x-4 gap-y-1" aria-label="Profile of the last run">
            {runProfileItems(profile).map((item) => (
              <div key={item.label} className="flex items-baseline gap-1.5 min-w-0">
                <dt
                  className="text-10 font-mono shrink-0"
                  style={{ color: 'var(--color-foreground-tertiary)' }}
                >
                  {item.label}
                </dt>
                <dd
                  className="text-11 font-mono tabular-nums min-w-0 break-words"
                  style={{ color: 'var(--color-foreground)' }}
                >
                  {item.value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      );
    }
  }
}

/** The section over a ClickHouse read's result, when the user opened it. */
function RunProfileSection({ profile }: { profile: RunProfile }) {
  const state = useValue(profile.profile);
  return (
    <section
      aria-label="Last run"
      className="shrink-0 max-h-[45%] overflow-auto border-b px-3 py-2 flex flex-col gap-1.5"
      style={{
        borderColor: 'var(--color-border)',
        backgroundColor: 'var(--color-background-secondary)'
      }}
      data-testid="run-profile"
    >
      <div className="flex items-center gap-2">
        <h3 className="text-11 font-semibold" style={{ color: 'var(--color-foreground)' }}>
          Last run
        </h3>
        <span className="text-11 min-w-0" style={{ color: 'var(--color-foreground-tertiary)' }}>
          from system.query_log
        </span>
        <Button
          variant="ghost"
          size="2xs"
          className="ml-auto"
          onClick={profile.close}
          aria-label="Close the profile"
        >
          <MdClose size={12} aria-hidden />
        </Button>
      </div>
      <ProfileBody state={state} onLoad={() => void profile.load()} />
    </section>
  );
}

/** The result's content with the profile section above it while it is open. */
export function RunProfileFrame({
  profile,
  children
}: {
  profile: RunProfile;
  children: ReactNode;
}) {
  const available = useValue(profile.available);
  const open = useValue(profile.open);
  if (!available) return <>{children}</>;
  // The same box with the section closed, so opening it does not mount the grid again.
  return (
    <div className="flex flex-col h-full">
      {open && <RunProfileSection profile={profile} />}
      <div className="flex-1 min-h-0">{children}</div>
    </div>
  );
}
