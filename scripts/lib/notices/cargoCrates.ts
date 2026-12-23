/**
 * Finds the Rust crates linked into the desktop shell, per release target, from
 * `cargo metadata`. It follows normal dependencies only, so build scripts and dev dependencies
 * stay out. `--all-features` adds the Mac App Store crates to the default build's.
 */
import { dirname } from 'node:path';
import { readLicenseFiles } from './npmBundle';
import type { Component } from './render';

/** The targets `release.yml` builds, with the label the notices file prints. */
export const CARGO_TARGETS: Readonly<Record<string, string>> = {
  'x86_64-pc-windows-msvc': 'windows-x64',
  'x86_64-unknown-linux-gnu': 'linux-x64',
  'aarch64-apple-darwin': 'macos-arm64',
  'x86_64-apple-darwin': 'macos-x64'
};

interface MetadataPackage {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly license: string | null;
  readonly license_file: string | null;
  readonly manifest_path: string;
}

interface MetadataNode {
  readonly id: string;
  readonly deps: readonly { pkg: string; dep_kinds: readonly { kind: string | null }[] }[];
}

export interface Metadata {
  readonly packages: readonly MetadataPackage[];
  readonly resolve: { readonly root: string; readonly nodes: readonly MetadataNode[] };
}

/** The ids of the packages the root reaches through normal dependencies, the root left out. */
export function normalClosure(metadata: Metadata): Set<string> {
  const nodes = new Map(metadata.resolve.nodes.map((n) => [n.id, n]));
  const seen = new Set<string>([metadata.resolve.root]);
  const queue = [metadata.resolve.root];
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    for (const dep of nodes.get(id)?.deps ?? []) {
      if (!dep.dep_kinds.some((k) => k.kind === null) || seen.has(dep.pkg)) continue;
      seen.add(dep.pkg);
      queue.push(dep.pkg);
    }
  }
  seen.delete(metadata.resolve.root);
  return seen;
}

async function metadataFor(tauriDir: string, target: string): Promise<Metadata> {
  const proc = Bun.spawn(
    [
      'cargo',
      'metadata',
      '--locked',
      '--format-version',
      '1',
      '--all-features',
      '--filter-platform',
      target
    ],
    { cwd: tauriDir, stdout: 'pipe', stderr: 'pipe' }
  );
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited
  ]);
  if (code !== 0) throw new Error(`cargo metadata --filter-platform ${target} failed:\n${err}`);
  return JSON.parse(out) as Metadata;
}

/** Every shipped crate, with the targets it ships on. A crate on every target lists none. */
export async function shippedCrates(tauriDir: string): Promise<Component[]> {
  const byId = new Map<string, { pkg: MetadataPackage; targets: Set<string> }>();
  for (const [target, label] of Object.entries(CARGO_TARGETS)) {
    const metadata = await metadataFor(tauriDir, target);
    const packages = new Map(metadata.packages.map((p) => [p.id, p]));
    for (const id of normalClosure(metadata)) {
      const pkg = packages.get(id);
      if (!pkg) throw new Error(`cargo metadata names ${id} but does not describe it`);
      const entry = byId.get(id) ?? { pkg, targets: new Set<string>() };
      entry.targets.add(label);
      byId.set(id, entry);
    }
  }
  const all = Object.keys(CARGO_TARGETS).length;
  return [...byId.values()].map(({ pkg, targets }) => ({
    ecosystem: 'cargo',
    name: pkg.name,
    version: pkg.version,
    license: pkg.license ?? (pkg.license_file ? `LicenseRef-file-${pkg.license_file}` : ''),
    files: readLicenseFiles(dirname(pkg.manifest_path)),
    usedIn: targets.size === all ? [] : [...targets].sort()
  }));
}
