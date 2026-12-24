/**
 * Database Map's Export image. ATTACH, not construct: the controller is owned by the root's modal
 * child, keyed by the id this modal was opened with.
 *
 * The preview is the saved file itself, drawn as an image, so what the user sees is what the file
 * holds. PNG is drawn from the same SVG onto a canvas at the chosen scale.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type { ImageScope } from '@renderer/features/databaseMap/canvas/mapImage';
import type { FieldsMode } from '@renderer/features/databaseMap/mapModel';
import type {
  ExportMapImageModalProps,
  exportMapImageModalController,
  ImageFormat
} from '@renderer/features/modals/database/exportMapImageModal/exportMapImageModal.controller';
import { Button } from '@renderer/primitives/form/button';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormSection } from '@renderer/primitives/layout/formSection';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useMemo } from 'react';
import { MdCropFree, MdDownload, MdHub, MdImage, MdMap, MdTune, MdViewList } from 'react-icons/md';

type Api = CtrlApi<typeof exportMapImageModalController>;

export const ExportMapImageModal = (_props: Omit<ExportMapImageModalProps, 'modalId'>) => {
  const api = useModalApi<Api>();
  if (api === null) return null;
  return <ExportMapImageModalBound api={api} />;
};

/* v8 ignore start -- it draws on a canvas, which happy-dom does not have. */
/** The SVG drawn onto a canvas at `scale`, as base64 PNG. */
async function rasterize(svg: string, width: number, height: number, scale: number) {
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This window cannot draw an image');
  context.scale(scale, scale);
  context.drawImage(image, 0, 0, width, height);
  const base64 = canvas.toDataURL('image/png').split(',')[1];
  if (!base64) throw new Error('The image could not be drawn');
  return base64;
}
/* v8 ignore stop */

const FIELDS = [
  { key: 'keys' as FieldsMode, label: 'Keys' },
  { key: 'all' as FieldsMode, label: 'All fields' }
];
const FORMATS = [
  { key: 'png' as ImageFormat, label: 'PNG' },
  { key: 'svg' as ImageFormat, label: 'SVG' }
];
const SCALES = [1, 2, 3].map((s) => ({ value: String(s), label: `${s}×` }));
/** Hides a scope segment's words below 250px of the control's container, and names it in a tooltip. */
const SCOPE_LABEL = (label: string) => ({ labelClass: '@max-[250px]:hidden', description: label });

function ExportMapImageModalBound({ api }: { api: Api }) {
  const scope = useValue(api.scope);
  const fieldsMode = useValue(api.fieldsMode);
  const everyField = useValue(api.everyField);
  const types = useValue(api.types);
  const title = useValue(api.title);
  const legend = useValue(api.legend);
  const likely = useValue(api.likely);
  const findingMarks = useValue(api.findingMarks);
  const format = useValue(api.format);
  const scale = useValue(api.scale);
  const themeId = useValue(api.themeId);
  const themes = useValue(api.themes);
  const image = useValue(api.image);
  const drawing = useValue(api.drawing);
  const sizeText = useValue(api.sizeText);
  const tallest = useValue(api.tallest);
  const saving = useValue(api.saving);

  // The segments name the choice only. A collection's name has no fixed length, so it goes in the
  // hint under the control and never inside a segment, which it would push out of the card.
  // Each segment has an icon too, and its words go in a very narrow dialog (`SCOPE_LABEL`), so
  // the three always fit. The input keeps the label as its name, and the tooltip says it.
  const scopes = useMemo(
    () => [
      { key: 'whole' as ImageScope, label: 'Whole map', icon: MdMap, ...SCOPE_LABEL('Whole map') },
      {
        key: 'screen' as ImageScope,
        label: 'Current view',
        icon: MdCropFree,
        ...SCOPE_LABEL('Current view')
      },
      ...(api.selectedCollection
        ? [
            {
              key: 'neighbours' as ImageScope,
              label: 'Neighbours',
              icon: MdHub,
              ...SCOPE_LABEL('Neighbours')
            }
          ]
        : [])
    ],
    [api.selectedCollection]
  );
  const scopeHint =
    scope === 'whole'
      ? 'Every collection with a reference, with the fields chosen below.'
      : scope === 'screen'
        ? 'What the tab draws now: its fields, its open boxes, its Show choice and its narrowing.'
        : `${api.selectedCollection ?? 'The selected collection'} and the collections it references or is referenced by.`;
  const preview = useMemo(
    () => (image ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(image.svg)}` : undefined),
    [image]
  );

  return (
    <Modal
      dismissable={!saving}
      size="lg"
      title="Export Image"
      data-testid="export-map-image-modal"
    >
      <ModalContent>
        <ModalBreadcrumb
          segments={[{ label: api.connectionName }, { label: api.dbName, highlight: true }]}
        />
        <div className="flex flex-wrap gap-4">
          <div className="grow-0 basis-80 min-w-0 flex flex-col gap-3">
            <FormSection title="Contents" icon={MdViewList}>
              <FormField label="Collections">
                <div className="@container">
                  <SegmentedGroup
                    options={scopes}
                    value={scope}
                    onChange={(value) => api.scope.set(value)}
                    ariaLabel="Collections"
                    size="sm"
                    fill
                  />
                </div>
                <p
                  className="m-0 pt-1.5 text-10 leading-snug text-foreground-tertiary [overflow-wrap:anywhere]"
                  data-testid="export-map-image-scope-hint"
                >
                  {scopeHint}
                </p>
              </FormField>
              <FormField label="Fields">
                <SegmentedGroup
                  options={FIELDS}
                  value={scope === 'screen' ? api.screenFieldsMode : fieldsMode}
                  onChange={(value) => api.fieldsMode.set(value)}
                  ariaLabel="Fields"
                  disabled={scope === 'screen'}
                  size="sm"
                />
              </FormField>
              <Checkbox
                checked={everyField}
                onChange={(value) => api.everyField.set(value)}
                label="Every field, with no “more” rows"
                description={
                  tallest && tallest.fields > 9
                    ? `Boxes grow to their full height. The tallest has ${tallest.fields.toLocaleString('en-US')} fields.`
                    : undefined
                }
              />
              <Checkbox
                checked={types}
                onChange={(value) => api.types.set(value)}
                label="Types, in their colours"
              />
            </FormSection>
            <FormSection title="Include" icon={MdTune}>
              <Checkbox
                checked={title}
                onChange={(value) => api.title.set(value)}
                label="Title"
                description={api.titleText}
              />
              <Checkbox
                checked={legend}
                onChange={(value) => api.legend.set(value)}
                label="Legend"
              />
              <Checkbox
                checked={likely}
                onChange={(value) => api.likely.set(value)}
                label="Likely relationships"
              />
              <Checkbox
                checked={findingMarks}
                onChange={(value) => api.findingMarks.set(value)}
                label="Finding marks"
              />
            </FormSection>
          </div>
          <div className="grow basis-72 min-w-0 flex flex-col gap-1.5">
            <div className="flex flex-wrap justify-between gap-x-3 text-10 text-foreground-tertiary">
              <span className="font-mono uppercase">Preview</span>
              <span className="tabular-nums">{sizeText}</span>
            </div>
            <div className="h-[340px] rounded-md border border-border overflow-hidden flex items-center justify-center bg-background-secondary">
              {preview ? (
                <img src={preview} alt="" className="max-w-full max-h-full object-contain" />
              ) : (
                <span className="text-xs text-foreground-tertiary">
                  {drawing ? 'Drawing…' : 'Nothing to draw with these choices.'}
                </span>
              )}
            </div>
            <p className="text-10 leading-snug text-foreground-tertiary">
              The Mermaid diagram and the Markdown data dictionary in the Export menu carry every
              field too.
            </p>
            {/* Under the preview they change, where the column is wide enough for all three on
                one line, all 28px tall. In the left column they would wrap, and the dialog would
                be too tall for a 1280x800 window. */}
            <FormSection title="Output" icon={MdImage}>
              <div className="flex flex-wrap items-end gap-2.5">
                <FormField label="Colours" className="grow basis-44 min-w-0">
                  <Select
                    selectSize="sm"
                    options={themes.map((t) => ({ value: t.id, label: t.name }))}
                    value={themeId}
                    onChange={(value) => api.themeId.set(value)}
                  />
                </FormField>
                <FormField label="Format">
                  <SegmentedGroup
                    options={FORMATS}
                    value={format}
                    onChange={(value) => api.format.set(value)}
                    ariaLabel="Format"
                    size="sm"
                  />
                </FormField>
                {format === 'png' && (
                  <FormField label="Scale">
                    <Select
                      selectSize="sm"
                      options={SCALES}
                      value={String(scale)}
                      onChange={(value) => api.scale.set(Number(value) as 1 | 2 | 3)}
                    />
                  </FormField>
                )}
              </div>
              <p className="text-10 leading-snug text-foreground-tertiary">
                Any theme can be picked; a light one reads best in documents and slides.
              </p>
            </FormSection>
          </div>
        </div>
      </ModalContent>
      <ModalFooter onCancel={api.close} loading={saving}>
        <Button
          data-testid="export-map-image-save"
          onClick={() => void api.save(rasterize)}
          disabled={!image || saving}
          loading={saving}
          variant="primary"
          size="sm"
        >
          <MdDownload className="inline mr-1" size={14} />
          Save Image…
        </Button>
      </ModalFooter>
    </Modal>
  );
}
