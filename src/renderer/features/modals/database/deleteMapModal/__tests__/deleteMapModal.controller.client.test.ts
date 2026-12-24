import { createTestController } from '@kontsedal/olas-core/testing';
import {
  deleteMapModalController,
  keptText
} from '@renderer/features/modals/database/deleteMapModal/deleteMapModal.controller';
import { describe, expect, it, vi } from 'vitest';

function setup(deleteMap = vi.fn(async () => ({ scans: 2, relationships: 9 }))) {
  const deps = {
    trpc: { databaseMap: { deleteMap: { mutate: deleteMap } } },
    modals: { close: vi.fn() },
    toast: { success: vi.fn(), error: vi.fn() }
  };
  const c = createTestController(deleteMapModalController, {
    deps: deps as never,
    props: {
      connectionId: 'c1',
      connectionName: 'dev',
      dbName: 'shop',
      decisions: 3,
      hiddenFindings: 1,
      modalId: 'm1'
    }
  });
  return { c, deps, deleteMap };
}

describe('Delete Map', () => {
  it('says what "Keep your decisions" keeps, and nothing when there is nothing', () => {
    expect(keptText(3, 1)).toBe(
      '3 references you added, confirmed or dismissed and 1 hidden finding. The next scan uses them again.'
    );
    expect(keptText(1, 0)).toBe(
      '1 reference you added, confirmed or dismissed. The next scan uses them again.'
    );
    expect(keptText(0, 2)).toBe('2 hidden findings. The next scan uses them again.');
    expect(keptText(0, 0)).toBe('');
  });

  it('keeps the decisions unless the box is cleared, then closes and says so', async () => {
    const { c, deps, deleteMap } = setup();
    expect(c.api.keepDecisions.value).toBe(true);
    c.api.keepDecisions.set(false);
    await c.api.submit();
    expect(deleteMap).toHaveBeenCalledWith({
      connectionId: 'c1',
      dbName: 'shop',
      keepDecisions: false
    });
    expect(deps.modals.close).toHaveBeenCalledWith('m1');
    expect(deps.toast.success).toHaveBeenCalledWith('The map of shop is deleted');
    c.dispose();
  });

  it('stays open and names the error when the sidecar refuses', async () => {
    const { c, deps } = setup(
      vi.fn(async () => {
        throw new Error('A scan of this database is running. Stop it, then delete the map.');
      })
    );
    await c.api.submit();
    expect(deps.modals.close).not.toHaveBeenCalled();
    expect(deps.toast.error).toHaveBeenCalledWith('The map was not deleted', {
      detail: 'A scan of this database is running. Stop it, then delete the map.'
    });
    expect(c.api.deleting.value).toBe(false);
    c.dispose();
  });
});
