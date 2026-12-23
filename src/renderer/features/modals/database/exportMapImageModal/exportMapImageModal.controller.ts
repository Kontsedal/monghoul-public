/**
 * Database Map's Export image: what to draw, which fields, what to include,
 * which theme's colours, PNG at 1 to 3 times or SVG, with a preview of exactly what is saved.
 *
 * The map arrives in the props as the tab had it when the dialog opened, so the image is the map
 * the user was looking at, even if a scan moves on meanwhile. The layout module loads on demand,
 * as it does for the tab.
 *
 * PNG needs a canvas, which is the view's to own, so `save` takes the rasterizer as an argument.
 */
import { computed, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import { themesGetAllQuery } from '@renderer/data/queries/themes';
import { exportName } from '@renderer/features/databaseMap/canvas/mapExports';
import {
  buildMapImage,
  type ImageChoices,
  type ImageScope,
  type ScreenState
} from '@renderer/features/databaseMap/canvas/mapImage';
import type { layoutMap } from '@renderer/features/databaseMap/canvas/mapLayout';
import type { FieldsMode } from '@renderer/features/databaseMap/mapModel';
import type { DatabaseMap, DatabaseMapRelationship } from '@shared/databaseMap/databaseMap';
import { getBuiltInThemes } from '@shared/theme/defaults';
import type { ThemeConfig } from '@shared/theme/types';

export interface ExportMapImageModalProps {
  connectionName: string;
  dbName: string;
  map: DatabaseMap;
  /** What the map shows by default, as the tab computed it. */
  shown: DatabaseMapRelationship[];
  screen: ScreenState;
  /** From the modal system's context; a controller cannot read it itself. */
  modalId: string;
}

export type ImageFormat = 'png' | 'svg';
export type Rasterize = (
  svg: string,
  width: number,
  height: number,
  scale: number
) => Promise<string>;

/** "29 Sep 2026" in every locale: the title is part of the file. */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A light theme reads best in documents and slides, so the dialog starts on one. */
const DEFAULT_THEME = 'monghoul-light';

export const exportMapImageModalController = defineController(
  (ctx, props: ExportMapImageModalProps) => {
    const scope = signal<ImageScope>('whole');
    const fieldsMode = signal<FieldsMode>('all');
    const everyField = signal(false);
    const types = signal(true);
    const title = signal(true);
    const legend = signal(true);
    const likely = signal(true);
    const findingMarks = signal(false);
    const format = signal<ImageFormat>('png');
    const scale = signal<1 | 2 | 3>(2);
    const saving = signal(false);

    const themesSub = createQuery(ctx, themesGetAllQuery, { key: () => [] });
    const themes = computed<ThemeConfig[]>(() => {
      const custom = (themesSub.data.value ?? [])
        .filter((t) => !t.isBuiltIn && t.config && typeof t.config === 'object')
        .map((t) => ({ ...(t.config as unknown as ThemeConfig), id: t.id, name: t.name }));
      return [...getBuiltInThemes(), ...custom];
    });
    const initialTheme = getBuiltInThemes().some((t) => t.id === DEFAULT_THEME)
      ? DEFAULT_THEME
      : ctx.deps.theme.current().id;
    const themeId = signal(initialTheme);
    const theme = computed(
      () => themes.value.find((t) => t.id === themeId.value) ?? ctx.deps.theme.current()
    );

    const layoutModule = signal<{ layoutMap: typeof layoutMap } | null>(null);
    void import('@renderer/features/databaseMap/canvas/mapLayout').then((m) => layoutModule.set(m));

    const now = new Date(ctx.deps.now());
    const date = `${now.getDate()} ${MONTHS[now.getMonth()]} ${now.getFullYear()}`;
    const titleText = `${props.dbName} on ${props.connectionName} · ${date}`;

    const choices = computed<ImageChoices>(() => ({
      scope: scope.value,
      fieldsMode: fieldsMode.value,
      everyField: everyField.value,
      types: types.value,
      title: title.value,
      legend: legend.value,
      likely: likely.value,
      findingMarks: findingMarks.value
    }));

    const image = computed(() => {
      const layout = layoutModule.value?.layoutMap;
      if (!layout) return null;
      return buildMapImage({
        map: props.map,
        shown: props.shown,
        screen: props.screen,
        choices: choices.value,
        layout,
        theme: theme.value,
        title: titleText
      });
    });

    /** "1,040 × 780 px at 2×", or the SVG's own size and its bytes. */
    const sizeText = computed(() => {
      const current = image.value;
      if (!current) return '';
      if (format.value === 'svg') {
        return `${current.width.toLocaleString('en-US')} × ${current.height.toLocaleString('en-US')} · ${Math.max(1, Math.round(current.svg.length / 1024))} KB`;
      }
      const s = scale.value;
      return `${(current.width * s).toLocaleString('en-US')} × ${(current.height * s).toLocaleString('en-US')} px at ${s}×`;
    });

    /** The widest box, for the "every field" warning: "customers alone has 22 fields". */
    const tallest = computed(() => {
      const names = new Set(props.shown.flatMap((r) => [r.source.collection, r.target.collection]));
      let best: { name: string; fields: number } | null = null;
      for (const c of props.map.collections) {
        if (!names.has(c.name)) continue;
        if (!best || c.fields.length > best.fields)
          best = { name: c.name, fields: c.fields.length };
      }
      return best;
    });

    async function save(rasterize: Rasterize): Promise<void> {
      const current = image.peek();
      if (!current || saving.peek()) return;
      const kind = format.peek();
      // The write takes the dialog's grant, not its path. The host
      // dialog can fail (the sidecar refusing the grant), and that is reported too.
      let picked: { path: string; grant: string } | null;
      try {
        picked = await ctx.deps.dialog.saveFileGrant(
          kind,
          exportName(props.dbName, 'map', new Date(ctx.deps.now()))
        );
      } catch (error) {
        ctx.deps.toast.error('The image was not saved', {
          detail: errorMessage(error, 'Unknown error')
        });
        return;
      }
      if (!picked) return;
      saving.set(true);
      try {
        if (kind === 'svg') {
          await ctx.deps.trpc.system.writeFile.mutate({
            grant: picked.grant,
            content: current.svg
          });
        } else {
          const base64 = await rasterize(current.svg, current.width, current.height, scale.peek());
          await ctx.deps.trpc.system.writeBinaryFile.mutate({ grant: picked.grant, base64 });
        }
        ctx.deps.toast.success('Saved the map image');
        ctx.deps.modals.close(props.modalId);
      } catch (error) {
        ctx.deps.toast.error('The image was not saved', {
          detail: errorMessage(error, 'Unknown error')
        });
      } finally {
        saving.set(false);
      }
    }

    return {
      dbName: props.dbName,
      connectionName: props.connectionName,
      titleText,
      /** The collection "and neighbours" is about, when the tab has one selected. */
      selectedCollection: props.screen.selectedCollection ?? null,
      /** The tab's own Keys or All fields, which "Current view" draws and the Fields control shows. */
      screenFieldsMode: props.screen.fieldsMode,
      scope,
      fieldsMode,
      everyField,
      types,
      title,
      legend,
      likely,
      findingMarks,
      format,
      scale,
      themeId,
      themes,
      image,
      /** The layout module is still loading, so there is nothing drawn yet. */
      drawing: computed(() => layoutModule.value === null),
      sizeText,
      tallest,
      saving,
      save,
      close: () => ctx.deps.modals.close(props.modalId)
    };
  }
);
