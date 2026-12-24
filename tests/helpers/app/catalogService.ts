import { OperationsModel } from '@sidecar/operations/operationsModel';
import { broadcastEvent } from '@sidecar/platform/eventBus';
import { ProviderCatalogService } from '@sidecar/providers/catalog/providerCatalogService';
import type { MongoCatalogModel } from '@sidecar/providers/mongodb/catalog/mongoCatalogModel';
import { CatalogClients } from '@sidecar/providers/mongodb/client/catalogClients';
import type { ClientFactory } from '@sidecar/providers/mongodb/client/mongoClientFactory';

/**
 * A catalog service for a suite that builds its own models, as the runtime builds one: its own
 * catalog clients, a fresh operations model, no revision floor.
 */
export function catalogServiceFor(
  catalogModel: MongoCatalogModel,
  clientFactory: ClientFactory,
  operationsModel = new OperationsModel()
): ProviderCatalogService {
  return new ProviderCatalogService({
    catalogModel,
    operationsModel,
    catalogClients: new CatalogClients(clientFactory),
    assertCurrent: () => {},
    broadcast: broadcastEvent
  });
}
