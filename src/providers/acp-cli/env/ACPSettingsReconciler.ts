import { resolveExecutionTarget } from '@/core/process/execution-target/ExecutionTargetResolver';

import { getRuntimeEnvironmentText } from '../../../core/providers/providerEnvironment';
import type { ProviderSettingsReconciler } from '../../../core/providers/types';
import { decodeACPModelId, encodeACPModelId } from '../models';
import { computeACPRuntimeInputHash } from '../runtime/ACPRuntimeEnvironment';
import {
  ACP_PROVIDER_ID,
  getACPProviderSettings,
  updateACPProviderSettings,
} from '../settings';

export const acpSettingsReconciler: ProviderSettingsReconciler = {
  reconcileModelWithEnvironment(settings, context) {
    const current = getACPProviderSettings(settings);
    if (!current.enabled) return { changed: false };
    const environmentText = getRuntimeEnvironmentText(settings, ACP_PROVIDER_ID);
    const target = resolveExecutionTarget({
      settings: current,
      hostVaultPath: context?.vaultPath,
      resolveDefaultWSLDistro: context?.resolveDefaultWSLDistro,
    });
    const environmentHash = computeACPRuntimeInputHash(current, environmentText, target);
    if (current.environmentHash === environmentHash) return { changed: false };
    updateACPProviderSettings(settings, { environmentHash });
    return { changed: true };
  },

  normalizeModelVariantSettings(settings): boolean {
    let changed = normalizeSelectionAt(settings, 'model');
    changed = normalizeSelectionAt(settings, 'titleGenerationModel') || changed;
    const saved = settings.savedProviderModel;
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      changed = normalizeSelectionAt(saved as Record<string, unknown>, ACP_PROVIDER_ID) || changed;
    }
    return changed;
  },
};

function normalizeSelectionAt(settings: Record<string, unknown>, key: string): boolean {
  const current = settings[key];
  if (typeof current !== 'string') return false;
  const rawId = decodeACPModelId(current);
  const normalized = rawId ? encodeACPModelId(rawId) : null;
  if (normalized === null || normalized === current) return false;
  settings[key] = normalized;
  return true;
}
