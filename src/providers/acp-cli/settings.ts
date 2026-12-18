import { selectModelMetadata } from '../../core/providers/models/selectedModelMetadata';
import { getProviderConfig, getProviderSelectionInputs, setProviderConfig } from '../../core/providers/providerConfig';
import {
  type ACPProviderSettings,
  decodeACPConfig,
  getACPMigratedVisibleModelIds,
  updateACPConfig,
} from './config';

export const ACP_PROVIDER_ID = 'acp' as const;

/** Reads ACP's configuration from the settings document. */
export function getACPProviderSettings(settings: Record<string, unknown>): ACPProviderSettings {
  return decodeACPConfig(
    getProviderConfig(settings, ACP_PROVIDER_ID),
    getProviderSelectionInputs(settings, ACP_PROVIDER_ID),
  );
}

/** Writes ACP's configuration into the settings document. */
export function updateACPProviderSettings(
  settings: Record<string, unknown>,
  updates: Partial<ACPProviderSettings>,
): ACPProviderSettings {
  const config = getProviderConfig(settings, ACP_PROVIDER_ID);
  const next = updateACPConfig(config, getProviderSelectionInputs(settings, ACP_PROVIDER_ID), updates);
  setProviderConfig(settings, ACP_PROVIDER_ID, config);
  return next;
}

/** Durable projection: only selected models persist; full discovery catalogs stay runtime-only. */
export function projectACPModelSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const current = getACPProviderSettings(settings);
  const visibleModels = getACPMigratedVisibleModelIds(current);
  const selected = new Set(visibleModels);
  const selectedModelsByHost = Object.fromEntries(Object.entries(current.catalogsByHost).map(([host, catalog]) => [host, {
    ...catalog,
    defaultModelId: catalog.defaultModelId && selected.has(catalog.defaultModelId) ? catalog.defaultModelId : null,
    models: catalog.models.filter(model => selected.has(model.rawId)),
  }]));
  const config: Record<string, unknown> = {
    ...getProviderConfig(settings, ACP_PROVIDER_ID),
    modelAliases: selectModelMetadata(current.modelAliases, selected),
    preferredReasoningByModel: selectModelMetadata(current.preferredReasoningByModel, selected),
    selectedModelsByHost,
    visibleModels,
  };
  delete config.catalogsByHost;
  delete config.currentCatalog;
  return config;
}
