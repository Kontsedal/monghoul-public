/// <reference types="vite/client" />

declare const __APP_VERSION__: string;

declare module '@fontsource-variable/ibm-plex-sans';
declare module '@fontsource-variable/jetbrains-mono';

declare module 'virtual:editor-injected-types' {
  export const EDITOR_INJECTED_TYPES: Readonly<Record<string, string>>;
}
