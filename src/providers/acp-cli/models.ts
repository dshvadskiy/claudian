import { isRecord, trimmedString } from '@/utils/plainData';

import {
  DEFAULT_REASONING_VALUE,
  formatReasoningValueLabel,
} from '../../core/providers/reasoning';
import {
  type ACPSessionConfigOption,
  type ACPSessionConfigSelectOption,
  type ACPSessionModelState,
  extractACPSessionModelState,
} from '../acp';

export interface ACPReasoningEffort {
  label: string;
  value: string;
}

export interface ACPModel {
  description?: string;
  displayName: string;
  rawId: string;
  reasoningEfforts: ACPReasoningEffort[];
}

export const ACP_MODEL_PREFIX = 'acp/';
export const ACP_DEFAULT_MODEL_RAW_ID = 'default';
export const ACP_DEFAULT_MODEL: Readonly<ACPModel> = Object.freeze({
  displayName: 'Default',
  rawId: ACP_DEFAULT_MODEL_RAW_ID,
  reasoningEfforts: [],
});

const REASONING_CONFIG_IDS = new Set(['thought_level', 'reasoning_effort', 'effort']);

export function encodeACPModelId(rawModelId: string): string {
  const normalized = rawModelId.trim();
  if (!normalized || normalized === ACP_MODEL_PREFIX) return '';
  return normalized.startsWith(ACP_MODEL_PREFIX)
    ? normalized
    : `${ACP_MODEL_PREFIX}${normalized}`;
}

export function decodeACPModelId(model: string): string | null {
  const normalized = model.trim();
  if (!normalized.startsWith(ACP_MODEL_PREFIX)) return null;
  return normalized.slice(ACP_MODEL_PREFIX.length).trim() || null;
}

export function isACPModelSelectionId(model: string): boolean {
  return decodeACPModelId(model) !== null;
}

export function findACPModel(
  models: readonly ACPModel[],
  modelId: string,
): ACPModel | null {
  const rawId = decodeACPModelId(modelId) ?? modelId.trim();
  return rawId ? models.find(model => model.rawId === rawId) ?? null : null;
}

export function resolveACPDefaultReasoning(
  model: ACPModel | null | undefined,
  preferred?: string,
): string {
  const values = model?.reasoningEfforts.map(effort => effort.value) ?? [];
  const normalized = preferred?.trim();
  if (normalized && values.includes(normalized)) return normalized;
  return values.includes(DEFAULT_REASONING_VALUE) ? DEFAULT_REASONING_VALUE : values[values.length - 1] ?? '';
}

export function findACPModelConfigOption(
  configOptions: readonly ACPSessionConfigOption[] | null | undefined,
): Extract<ACPSessionConfigOption, { type: 'select' }> | null {
  if (!configOptions) return null;
  const byCategory = configOptions.find(
    option => option.type === 'select' && normalizeKey(option.category) === 'model',
  );
  if (byCategory?.type === 'select') return byCategory;
  const byId = configOptions.find(
    option => option.type === 'select' && normalizeKey(option.id) === 'model',
  );
  return byId?.type === 'select' ? byId : null;
}

export function findACPReasoningConfigOption(
  configOptions: readonly ACPSessionConfigOption[] | null | undefined,
): Extract<ACPSessionConfigOption, { type: 'select' }> | null {
  if (!configOptions) return null;
  const byCategory = configOptions.find(
    option => option.type === 'select' && normalizeKey(option.category) === 'thought_level',
  );
  if (byCategory?.type === 'select') return byCategory;
  const byId = configOptions.find(
    option => option.type === 'select' && REASONING_CONFIG_IDS.has(normalizeKey(option.id)),
  );
  return byId?.type === 'select' ? byId : null;
}

export function readACPThinkingLevels(
  configOptions: readonly ACPSessionConfigOption[] | null | undefined,
): ACPReasoningEffort[] {
  return flattenSelectOptions(findACPReasoningConfigOption(configOptions)?.options)
    .map(option => ({ label: option.name || formatReasoningValueLabel(option.value), value: option.value }));
}

export function readACPSessionModels(
  configOptions: readonly ACPSessionConfigOption[] | null | undefined,
  sessionModels?: ACPSessionModelState | null,
): { currentModelId: string | null; models: ACPModel[] } {
  const state = extractACPSessionModelState({
    configOptions: configOptions ? [...configOptions] : configOptions,
    models: sessionModels,
  });
  const sessionLevels = readACPThinkingLevels(configOptions);
  const available = state.availableModels;
  const attachToAll = available.length === 1;
  const models = normalizeACPModels(available.map(model => ({
    ...(model.description ? { description: model.description } : {}),
    displayName: model.name || model.id,
    rawId: model.id,
    reasoningEfforts: attachToAll || model.id === state.currentModelId ? sessionLevels : [],
  })));
  return {
    currentModelId: state.currentModelId,
    models,
  };
}

/** Always exposes the agent-managed `default` entry alongside any discovered models. */
export function getEffectiveACPModels(catalogModels: readonly ACPModel[]): ACPModel[] {
  return [
    ACP_DEFAULT_MODEL,
    ...catalogModels.filter(model => model.rawId !== ACP_DEFAULT_MODEL_RAW_ID),
  ];
}

export function readACPConfigValue(
  configOptions: readonly ACPSessionConfigOption[] | null | undefined,
  configId: string,
): string | null {
  const option = configOptions?.find(entry => entry.id === configId);
  return option?.type === 'select' ? option.currentValue : null;
}

export function normalizeACPModels(value: unknown): ACPModel[] {
  if (!Array.isArray(value)) return [];
  const byId = new Map<string, ACPModel>();
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const rawId = trimmedString(entry.rawId);
    if (!rawId || byId.has(rawId)) continue;
    const description = trimmedString(entry.description);
    byId.set(rawId, {
      ...(description ? { description } : {}),
      displayName: trimmedString(entry.displayName) || rawId,
      rawId,
      reasoningEfforts: normalizeEfforts(entry.reasoningEfforts),
    });
  }
  return [...byId.values()];
}

function normalizeEfforts(value: unknown): ACPReasoningEffort[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const efforts: ACPReasoningEffort[] = [];
  for (const entry of value) {
    const effort = isRecord(entry) ? trimmedString(entry.value) : '';
    if (!effort || seen.has(effort)) continue;
    seen.add(effort);
    efforts.push({
      label: (isRecord(entry) && trimmedString(entry.label)) || formatReasoningValueLabel(effort),
      value: effort,
    });
  }
  return efforts;
}

function flattenSelectOptions(
  options: Extract<ACPSessionConfigOption, { type: 'select' }>['options'] | undefined,
): ACPSessionConfigSelectOption[] {
  return (options ?? []).flatMap(option => ('options' in option ? option.options : [option]));
}

function normalizeKey(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}
