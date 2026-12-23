/**
 * The support identity block, and the one place that formats it. Its one caller is seven quick
 * clicks on the footer's version, a hidden gesture because support asks a user to fetch it. The
 * device id is why it exists: it names the install in a support conversation.
 *
 * Not `collectDiagnostics`, which is a file to attach, with logs and operations that carry
 * collection names. Every field here is a build constant, a coarse platform string or an id the app
 * generated (`system.getSupportInfo` is the matching endpoint).
 */
import { trpcClient } from '@renderer/platform/client';
import type { ToastService } from './services';
import type { ClipboardService } from './services/platform';

export interface SupportInfoDeps {
  clipboard: ClipboardService;
  toast: ToastService;
}

/**
 * Fetch, format and copy. Reports both outcomes through the toast, because a clipboard write is
 * rejected in a non-secure context and on a denied permission, and a silent failure here looks
 * exactly like a silent success.
 */
export async function copySupportInfo(deps: SupportInfoDeps): Promise<void> {
  try {
    const info = await trpcClient.system.getSupportInfo.query();
    // Labelled lines rather than JSON: this gets pasted into a chat by a person, and the device id
    // is first because it is the field the conversation is about.
    const lines = [
      `Device ID:  ${info.deviceId || '(none yet)'}`,
      `Version:    ${info.version}`,
      `Platform:   ${info.platform}`,
      `Theme:      ${info.theme ?? 'default'}`,
      `Log file:   ${info.logPath}`
    ];
    await deps.clipboard.writeText(lines.join('\n'));
    deps.toast.success('Support details copied', {
      detail: 'Device ID, version, platform, theme and log path.'
    });
  } catch (error) {
    deps.toast.error('Could not copy support details', {
      detail: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}
