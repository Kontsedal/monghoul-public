/**
 * The report-issue modal, two-file shape (see `renamePanelModal.controller.ts`). No tRPC write: it
 * collects diagnostics, writes the clipboard and keeps two "did it" flags that reset on a timer,
 * all through `ctx.deps`. Both async operations are awaited and every outcome reported:
 * `diagnostics.download()` can be cancelled or fail (hence `DiagnosticsDownloadOutcome`), and the
 * clipboard write is refused in a non-secure context or without permission.
 */
import { createField, defineController, signal } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';

const SUPPORT_EMAIL = 'kontsedalbohdan@gmail.com';
/** How long the button stays in its "done" state. */
const EXPORTED_RESET_MS = 4000;
const EMAIL_COPIED_RESET_MS = 3000;

export const reportIssueModalController = defineController((ctx) => {
  const description = createField<string>(ctx, '');
  const exporting = signal(false);
  const exported = signal(false);
  const emailCopied = signal(false);

  // Cleared on dispose so a signal is never written after the modal is gone.
  let exportedTimer: ReturnType<typeof setTimeout> | undefined;
  let emailCopiedTimer: ReturnType<typeof setTimeout> | undefined;

  ctx.onDispose(() => {
    if (exportedTimer !== undefined) clearTimeout(exportedTimer);
    if (emailCopiedTimer !== undefined) clearTimeout(emailCopiedTimer);
  });

  async function downloadDiagnostics(): Promise<void> {
    exporting.set(true);
    try {
      const bundle = await ctx.deps.diagnostics.collect({
        description: description.value.trim() || undefined
      });
      const outcome = await ctx.deps.diagnostics.download(bundle, 'monghoul-report');
      // The user dismissed the save dialog. Nothing was written, so nothing is
      // claimed — and the button stays in its untouched state.
      if (outcome === 'cancelled') return;
      exported.set(true);
      ctx.deps.toast.success('Diagnostics downloaded');
      exportedTimer = setTimeout(() => exported.set(false), EXPORTED_RESET_MS);
    } catch (error) {
      ctx.deps.toast.error('Failed to export diagnostics', {
        detail: errorMessage(error, 'Unknown error')
      });
    } finally {
      exporting.set(false);
    }
  }

  async function copyEmail(): Promise<void> {
    try {
      await ctx.deps.clipboard.writeText(SUPPORT_EMAIL);
    } catch {
      ctx.deps.toast.error(`Failed to copy the email address. It is ${SUPPORT_EMAIL}.`);
      return;
    }
    emailCopied.set(true);
    ctx.deps.toast.success('Email copied');
    emailCopiedTimer = setTimeout(() => emailCopied.set(false), EMAIL_COPIED_RESET_MS);
  }

  function openEmail(): void {
    ctx.deps.diagnostics.openReportEmail(description.value.trim() || undefined);
  }

  return {
    description,
    exporting,
    exported,
    emailCopied,
    downloadDiagnostics,
    copyEmail,
    openEmail
  };
});
