/**
 * The device fingerprint the Tauri shell passes in `DEVICE_FINGERPRINT`: a hash of the OS machine
 * id (IOPlatformUUID on macOS, /etc/machine-id on Linux, MachineGuid on Windows).
 *
 * Empty when the variable is missing: the shell could not read the machine id, or the sidecar runs
 * without the shell. `TelemetryService.init` then identifies the install by the random device id
 * in the store, so a machine with no readable id never shares an identity with another.
 */
export function getDeviceFingerprint(
  env: Record<string, string | undefined> = process.env
): string {
  return env['DEVICE_FINGERPRINT'] ?? '';
}
