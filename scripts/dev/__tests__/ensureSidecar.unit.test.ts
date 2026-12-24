import { describe, expect, it } from 'bun:test';
import { sep } from 'node:path';
import { rejection } from '@tests/helpers/rejection';
import { sidecarFile } from '../../release/build-server';
import { ensureSidecar } from '../ensure-sidecar';

describe('sidecarFile', () => {
  it('names the externalBin file of each target, with the Tauri triple', () => {
    const dir = ['src-tauri', 'binaries', ''].join(sep);
    expect(sidecarFile('win-x64').endsWith(`${dir}server-x86_64-pc-windows-msvc.exe`)).toBe(true);
    expect(sidecarFile('mac-arm64').endsWith(`${dir}server-aarch64-apple-darwin`)).toBe(true);
    expect(sidecarFile('linux-x64').endsWith(`${dir}server-x86_64-unknown-linux-gnu`)).toBe(true);
  });

  it('refuses an unknown target', () => {
    expect(() => sidecarFile('win-arm64')).toThrow('Unknown target: win-arm64');
  });
});

describe('ensureSidecar', () => {
  it('does not build when the binary exists', async () => {
    let builds = 0;
    const result = await ensureSidecar('server.exe', {
      exists: () => true,
      build: async () => {
        builds += 1;
        return 0;
      }
    });
    expect(result).toBe('present');
    expect(builds).toBe(0);
  });

  it('builds once when the binary is missing', async () => {
    const files = new Set<string>();
    let builds = 0;
    const result = await ensureSidecar('server.exe', {
      exists: (path) => files.has(path),
      build: async () => {
        builds += 1;
        files.add('server.exe');
        return 0;
      }
    });
    expect(result).toBe('built');
    expect(builds).toBe(1);
  });

  it('fails when the build fails', async () => {
    const error = await rejection(
      ensureSidecar('server.exe', { exists: () => false, build: async () => 1 })
    );
    expect(String(error)).toContain('exit code 1');
  });

  it('fails when the build exits 0 but writes no binary', async () => {
    const error = await rejection(
      ensureSidecar('server.exe', { exists: () => false, build: async () => 0 })
    );
    expect(String(error)).toContain('did not write server.exe');
  });
});
