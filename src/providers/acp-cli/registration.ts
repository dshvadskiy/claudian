import { NOOP_TASK_RESULT_INTERPRETER } from '../../core/providers/NoopTaskResultInterpreter';
import { getProviderConfig } from '../../core/providers/providerConfig';
import { hasStoredConfigNormalization } from '../../core/providers/settings/storedSettings';
import type { ProviderModule } from '../../core/providers/types';
import { acpModelPolicy } from './ACPModelPolicy';
import {
  acpWorkspaceRegistration,
  getACPWorkspaceServices,
} from './app/ACPWorkspaceServices';
import { ACP_PROVIDER_CAPABILITIES } from './capabilities';
import { getACPMigratedVisibleModelIds, getOrderedACPVisibleModelIds } from './config';
import { acpSettingsReconciler } from './env/ACPSettingsReconciler';
import { ACPExecutionBackend } from './execution/ACPExecutionBackend';
import { ACPConversationHistoryService } from './history/ACPConversationHistoryService';
import { ACP_DEFAULT_MODEL_RAW_ID } from './models';
import { resolveACPExecutionWorkingDirectory } from './runtime/ACPExecutionContext';
import {
  ACP_PROVIDER_ID,
  getACPProviderSettings,
  projectACPModelSettings,
  updateACPProviderSettings,
} from './settings';
import { acpChatUIConfig } from './ui/ACPChatUIConfig';

export const acpProviderRegistration: ProviderModule = {
  id: ACP_PROVIDER_ID,
  blankTabOrder: 9,
  capabilities: ACP_PROVIDER_CAPABILITIES,
  chatUIConfig: acpChatUIConfig,
  createExecutionBackend: plugin => new ACPExecutionBackend(plugin.getRuntimeHost(ACP_PROVIDER_ID), {
    modelSink: getACPWorkspaceServices().modelCatalogOwner,
  }),
  displayName: 'ACP',
  environmentKeyPatterns: [/^KIRO_/i, /^ACP_/i],
  historyService: new ACPConversationHistoryService({
    getReplayReader: async context => {
      await context?.ensureWorkspace?.();
      return getACPWorkspaceServices().replayReader;
    },
  }),
  isEnabled: settings => getACPProviderSettings(settings).enabled,
  modelPolicy: acpModelPolicy,
  resolveExecutionWorkingDirectory: (plugin, workingDirectory) => resolveACPExecutionWorkingDirectory(
    plugin.getRuntimeHost(ACP_PROVIDER_ID),
    workingDirectory,
  ),
  setEnabled: (settings, enabled) => updateACPProviderSettings(settings, { enabled }),
  settingsReconciler: acpSettingsReconciler,
  settingsStorage: {
    hostScopedFields: [
      'installationMethodsByHost',
      'wslDistroOverridesByHost',
      'cliPathsByHost',
      'cliArgsByHost',
      'catalogsByHost',
      'selectedModelsByHost',
    ],
    normalizeStored(target, stored) {
      const storedConfig = getProviderConfig(stored, ACP_PROVIDER_ID);
      const current = getACPProviderSettings(stored);
      updateACPProviderSettings(target, { ...current, visibleModels: getACPMigratedVisibleModelIds(current) });
      return hasStoredConfigNormalization(storedConfig, getProviderConfig(target, ACP_PROVIDER_ID));
    },
    needsReasoningMetadata(settings) {
      const current = getACPProviderSettings(settings);
      const catalogModels = current.currentCatalog?.models ?? [];
      const visible = getOrderedACPVisibleModelIds(current);
      if (visible.length === 0) return catalogModels.length === 0;
      return visible.some(id => (
        id === ACP_DEFAULT_MODEL_RAW_ID
          ? catalogModels.length === 0
          : !catalogModels.some(model => model.rawId === id)
      ));
    },
    projectPersistedConfig: projectACPModelSettings,
  },
  taskResultInterpreter: NOOP_TASK_RESULT_INTERPRETER,
  workspace: acpWorkspaceRegistration,
};
