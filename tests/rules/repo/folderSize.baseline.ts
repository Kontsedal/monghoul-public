/**
 * The folders over the limit of 20 files when the rule came in, each with its count, and the
 * folders under `src/` named after a kind of file. `folderSize.unit.test.ts` reads both.
 *
 * Both lists only shrink. A count above its entry fails, and so does an entry the real count is
 * under. A change that splits a folder lowers its entry, or deletes it once the folder holds 20
 * files or fewer. A change that renames or empties a kind-named folder deletes its entry.
 */
export const FOLDER_FILES: Record<string, number> = {
  '.storybook/fixtures': 54,
  'src/renderer/results': 22,
  'src/shared': 23,
  'src/shared/providers/plan': 26,
  'src/shared/providers/redis': 31,
  'src/shared/providers/sql': 30,
  'tests/clientIntegration': 89
};

export const KIND_FOLDERS: readonly string[] = [
  'src/renderer/components',
  'src/renderer/features/aiActivity/components',
  'src/renderer/features/appMenuDrawer/components',
  'src/renderer/features/commandPalette/utils',
  'src/renderer/features/footer/components',
  'src/renderer/features/modals/dataTransfer/components',
  'src/renderer/features/mongodbQuery/components',
  'src/renderer/features/sidebar/components',
  'src/renderer/features/sidebar/hooks',
  'src/renderer/features/sidebar/utils',
  'src/renderer/features/themeEditor/components',
  'src/renderer/features/themeEditor/hooks',
  'src/renderer/features/userManagement/components',
  'src/renderer/hooks',
  'src/renderer/platform/services',
  'src/renderer/results/components',
  'src/renderer/results/hooks',
  'src/renderer/results/views/chartView/components',
  'src/renderer/results/views/explainView/components',
  'src/renderer/utils'
];
