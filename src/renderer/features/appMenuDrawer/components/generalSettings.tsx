/**
 * The Settings drawer's General page: about and updates, security, the preferences, and the
 * settings only MongoDB reads.
 */
import type { AppMenuDrawerController } from '@renderer/features/appMenuDrawer/appMenuDrawer.types';
import { Button } from '@renderer/primitives/form/button';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Select } from '@renderer/primitives/form/select';
import {
  DATE_DISPLAY_FORMAT_OPTIONS,
  isDateDisplayFormat
} from '@renderer/utils/dateDisplayFormat';
import {
  PREFERENCE_COPY,
  SCHEMA_SAMPLE_OPTIONS,
  SECRETS_PROTECTION_COPY
} from '@renderer/workspace/settings/preferenceCopy';
import { MdLock, MdLockOpen, MdOpenInNew, MdRateReview, MdRefresh } from 'react-icons/md';
import { RememberPasswordsRow } from '../rememberPasswordsRow';

interface SettingsSectionProps {
  controller: AppMenuDrawerController;
}

export function GeneralSettings({ controller }: SettingsSectionProps) {
  return (
    <>
      <AboutSection controller={controller} />
      <SecuritySection controller={controller} />
      <PreferencesSection controller={controller} />
      <MongodbSection controller={controller} />
    </>
  );
}

function AboutSection({ controller }: SettingsSectionProps) {
  const { version, updatesFromStore, onOpenGitHub, onOpenFeedback } = controller;
  return (
    <div className="px-3 py-2.5 border-b" style={{ borderColor: 'var(--color-border)' }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* The visual check masks this line by its test id, so a release keeps the baseline. */}
        <div
          data-testid="app-menu-version"
          className="text-10 font-mono"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          Version {version}
        </div>
      </div>
      {/* A store build has no update row: the store delivers its updates. */}
      {!updatesFromStore && <UpdateRow controller={controller} />}
      {/* The outbound links sit on their own row: at 380px a control beside its status word
          leaves no room for two more buttons. */}
      <div className="flex items-center gap-1.5 mt-1.5">
        <Button
          variant="ghost"
          size="xs"
          onClick={onOpenGitHub}
          title="Report a bug or suggest a feature"
        >
          <MdOpenInNew size={11} />
          GitHub
        </Button>
        {/* Deliberately NOT a second bug channel. GitHub above takes defects and
            requests; this takes "how is it going", which is a different question and
            lands in a different place. */}
        <Button
          variant="ghost"
          size="xs"
          onClick={onOpenFeedback}
          title="Share how Monghoul works for you, in a public discussion"
        >
          <MdRateReview size={11} />
          Leave a review
        </Button>
      </div>
    </div>
  );
}

/**
 * The update button and its finding.
 *
 * Addressable so `bun run visual:check` can mask the row. The check starts when the drawer opens and
 * the button carries its result, so a capture lands on "Check for Updates" or on "Check Again · Up
 * to date" depending on which side of the answer it falls. The row is masked rather than the entry
 * dropped: everything else in this drawer is still worth a baseline.
 */
function UpdateRow({ controller }: SettingsSectionProps) {
  const {
    updateCheckStatus,
    updateButtonLabel,
    updateStatusLabel,
    updateButtonColor,
    onCheckForUpdates,
    onInstallUpdate
  } = controller;
  // A check or an install is running. Either ends on its own, so the button waits.
  const updateBusy = updateCheckStatus === 'checking' || updateCheckStatus === 'installing';
  return (
    <div data-testid="app-menu-update-row" className="flex items-center gap-1.5 mt-2">
      <button
        type="button"
        onClick={
          updateCheckStatus === 'available' || updateCheckStatus === 'install-failed'
            ? onInstallUpdate
            : onCheckForUpdates
        }
        disabled={updateBusy || updateCheckStatus === 'managed'}
        className="inline-flex items-center gap-1 h-6 px-2 text-10 font-medium rounded-md border transition-colors"
        style={{
          backgroundColor: 'var(--color-background-secondary)',
          // The control token while it can be pressed, like the support button above.
          // Disabled, it keeps the divider token, as `Button` does.
          borderColor:
            updateBusy || updateCheckStatus === 'managed'
              ? 'var(--color-border)'
              : 'var(--color-border-control)',
          color: updateButtonColor ?? 'var(--color-foreground-secondary)',
          // 'managed' dims like a check or an install because all three are disabled,
          // but the cursor differs: those two end on their own, 'managed' never does.
          opacity: updateBusy || updateCheckStatus === 'managed' ? 0.6 : 1,
          cursor: updateBusy ? 'wait' : updateCheckStatus === 'managed' ? 'default' : 'pointer'
        }}
      >
        {updateBusy ? (
          <svg
            aria-hidden="true"
            className="animate-spin h-2.5 w-2.5 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
          >
            <circle
              style={{ opacity: 0.25 }}
              cx="12"
              cy="12"
              r="10"
              stroke="currentColor"
              strokeWidth="4"
            />
            <path
              style={{ opacity: 0.75 }}
              fill="currentColor"
              d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
            />
          </svg>
        ) : (
          <MdRefresh size={12} />
        )}
        {updateButtonLabel}
      </button>
      {/* The FINDING, beside the control rather than on it — see
        `updateStatusLabel` in the controller. It takes the button's own status
        colour, which is why that stays a colour and not a second label. */}
      {updateStatusLabel && (
        <span
          className="text-10 font-medium"
          style={{ color: updateButtonColor ?? 'var(--color-foreground-tertiary)' }}
        >
          {updateStatusLabel}
        </span>
      )}
    </div>
  );
}

/**
 * Security, read-only. There is nothing to configure: the app takes the strongest key the machine
 * offers. What the user needs is to know which one that was.
 */
function SecuritySection({ controller }: SettingsSectionProps) {
  const { secretsProtection, rememberPasswords, onRememberPasswordsChange } = controller;
  if (secretsProtection === 'unknown') return null;
  return (
    // The testid is what `monghoul.com`'s screenshot manifest clips to. A hand-measured
    // rectangle stops being true the moment the drawer's spacing moves, and this block's
    // height already changes with the copy: the four sentences are between two and four
    // lines each.
    <div data-testid="settings-security">
      <div
        className="text-10 font-mono uppercase px-3 pt-2.5 pb-1"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        Security
      </div>
      <div className="px-3 pb-2.5 pt-1">
        <div className="flex items-start gap-2">
          {secretsProtection === 'keychain' ? (
            <MdLock
              size={13}
              className="mt-0.5 shrink-0"
              style={{ color: 'var(--color-primary)' }}
            />
          ) : (
            <MdLockOpen
              size={13}
              className="mt-0.5 shrink-0"
              style={{ color: 'var(--color-warning)' }}
            />
          )}
          <div className="min-w-0">
            <div className="text-11" style={{ color: 'var(--color-foreground)' }}>
              {SECRETS_PROTECTION_COPY[secretsProtection].label}
            </div>
            <div className="text-10 mt-0.5" style={{ color: 'var(--color-foreground-secondary)' }}>
              {SECRETS_PROTECTION_COPY[secretsProtection].description}
            </div>
            {/* In the text column, so the choice lines up under the line it explains. */}
            {rememberPasswords !== null && (
              <RememberPasswordsRow
                value={rememberPasswords}
                onChange={onRememberPasswordsChange}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function PreferencesSection({ controller }: SettingsSectionProps) {
  const {
    updatesFromStore,
    telemetryEnabled,
    onToggleTelemetry,
    tipsEnabled,
    onToggleTips,
    autoUpdateEnabled,
    onToggleAutoUpdate,
    schemaSampleSize,
    onSchemaSampleSizeChange,
    dateDisplayFormat,
    onDateDisplayFormatChange
  } = controller;
  return (
    <>
      <div
        className="text-10 font-mono uppercase px-3 pt-2.5 pb-1"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        Preferences
      </div>
      <div className="px-3 pb-2.5 pt-1">
        <Checkbox
          size="sm"
          checked={telemetryEnabled}
          onChange={onToggleTelemetry}
          label={PREFERENCE_COPY.telemetry.label}
          description={PREFERENCE_COPY.telemetry.description}
        />
        <div className="mt-2.5 pt-2.5" style={{ borderTop: '1px solid var(--color-border)' }}>
          <Checkbox
            size="sm"
            checked={tipsEnabled}
            onChange={onToggleTips}
            label={PREFERENCE_COPY.tips.label}
            description={PREFERENCE_COPY.tips.description}
          />
        </div>
        {!updatesFromStore && (
          <div className="mt-2.5 pt-2.5" style={{ borderTop: '1px solid var(--color-border)' }}>
            <Checkbox
              size="sm"
              checked={autoUpdateEnabled}
              onChange={onToggleAutoUpdate}
              label={PREFERENCE_COPY.autoUpdate.label}
              description={PREFERENCE_COPY.autoUpdate.description}
            />
          </div>
        )}
        <div className="mt-2.5 pt-2.5" style={{ borderTop: '1px solid var(--color-border)' }}>
          <div
            className="flex items-center gap-2"
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            <span className="text-11">Date display format</span>
            <div className="ml-auto" style={{ width: 90 }}>
              <Select
                aria-label="Date display format"
                value={dateDisplayFormat}
                onChange={(v) => {
                  if (isDateDisplayFormat(v)) onDateDisplayFormatChange(v);
                }}
                options={DATE_DISPLAY_FORMAT_OPTIONS}
                selectSize="xs"
                disableFocusRing
              />
            </div>
          </div>
          <p
            className="text-10 mt-1.5 leading-relaxed"
            style={{ color: 'var(--color-foreground-tertiary)' }}
          >
            How dates appear in result viewers. Relative time (e.g. "2 days ago") is always shown
            alongside the absolute value.
          </p>
        </div>
        {/* The sample size serves every engine's Schema window. */}
        <div className="mt-2.5 pt-2.5" style={{ borderTop: '1px solid var(--color-border)' }}>
          <div
            className="flex items-center gap-2"
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            <span className="text-11">{PREFERENCE_COPY.schemaSampleSize.label}</span>
            <div className="ml-auto" style={{ width: 90 }}>
              <Select
                aria-label={PREFERENCE_COPY.schemaSampleSize.label}
                value={String(schemaSampleSize)}
                onChange={(v) => onSchemaSampleSizeChange(Number(v))}
                options={SCHEMA_SAMPLE_OPTIONS}
                selectSize="xs"
                disableFocusRing
              />
            </div>
          </div>
          <p
            className="text-10 mt-1.5 leading-relaxed"
            style={{ color: 'var(--color-foreground-tertiary)' }}
          >
            {PREFERENCE_COPY.schemaSampleSize.description}
          </p>
        </div>
      </div>
    </>
  );
}

/** The settings only MongoDB reads: automatic schema analysis and the scan offer. */
function MongodbSection({ controller }: SettingsSectionProps) {
  const {
    tipsEnabled,
    scanOffersEnabled,
    onToggleScanOffers,
    autoSchemaEnabled,
    onToggleAutoSchema
  } = controller;
  return (
    <>
      <div
        data-testid="settings-mongodb"
        className="text-10 font-mono uppercase px-3 pt-2.5 pb-1"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        {PREFERENCE_COPY.mongodbSection.label}
      </div>
      <div className="px-3 pb-2.5 pt-1">
        <p
          className="text-10 leading-relaxed"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          {PREFERENCE_COPY.mongodbSection.description}
        </p>
        <div className="mt-2.5">
          <Checkbox
            size="sm"
            checked={scanOffersEnabled}
            onChange={onToggleScanOffers}
            // The offer is a tip: with tips off it never shows.
            disabled={!tipsEnabled}
            label={PREFERENCE_COPY.scanOffers.label}
            description={PREFERENCE_COPY.scanOffers.description}
          />
        </div>
        <div className="mt-2.5 pt-2.5" style={{ borderTop: '1px solid var(--color-border)' }}>
          <div
            className="flex items-center gap-2"
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            <Checkbox
              size="sm"
              checked={autoSchemaEnabled}
              onChange={onToggleAutoSchema}
              label={PREFERENCE_COPY.autoSchema.label}
            />
          </div>
          <p
            className="text-10 mt-1.5 ml-[22px] leading-relaxed"
            style={{ color: 'var(--color-foreground-tertiary)' }}
          >
            {PREFERENCE_COPY.autoSchema.description}
          </p>
        </div>
      </div>
    </>
  );
}
