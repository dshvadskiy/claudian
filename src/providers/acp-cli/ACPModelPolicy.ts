import { isRecord } from '@/utils/plainData';

import type {
  ProviderModelPolicy,
  ProviderUIOption,
} from '../../core/providers/types';
import { getOrderedACPVisibleModelIds } from './config';
import {
  ACP_DEFAULT_MODEL_RAW_ID,
  type ACPModel,
  decodeACPModelId,
  encodeACPModelId,
  findACPModel,
  getEffectiveACPModels,
  isACPModelSelectionId,
  resolveACPDefaultReasoning,
} from './models';
import { ACP_PERMISSION_MODE_POLICY } from './permissionModes';
import {
  ACP_PROVIDER_ID,
  getACPProviderSettings,
  updateACPProviderSettings,
} from './settings';

export const acpModelPolicy: ProviderModelPolicy = {
  permissionModes: ACP_PERMISSION_MODE_POLICY,

  getModelOptions(settings): ProviderUIOption[] {
    const current = getACPProviderSettings(settings);
    const models = getEffectiveACPModels(current.currentCatalog?.models ?? []);
    const options: ProviderUIOption[] = [];
    for (const rawId of getOrderedACPVisibleModelIds(current)) {
      const model = models.find(entry => entry.rawId === rawId);
      const value = encodeACPModelId(rawId);
      if (!model || options.some(option => option.value === value)) continue;
      options.push({
        label: Object.hasOwn(current.modelAliases, rawId) ? current.modelAliases[rawId] : model.displayName,
        value,
      });
    }
    return options;
  },

  getDefaultModel(settings): string | null {
    const current = getACPProviderSettings(settings);
    const models = getEffectiveACPModels(current.currentCatalog?.models ?? []);
    const rawId = getOrderedACPVisibleModelIds(current)
      .find(id => models.some(model => model.rawId === id));
    return rawId ? encodeACPModelId(rawId) : null;
  },

  ownsModel(model): boolean {
    return isACPModelSelectionId(model);
  },

  supportsReasoningEffort(model, settings): boolean {
    return (getSelectedModel(model, settings)?.reasoningEfforts.length ?? 0) > 0;
  },

  getReasoningOptions(model, settings): ProviderUIOption[] {
    return (getSelectedModel(model, settings)?.reasoningEfforts ?? [])
      .map(effort => ({ label: effort.label, value: effort.value }));
  },

  getDefaultReasoningValue(model, settings): string {
    const rawId = decodeACPModelId(model);
    const selected = getSelectedModel(model, settings);
    if (!rawId || !selected) return '';
    const preferred = getACPProviderSettings(settings).preferredReasoningByModel;
    return resolveACPDefaultReasoning(selected, Object.hasOwn(preferred, rawId) ? preferred[rawId] : undefined);
  },

  isDefaultModel(model): boolean {
    return decodeACPModelId(model) === ACP_DEFAULT_MODEL_RAW_ID;
  },

  applyModelDefaults(model, settings): void {
    if (!isRecord(settings)) return;
    const normalized = normalizeSelection(model);
    if (!isACPModelSelectionId(normalized)) return;
    clearSavedEffortProjection(settings);
    settings.model = normalized;
    settings.effortLevel = this.getDefaultReasoningValue(normalized, settings);
  },

  applyModelProjectionDefaults(model, settings): void {
    if (!isRecord(settings)) return;
    clearSavedEffortProjection(settings);
    if (!decodeACPModelId(model)) {
      delete settings.effortLevel;
      return;
    }
    settings.effortLevel = this.getDefaultReasoningValue(model, settings);
  },

  applyReasoningSelection(model, value, settings): void {
    if (!isRecord(settings)) return;
    const rawId = decodeACPModelId(model);
    if (!rawId) {
      clearSavedEffortProjection(settings);
      delete settings.effortLevel;
      return;
    }
    const supported = new Set(getSelectedModel(model, settings)?.reasoningEfforts.map(effort => effort.value) ?? []);
    const preferredReasoningByModel = { ...getACPProviderSettings(settings).preferredReasoningByModel };
    if (supported.has(value)) {
      Object.defineProperty(preferredReasoningByModel, rawId, { value, enumerable: true, writable: true, configurable: true });
    } else {
      delete preferredReasoningByModel[rawId];
    }
    updateACPProviderSettings(settings, { preferredReasoningByModel });
  },

  normalizeModelVariant(model): string {
    return normalizeSelection(model);
  },

  normalizeAvailableModelSelection(model, settings): string {
    const normalized = normalizeSelection(model);
    if (decodeACPModelId(normalized) !== ACP_DEFAULT_MODEL_RAW_ID) return normalized;
    const current = getACPProviderSettings(settings);
    const visible = getOrderedACPVisibleModelIds(current);
    if (visible.includes(ACP_DEFAULT_MODEL_RAW_ID)) return normalized;
    const preferred = current.currentCatalog?.defaultModelId;
    const fallback = (preferred && visible.includes(preferred) ? preferred : undefined)
      ?? visible.find(id => id !== ACP_DEFAULT_MODEL_RAW_ID);
    return fallback ? encodeACPModelId(fallback) : normalized;
  },
};

function getSelectedModel(model: string, settings: Record<string, unknown>): ACPModel | null {
  const rawId = decodeACPModelId(model);
  if (!rawId) return null;
  const current = getACPProviderSettings(settings);
  const effectiveModels = getEffectiveACPModels(current.currentCatalog?.models ?? []);
  const visible = current.visibleModels ?? effectiveModels.map(entry => entry.rawId);
  if (!visible.includes(rawId)) return null;
  return findACPModel(effectiveModels, rawId) ?? { displayName: rawId, rawId, reasoningEfforts: [] };
}

function normalizeSelection(model: string): string {
  const rawId = decodeACPModelId(model);
  return rawId ? encodeACPModelId(rawId) : model;
}

function clearSavedEffortProjection(settings: Record<string, unknown>): void {
  if (isRecord(settings.savedProviderEffort)) delete settings.savedProviderEffort[ACP_PROVIDER_ID];
}
