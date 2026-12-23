import { describe, expect, it } from 'bun:test';
import { getDeviceFingerprint } from '@sidecar/telemetry/deviceFingerprint';

describe('getDeviceFingerprint', () => {
  it("passes on the shell's fingerprint unchanged", () => {
    expect(getDeviceFingerprint({ DEVICE_FINGERPRINT: '0123456789abcdef0123456789abcdef' })).toBe(
      '0123456789abcdef0123456789abcdef'
    );
  });

  it('is empty with no fingerprint from the shell, so telemetry takes the random device id', () => {
    // A hash of the host name, the CPU and the memory would be the same on two alike machines,
    // and it would identify a machine by its hardware where the shell found nothing to read.
    expect(getDeviceFingerprint({})).toBe('');
  });
});
