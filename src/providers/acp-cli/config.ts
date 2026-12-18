import { getInstallationKey } from '@/core/device/InstallationKey';
import {
  decodeInstallationSettings,
  type InstallationSettings,
  selectInstallationSettings,
  type StoredInstallationSettings,
  updateInstallationSettings,
} from '@/core/providers/settings/InstallationSettings';
import { isRecord, trimmedString } from '@/utils/plainData';

import { replaceProviderConfig } from '../../core/providers/providerConfig';
import type { ProviderSelectionInputs } from '../../core/providers/ProviderRuntimeHost';
import { normalizeHostnameStringMap } from '../../core/providers/settings/HostnameStringMap';
import type { HostnameCLIPaths } from '../../core/types/settings';
import {
  ACP_DEFAULT_MODEL_RAW_ID,
  type ACPModel,
  decodeACPModelId,
  normalizeACPModels,
} from './models';

export const DEFAULT_ACP_CLI_BINARY = 'kiro-cli';
export const DEFAULT_ACP_CLI_ARGS = 'acp';

export interface ACPCatalogSnapshot {
  defaultModelId: string | null;
  models: ACPModel[];
  refreshedAt: number;
}

export interface PersistedACPProviderSettings extends StoredInstallationSettings {
  catalogsByHost: Record<string, ACPCatalogSnapshot>;
  cliArgsByHost: Record<string, string>;
  cliPathsByHost: HostnameCLIPaths;
  enabled: boolean;
  environmentHash: string;
  environmentVariables: string;
  modelAliases: Record<string, string>;
  preferredReasoningByModel: Record<string, string>;
  visibleModels: string[] | null;
}

export interface ACPProviderSettings extends PersistedACPProviderSettings, InstallationSettings {
  currentCatalog: ACPCatalogSnapshot | null;
}

export const DEFAULT_ACP_PROVIDER_SETTINGS: Readonly<PersistedACPProviderSettings> = Object.freeze({
  catalogsByHost: {},
  cliArgsByHost: {},
  cliPathsByHost: {},
  enabled: false,
  environmentHash: '',
  environmentVariables: '',
  installationMethodsByHost: {},
  modelAliases: {},
  preferredReasoningByModel: {},
  visibleModels: [ACP_DEFAULT_MODEL_RAW_ID],
  wslDistroOverridesByHost: {},
});

/** Preserves explicit empty-string overrides (`''`) so binaries requiring no subcommand work. */
export function normalizeHostnameArgsMap(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const normalized: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(value)) {
    if (typeof rawValue !== 'string') continue;
    const key = rawKey.trim();
    if (!key) continue;
    Object.defineProperty(normalized, key, {
      configurable: true,
      enumerable: true,
      value: rawValue.trim(),
      writable: true,
    });
  }
  return normalized;
}

export function resolveACPCLIArgsText(
  settings: Pick<ACPProviderSettings, 'cliArgsByHost'>,
  hostKey = getInstallationKey(),
): string {
  return Object.hasOwn(settings.cliArgsByHost, hostKey)
    ? settings.cliArgsByHost[hostKey]
    : DEFAULT_ACP_CLI_ARGS;
}

/** Explicit selection order wins; an unset selection shows the catalog with its default first. */
export function getOrderedACPVisibleModelIds(settings: ACPProviderSettings): string[] {
  if (settings.visibleModels !== null) return [...settings.visibleModels];
  const models = settings.currentCatalog?.models ?? [];
  const defaultModelId = settings.currentCatalog?.defaultModelId;
  const ids = defaultModelId && models.some(model => model.rawId === defaultModelId)
    ? [defaultModelId, ...models.filter(model => model.rawId !== defaultModelId).map(model => model.rawId)]
    : models.map(model => model.rawId);
  return ids.includes(ACP_DEFAULT_MODEL_RAW_ID) ? ids : [ACP_DEFAULT_MODEL_RAW_ID, ...ids];
}

export function getACPMigratedVisibleModelIds(current: ACPProviderSettings): string[] {
  return current.visibleModels ?? [...new Set([
    ...getOrderedACPVisibleModelIds(current),
    ...Object.values(current.catalogsByHost).flatMap(catalog => catalog.models.map(model => model.rawId)),
  ])];
}

export function decodeACPConfig(
  config: Readonly<Record<string, unknown>>,
  selection: Pick<ProviderSelectionInputs, 'referencedModelIds'>,
): ACPProviderSettings {
  const catalogsByHost = normalizeCatalogsByHost(config.catalogsByHost ?? config.selectedModelsByHost);
  const currentCatalog = catalogsByHost[getInstallationKey()] ?? null;
  const visibleModels = normalizeVisibleModels(config.visibleModels);
  const allowed = collectAllowedModelIds(currentCatalog, visibleModels, selection);
  const installation = decodeInstallationSettings(config);
  return {
    ...installation,
    ...selectInstallationSettings(installation, getInstallationKey()),
    catalogsByHost,
    cliArgsByHost: normalizeHostnameArgsMap(config.cliArgsByHost),
    cliPathsByHost: normalizeHostnameStringMap(config.cliPathsByHost),
    currentCatalog,
    enabled: typeof config.enabled === 'boolean' ? config.enabled : DEFAULT_ACP_PROVIDER_SETTINGS.enabled,
    environmentHash: trimmedString(config.environmentHash),
    environmentVariables: typeof config.environmentVariables === 'string' ? config.environmentVariables : '',
    modelAliases: normalizeModelStringMap(config.modelAliases, allowed),
    preferredReasoningByModel: normalizeModelStringMap(config.preferredReasoningByModel, allowed),
    visibleModels,
  };
}

/** Applies updates to a stored configuration in place. */
export function updateACPConfig(
  config: Record<string, unknown>,
  selection: Pick<ProviderSelectionInputs, 'referencedModelIds'>,
  updates: Partial<ACPProviderSettings>,
): ACPProviderSettings {
  const current = decodeACPConfig(config, selection);
  const hostKey = getInstallationKey();
  const cliArgsByHost = updates.cliArgsByHost !== undefined
    ? normalizeHostnameArgsMap(updates.cliArgsByHost)
    : { ...current.cliArgsByHost };
  const cliPathsByHost = updates.cliPathsByHost !== undefined
    ? normalizeHostnameStringMap(updates.cliPathsByHost)
    : { ...current.cliPathsByHost };
  const catalogsByHost = updates.catalogsByHost !== undefined
    ? normalizeCatalogsByHost(updates.catalogsByHost)
    : { ...current.catalogsByHost };
  const currentCatalog = catalogsByHost[hostKey] ?? null;
  const visibleModels = updates.visibleModels !== undefined
    ? normalizeVisibleModels(updates.visibleModels)
    : current.visibleModels;
  const allowed = collectAllowedModelIds(currentCatalog, visibleModels, selection);
  const installation = updateInstallationSettings(current, updates, hostKey);
  const next: PersistedACPProviderSettings = {
    catalogsByHost,
    cliArgsByHost,
    cliPathsByHost,
    enabled: updates.enabled ?? current.enabled,
    environmentHash: updates.environmentHash !== undefined
      ? trimmedString(updates.environmentHash)
      : current.environmentHash,
    environmentVariables: updates.environmentVariables ?? current.environmentVariables,
    installationMethodsByHost: installation.installationMethodsByHost,
    modelAliases: normalizeModelStringMap(updates.modelAliases ?? current.modelAliases, allowed),
    preferredReasoningByModel: normalizeModelStringMap(
      updates.preferredReasoningByModel ?? current.preferredReasoningByModel,
      allowed,
    ),
    visibleModels,
    wslDistroOverridesByHost: installation.wslDistroOverridesByHost,
  };
  replaceProviderConfig(config, next as unknown as Record<string, unknown>);
  return { ...next, ...selectInstallationSettings(next, hostKey), currentCatalog };
}

export function normalizeACPCatalogSnapshot(value: unknown): ACPCatalogSnapshot | null {
  if (!isRecord(value)) return null;
  return {
    defaultModelId: normalizeRawModelId(value.defaultModelId),
    models: normalizeACPModels(value.models),
    refreshedAt: typeof value.refreshedAt === 'number' && Number.isFinite(value.refreshedAt) && value.refreshedAt >= 0
      ? Math.floor(value.refreshedAt)
      : 0,
  };
}

function normalizeCatalogsByHost(value: unknown): Record<string, ACPCatalogSnapshot> {
  if (!isRecord(value)) return {};
  const catalogs: Record<string, ACPCatalogSnapshot> = {};
  for (const [hostKey, snapshot] of Object.entries(value)) {
    const key = hostKey.trim();
    const normalized = normalizeACPCatalogSnapshot(snapshot);
    if (key && normalized) {
      Object.defineProperty(catalogs, key, { value: normalized, enumerable: true, writable: true, configurable: true });
    }
  }
  return catalogs;
}

function normalizeVisibleModels(value: unknown): string[] {
  if (!Array.isArray(value)) return [ACP_DEFAULT_MODEL_RAW_ID];
  const ids: string[] = [];
  for (const entry of value) {
    const rawId = normalizeRawModelId(entry);
    if (rawId && !ids.includes(rawId)) ids.push(rawId);
  }
  return ids;
}

function collectAllowedModelIds(
  catalog: ACPCatalogSnapshot | null,
  visibleModels: readonly string[] | null,
  selection: Pick<ProviderSelectionInputs, 'referencedModelIds'>,
): Set<string> | null {
  const catalogModels = catalog?.models ?? [];
  if (catalogModels.length === 0) return null;
  const allowed = new Set(catalogModels.map(model => model.rawId));
  allowed.add(ACP_DEFAULT_MODEL_RAW_ID);
  for (const id of visibleModels ?? []) allowed.add(id);
  for (const id of selection.referencedModelIds) {
    const rawId = decodeACPModelId(id);
    if (rawId) allowed.add(rawId);
  }
  return allowed;
}

function normalizeModelStringMap(value: unknown, allowed: ReadonlySet<string> | null): Record<string, string> {
  if (!isRecord(value)) return {};
  const normalized: Record<string, string> = {};
  for (const [modelId, entry] of Object.entries(value)) {
    const rawId = normalizeRawModelId(modelId);
    const text = trimmedString(entry);
    if (!rawId || !text || (allowed && !allowed.has(rawId))) continue;
    Object.defineProperty(normalized, rawId, { value: text, enumerable: true, writable: true, configurable: true });
  }
  return normalized;
}

function normalizeRawModelId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  if (!normalized) return null;
  return decodeACPModelId(normalized) ?? normalized;
}
