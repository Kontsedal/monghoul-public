/**
 * Bun compatibility shim for the BSON driver. The static initializer of `bson`'s `ObjectId`
 * calls `process.getBuiltinModule('v8').startupSnapshot.isBuildingSnapshot?.()`, and older Bun defines
 * that method but throws `ERR_NOT_IMPLEMENTED`, which crashed the sidecar on importing `mongodb`.
 * Bun 1.4.0 implements it, and `bson` 7.3.4 catches the error, so this is inert on the pinned
 * versions and kept against a downgrade of either.
 *
 * It must load before any `mongodb` or `bson` import: it is the first import in `src/sidecar/index.ts`
 * and the first `[test] preload` in `bunfig.toml`. It patches only when the method throws, and
 * returns `false`: Bun never runs inside a V8 startup snapshot.
 */

// `process.getBuiltinModule` is the exact accessor bson uses; patch the same
// singleton it reads from. It is not in the ambient types, so reach it via a cast.
const getBuiltinModule = (process as unknown as { getBuiltinModule?: (id: string) => unknown })
  .getBuiltinModule;

const startupSnapshot = (
  getBuiltinModule?.('v8') as
    | { startupSnapshot?: { isBuildingSnapshot?: () => boolean } }
    | undefined
)?.startupSnapshot;

if (startupSnapshot && typeof startupSnapshot.isBuildingSnapshot === 'function') {
  try {
    startupSnapshot.isBuildingSnapshot();
  } catch {
    startupSnapshot.isBuildingSnapshot = () => false;
  }
}
