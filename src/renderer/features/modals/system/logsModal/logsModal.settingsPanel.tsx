import { InfoTip } from '@renderer/components/infoTip';
import { STORAGE_WARNING_BYTES } from '@renderer/features/modals/system/logsModal/logsModal.helpers';
import type { LogsModalController } from '@renderer/features/modals/system/logsModal/logsModal.types';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { Select } from '@renderer/primitives/form/select';
import { formatBytes } from '@renderer/utils/formatters';
import { memo } from 'react';
import { MdTune } from 'react-icons/md';

/**
 * The storage warning and the collapsible settings section of the Logs modal's filter bar:
 * how many entries the log keeps, and how much of each response it stores.
 */
export const LogsSettingsPanel = memo(function LogsSettingsPanel({
  ctrl
}: {
  ctrl: LogsModalController;
}) {
  const { options, settings } = ctrl;

  return (
    <>
      {/* Storage warning, with the way out on it: the settings strip holds both remedies. */}
      {settings.storageSize != null && settings.storageSize > STORAGE_WARNING_BYTES && (
        <AlertBox variant="warning" title="High storage usage">
          Operation logs are using {formatBytes(settings.storageSize)}. Keep fewer entries, or store
          less of each response.
          {!settings.showSettings && (
            <div className="mt-1.5">
              <Button onClick={settings.handleToggleSettings} variant="secondary" size="xs">
                <MdTune size={12} />
                Open log settings
              </Button>
            </div>
          )}
        </AlertBox>
      )}

      {settings.showSettings && (
        <div
          className="rounded-lg border p-3 flex items-center gap-4 flex-wrap"
          style={{
            backgroundColor: 'var(--color-background-secondary)',
            borderColor: 'var(--color-border)'
          }}
        >
          <div className="flex items-center gap-1.5">
            <span
              className="text-11 shrink-0"
              style={{ color: 'var(--color-foreground-tertiary)' }}
            >
              <InfoTip text="Maximum number of log entries to keep. Older entries are automatically deleted when new ones are added. Set to Unlimited to never delete.">
                Retain
              </InfoTip>
            </span>
            <Select
              options={options.retentionOptions}
              value={String(settings.retentionLimit || 500)}
              onChange={settings.handleRetentionChange}
              className="w-[100px]"
              selectSize="sm"
            />
          </div>
          <div className="w-px self-stretch" style={{ backgroundColor: 'var(--color-border)' }} />
          <div className="flex items-center gap-1.5">
            <span
              className="text-11 shrink-0"
              style={{ color: 'var(--color-foreground-tertiary)' }}
            >
              <InfoTip
                text={
                  'How query responses are stored in logs.\n\nNone — responses are not saved, only query code and metadata.\nStripped — responses are truncated (arrays to 3 items, depth to 3 levels, strings to 500 chars). Good balance of context and disk usage.\nFull — the complete response is stored up to the max size limit. Uses more disk space but preserves full query results.'
                }
              >
                Response
              </InfoTip>
            </span>
            <Select
              options={options.responseModeOptions}
              value={settings.responseConfig?.mode || 'stripped'}
              onChange={settings.handleResponseModeChange}
              className="w-[100px]"
              selectSize="sm"
            />
          </div>
          {settings.responseConfig?.mode !== 'none' && (
            <>
              <div
                className="w-px self-stretch"
                style={{ backgroundColor: 'var(--color-border)' }}
              />
              <div className="flex items-center gap-1.5">
                <span
                  className="text-11 shrink-0"
                  style={{ color: 'var(--color-foreground-tertiary)' }}
                >
                  <InfoTip text="Hard limit on stored response size per log entry. Responses exceeding this are replaced with a truncation marker. Higher values preserve more data but increase disk usage.">
                    Max size
                  </InfoTip>
                </span>
                <Select
                  options={options.responseMaxSizeOptions}
                  value={String(settings.responseConfig?.maxSizeKb || 10)}
                  onChange={settings.handleResponseMaxSizeChange}
                  className="w-[100px]"
                  selectSize="sm"
                />
              </div>
            </>
          )}
          {/* The log's size on disk, beside the two settings that change it. */}
          {settings.storageSize != null && settings.storageSize > 0 && (
            <>
              <span className="flex-1" />
              <span
                className="text-11"
                style={{ color: 'var(--color-foreground-secondary)' }}
                data-testid="logs-storage-size"
              >
                Uses {formatBytes(settings.storageSize)} on disk
              </span>
            </>
          )}
        </div>
      )}
    </>
  );
});
