import { createConfigCatalogStore, ProviderModelCatalogController } from '../../../core/providers/models/ProviderModelCatalog';
import type { ProviderRuntimeHost } from '../../../core/providers/ProviderRuntimeHost';
import { decodeACPConfig, getOrderedACPVisibleModelIds, updateACPConfig } from '../config';
import { getEffectiveACPModels } from '../models';
import type { ACPModelCatalog } from './ACPModelCatalog';

export function createACPModels(
  host: ProviderRuntimeHost,
  catalog: Pick<ACPModelCatalog, 'observeCatalog' | 'refresh'>,
): ProviderModelCatalogController {
  return new ProviderModelCatalogController({
    providerName: 'ACP',
    store: createConfigCatalogStore(host, {
      update: updateACPConfig,
      read: (config, selection) => {
        const current = decodeACPConfig(config, selection);
        return {
          aliases: current.modelAliases,
          enabled: current.enabled,
          models: getEffectiveACPModels(current.currentCatalog?.models ?? []).map(model => ({
            ...(model.description ? { description: model.description } : {}),
            id: model.rawId,
            name: model.displayName,
          })),
          selectedIds: getOrderedACPVisibleModelIds(current),
        };
      },
    }),
    discover: signal => catalog.refresh(signal),
    observeChanges: observer => catalog.observeCatalog(observer),
  });
}
