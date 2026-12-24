/**
 * The npm SBOM (CycloneDX 1.6) of the packages that ship, as the notices find them in the bundles;
 * `bun.lock` alone would miss renderer packages kept in `devDependencies`.
 */
import type { Component } from '../notices/render';

/** A package URL: `pkg:npm/%40scope/name@1.2.3`. */
export function npmPurl(name: string, version: string): string {
  return `pkg:npm/${name.replace(/^@/, '%40')}@${version}`;
}

/** A licence as CycloneDX takes it: an SPDX expression, or a plain name when it is not one. */
export function cycloneLicense(license: string): object[] {
  const text = license.trim();
  if (!text) return [];
  if (/^[A-Za-z0-9.+\-() ]+$/.test(text) && !/^(SEE|UNLICENSED$)/i.test(text)) {
    return [{ expression: text }];
  }
  return [{ license: { name: text } }];
}

export interface BomInput {
  version: string;
  /** A UUID of this one document. `actions/attest` refuses a CycloneDX file with no serial number. */
  uuid: string;
  timestamp: string;
  components: readonly Component[];
}

/** The fields `actions/attest` needs to take a file as CycloneDX, that `bom` does not have. */
export function missingAttestFields(bom: Record<string, unknown>): string[] {
  return ['bomFormat', 'serialNumber', 'specVersion'].filter((field) => !bom[field]);
}

/** One entry per name and version, sorted for a stable file. */
export function npmBom({ version, uuid, timestamp, components }: BomInput): object {
  const byPurl = new Map<string, { component: Component; usedIn: Set<string> }>();
  for (const component of components) {
    if (component.ecosystem !== 'npm') continue;
    const purl = npmPurl(component.name, component.version);
    const entry = byPurl.get(purl) ?? { component, usedIn: new Set<string>() };
    for (const bundle of component.usedIn) entry.usedIn.add(bundle);
    byPurl.set(purl, entry);
  }
  const entries = [...byPurl.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    serialNumber: `urn:uuid:${uuid}`,
    version: 1,
    metadata: {
      timestamp,
      tools: { components: [{ type: 'application', name: 'monghoul release-assemble' }] },
      component: {
        type: 'application',
        'bom-ref': `monghoul@${version}`,
        name: 'monghoul',
        version
      }
    },
    components: entries.map(([purl, { component, usedIn }]) => {
      const slash = component.name.startsWith('@') ? component.name.indexOf('/') : -1;
      const licenses = cycloneLicense(component.license);
      return {
        type: 'library',
        'bom-ref': purl,
        ...(slash > 0 ? { group: component.name.slice(0, slash) } : {}),
        name: slash > 0 ? component.name.slice(slash + 1) : component.name,
        version: component.version,
        purl,
        ...(licenses.length > 0 ? { licenses } : {}),
        properties: [...usedIn].sort().map((bundle) => ({ name: 'monghoul:bundle', value: bundle }))
      };
    })
  };
}
