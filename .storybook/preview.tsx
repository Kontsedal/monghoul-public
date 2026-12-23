// First, so every story module reads the story clock when it loads. See `clock.ts`.
import './clock';
import { definePreview } from '@storybook/react-vite';
import '@fontsource-variable/ibm-plex-sans';
import '@fontsource-variable/jetbrains-mono';
import 'simplebar-react/dist/simplebar.min.css';
import '../src/renderer/assets/main.css';
import './storybook.css';
import { withProviders } from './decorators';
import { installMonacoWorkers } from './monaco-workers';
import { themeToolbarConfig } from './theme-toolbar';

// Before any story renders: Monaco reads `MonacoEnvironment` the first time it needs a worker,
// and the app's own plugin does not reach Storybook's iframe. See `monaco-workers.ts`.
installMonacoWorkers();

// `addons: []` is not decoration. `definePreview` is generic over its addon list and infers the
// renderer's types from it, so omitting the key collapses `Addons` to `PreviewAddon<never>[]` and
// every sibling field is then checked against `never`: the decorator would have to return
// `never`, `parameters` would have to be `undefined`, and `globalTypes` would lose its shape.
export default definePreview({
  addons: [],
  // ONE decorator: two nest the wrong way round, see the note in `theme-toolbar.tsx`.
  // `withProviders` resolves the theme and renders `ThemeSync` inside the provider stack, which is
  // the only place `previewTheme` works.
  decorators: [withProviders],
  parameters: {
    controls: { matchers: { color: /(background|color)$/i, date: /date$/i } },
    layout: 'centered',
    backgrounds: { disable: true }
  },
  globalTypes: themeToolbarConfig
});
