// Stub for @tauri-apps/plugin-dialog

export async function save(_options?: Record<string, unknown>): Promise<string | null> {
  return '/Users/ada/Downloads/orders.json';
}

export async function open(_options?: Record<string, unknown>): Promise<string | string[] | null> {
  return '/Users/ada/Downloads/orders.json';
}

export async function message(
  _message: string,
  _options?: Record<string, unknown>
): Promise<void> {}

export async function ask(_message: string, _options?: Record<string, unknown>): Promise<boolean> {
  return true;
}

export async function confirm(
  _message: string,
  _options?: Record<string, unknown>
): Promise<boolean> {
  return true;
}
