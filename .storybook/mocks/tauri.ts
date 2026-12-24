// Stub for @tauri-apps/api/window and @tauri-apps/api/webviewWindow

export class WebviewWindow {
  /**
   * The label is kept rather than discarded — an empty constructor is a `noUselessConstructor`
   * finding, and a stub that remembers what it was asked for is more use to a story than one that
   * throws the argument away.
   */
  readonly label: string;

  constructor(label: string, _options?: Record<string, unknown>) {
    this.label = label;
  }

  static async getByLabel(_label: string) {
    return null;
  }

  async close() {}
}

export function getCurrent() {
  return {
    label: 'main',
    close: async () => {},
    minimize: async () => {},
    maximize: async () => {},
    unmaximize: async () => {},
    toggleMaximize: async () => {},
    isMaximized: async () => false,
    isFullscreen: async () => false,
    setSize: async () => {},
    setPosition: async () => {},
    onResized: async () => () => {},
    onMoved: async () => () => {},
    onCloseRequested: async () => () => {}
  };
}

// The fields are written out rather than declared as constructor parameter properties:
// `erasableSyntaxOnly` forbids the shorthand, because it is the one TS construct that EMITS code
// rather than being erased.
export class LogicalSize {
  width: number;
  height: number;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
}

export class LogicalPosition {
  x: number;
  y: number;

  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
}

export function getCurrentWindow() {
  return getCurrent();
}
