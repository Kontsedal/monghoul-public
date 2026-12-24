import { describe, expect, it } from 'bun:test';
import type { Component } from '../../notices/render';
import { cycloneLicense, missingAttestFields, npmBom, npmPurl } from '../releaseSbom';

const npm = (name: string, version: string, license: string, usedIn: string[]): Component => ({
  ecosystem: 'npm',
  name,
  version,
  license,
  files: [],
  usedIn
});

describe('npmBom', () => {
  const bom = npmBom({
    version: '3.0.0',
    uuid: '03f192f7-fe3a-4729-b7fd-4be3b1ead41d',
    timestamp: '2026-12-20T00:00:00Z',
    components: [
      npm('react', '19.3.1', 'MIT', ['renderer']),
      npm('@trpc/server', '11.31.6', 'MIT', ['sidecar']),
      npm('@trpc/server', '11.31.6', 'MIT', ['renderer']),
      npm('no-licence', '1.0.0', '', ['sidecar']),
      { ...npm('serde', '1.0.0', 'MIT OR Apache-2.0', []), ecosystem: 'cargo' }
    ]
  }) as any;

  it('is a CycloneDX 1.6 document for the app version', () => {
    expect(bom.bomFormat).toBe('CycloneDX');
    expect(bom.specVersion).toBe('1.6');
    expect(bom.metadata.component).toMatchObject({ name: 'monghoul', version: '3.0.0' });
    expect(bom.metadata.timestamp).toBe('2026-12-20T00:00:00Z');
  });

  it('has the fields the attest action needs', () => {
    expect(bom.serialNumber).toBe('urn:uuid:03f192f7-fe3a-4729-b7fd-4be3b1ead41d');
    expect(missingAttestFields(bom)).toEqual([]);
    expect(missingAttestFields({ ...bom, serialNumber: undefined })).toEqual(['serialNumber']);
    expect(missingAttestFields({})).toEqual(['bomFormat', 'serialNumber', 'specVersion']);
  });

  it('lists each npm package once, sorted, with its bundles, and no crate', () => {
    expect(bom.components.map((c: any) => c.purl)).toEqual([
      'pkg:npm/%40trpc/server@11.31.6',
      'pkg:npm/no-licence@1.0.0',
      'pkg:npm/react@19.3.1'
    ]);
    const trpc = bom.components[0];
    expect(trpc).toMatchObject({ group: '@trpc', name: 'server', version: '11.31.6' });
    expect(trpc.properties.map((p: any) => p.value)).toEqual(['renderer', 'sidecar']);
    expect(bom.components[1].licenses).toBeUndefined();
  });
});

describe('licences and package URLs', () => {
  it('takes an SPDX expression as one, and anything else as a name', () => {
    expect(cycloneLicense('MIT')).toEqual([{ expression: 'MIT' }]);
    expect(cycloneLicense('(MIT OR Apache-2.0)')).toEqual([{ expression: '(MIT OR Apache-2.0)' }]);
    expect(cycloneLicense('SEE LICENSE IN LICENSE.md')).toEqual([
      { license: { name: 'SEE LICENSE IN LICENSE.md' } }
    ]);
    expect(cycloneLicense(' ')).toEqual([]);
  });

  it('escapes the scope sign in a package URL', () => {
    expect(npmPurl('@tauri-apps/api', '2.12.5')).toBe('pkg:npm/%40tauri-apps/api@2.12.5');
    expect(npmPurl('zod', '4.6.7')).toBe('pkg:npm/zod@4.6.7');
  });
});
