/** The hands the menu handlers of the MongoDB rows share. `sidebar.menuActions.ts` builds them. */
import type { ProfileRecord } from '@renderer/data/queries/connections/providerProfiles';
import type { MenuModalRequest } from '../../sidebar.types';

/** What the handlers of every MongoDB row share. */
export interface MenuActionTools {
  closeMenu: () => void;
  openMenuModal: (request: MenuModalRequest) => void;
  addLoadingKey: (key: string) => void;
  removeLoadingKey: (key: string) => void;
  /** `sidebar.freshness.ts`: the one refresh the three Refresh items share with F5 and the row. */
  refreshList: (listId: string) => Promise<void>;
  /** `sidebar.catalog.ts`'s re-read of a list a write changed. */
  rereadList: (listId: string) => Promise<void>;
  findConnection: (connectionId: string) => ProfileRecord | undefined;
  connectionNameOf: (connectionId: string) => string;
  errorText: (error: unknown) => string;
}
