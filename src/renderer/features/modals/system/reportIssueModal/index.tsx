/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type { reportIssueModalController } from '@renderer/features/modals/system/reportIssueModal/reportIssueModal.controller';
import { Button } from '@renderer/primitives/form/button';
import { Textarea } from '@renderer/primitives/form/textarea';
import { FormSection } from '@renderer/primitives/layout/formSection';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal, useModalSettings, useModals } from '@renderer/workspace/modals/modalSystem';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { MdCheck, MdContentCopy, MdEmail, MdFileDownload } from 'react-icons/md';

export const ReportIssueModal = () => {
  const api = useModalApi<CtrlApi<typeof reportIssueModalController>>();
  if (api === null) return null;
  return <ReportIssueModalBound api={api} />;
};

/** Split out so the signal hooks are never called conditionally. */
function ReportIssueModalBound({ api }: { api: CtrlApi<typeof reportIssueModalController> }) {
  const description = useField(api.description);
  const exporting = useValue(api.exporting);
  const exported = useValue(api.exported);
  const emailCopied = useValue(api.emailCopied);
  // This controller owns no close of its own — it has no tRPC write and takes no `modalId` — so
  // the view closes through the modal system, which is the documented fallback.
  const { closeModal } = useModals();
  const { id } = useModalSettings();

  return (
    <Modal title="Report Issue" size="md">
      <ModalContent>
        <p className="text-xs leading-relaxed text-foreground-secondary">
          Describe what happened and download a diagnostics file. The file includes app version,
          recent query logs, and server logs — no passwords or personal data.
        </p>

        {/* Description — `Textarea`'s own `label`, not `FormField`'s caption: this wraps exactly
            one control, so there IS an id to point at, and the primitive renders the real
            `<label htmlFor>` that a caption cannot. */}
        <Textarea
          id="report-issue-description"
          label="What happened? (optional)"
          value={description.value}
          onChange={(e) => description.set(e.target.value)}
          placeholder="e.g. Query execution hangs when using aggregation with $lookup..."
          rows={3}
        />

        {/*
          `FormSection`, not two numbered step cards.

          They were `FormSection`'s default variant hand-rolled — same radius, same padding, same
          secondary fill and border — with a primary-filled counter disc where the icon goes and a
          `text-xs font-medium` heading where the house micro-label goes. The
          numbers said nothing that the vertical order did not already say.
        */}
        <FormSection title="Download diagnostics" icon={MdFileDownload}>
          <Button
            onClick={api.downloadDiagnostics}
            disabled={exporting}
            loading={exporting}
            variant={exported ? 'secondary' : 'primary'}
            size="sm"
            className="w-full"
          >
            {exported ? <MdCheck size={14} /> : <MdFileDownload size={14} />}
            {exporting ? 'Collecting...' : exported ? 'Downloaded' : 'Download Diagnostics'}
          </Button>
        </FormSection>

        <FormSection title="Send to support" icon={MdEmail}>
          <div className="flex gap-2">
            <Button onClick={api.openEmail} variant="secondary" size="sm" className="flex-1">
              <MdEmail size={14} />
              Open Email
            </Button>
            <Button onClick={api.copyEmail} variant="ghost" size="sm">
              {emailCopied ? <MdCheck size={14} /> : <MdContentCopy size={14} />}
              {emailCopied ? 'Copied' : 'Copy Address'}
            </Button>
          </div>
          <p className="text-xs text-foreground-tertiary">
            Attach the downloaded file to your email
          </p>
        </FormSection>
      </ModalContent>

      {/* Nothing here is submitted, so Close is the only action — but it belongs in the footer
          where every other modal keeps its dismissal, not only on the header's ×. */}
      <ModalFooter onCancel={() => closeModal(id)} cancelLabel="Close" />
    </Modal>
  );
}
