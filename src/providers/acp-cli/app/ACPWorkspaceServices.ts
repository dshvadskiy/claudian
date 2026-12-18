import type { ProviderCommandCatalog } from '../../../core/providers/commands/ProviderCommandCatalog';
import type { ProviderHost } from '../../../core/providers/ProviderHost';
import { ProviderWorkspaceRegistry } from '../../../core/providers/ProviderWorkspaceRegistry';
import type {
  ProviderWorkspaceRegistration,
  ProviderWorkspaceServices,
} from '../../../core/providers/types';
import { ACPCommandCatalog } from '../commands/ACPCommandCatalog';
import { ACPHistoryReplayReader } from '../history/ACPHistoryReplayReader';
import { ACPCLIResolver } from '../runtime/ACPCLIResolver';
import { ACPModelCatalog } from '../runtime/ACPModelCatalog';
import { createACPModels } from '../runtime/ACPModels';
import { ACP_PROVIDER_ID } from '../settings';
import { createACPSettingsTabRenderer } from '../ui/ACPSettingsTab';
import { ACPCommandLoader } from './ACPCommandLoader';
import { ACPMetadataProbe } from './ACPMetadataProbe';

export interface ACPWorkspaceServices extends ProviderWorkspaceServices {
  cliResolver: ACPCLIResolver;
  commandCatalog: ProviderCommandCatalog;
  modelCatalogOwner: ACPModelCatalog;
  replayReader: ACPHistoryReplayReader;
  dispose(): Promise<void>;
}

export async function createACPWorkspaceServices(plugin: ProviderHost): Promise<ACPWorkspaceServices> {
  const runtimeHost = plugin.getRuntimeHost(ACP_PROVIDER_ID);
  const metadataProbe = new ACPMetadataProbe(runtimeHost);
  const replayReader = new ACPHistoryReplayReader(runtimeHost);
  const modelCatalogOwner = new ACPModelCatalog(runtimeHost);
  const modelCatalog = createACPModels(runtimeHost, modelCatalogOwner);

  const unregisterTransitionHook = plugin.executionLifecycleRegistry.registerTransitionHook(ACP_PROVIDER_ID, {
    beforeTransition: async () => {
      modelCatalog.beginTransition();
      metadataProbe.beginEnvironmentTransition();
      replayReader.beginEnvironmentTransition();
      await Promise.all([
        modelCatalog.quiesce(),
        metadataProbe.quiesceForEnvironmentChange(),
        replayReader.quiesceForEnvironmentChange(),
      ]);
    },
    afterTransition: async () => {
      try {
        await Promise.all([
          modelCatalog.quiesce(),
          metadataProbe.quiesceForEnvironmentChange(),
          replayReader.quiesceForEnvironmentChange(),
        ]);
      } finally {
        replayReader.endEnvironmentTransition();
        metadataProbe.endEnvironmentTransition();
        modelCatalog.endTransition();
      }
    },
  });

  const cliResolver = new ACPCLIResolver();
  return {
    cliResolver,
    commandCatalog: new ACPCommandCatalog(),
    commandLoader: new ACPCommandLoader(metadataProbe),
    modelCatalog,
    modelCatalogOwner,
    replayReader,
    settingsTabRenderer: createACPSettingsTabRenderer({ cliResolver, modelCatalog }),
    async dispose() {
      unregisterTransitionHook();
      modelCatalogOwner.dispose();
      await Promise.all([
        modelCatalog.dispose(),
        metadataProbe.dispose(),
        replayReader.dispose(),
      ]);
    },
  };
}

export const acpWorkspaceRegistration: ProviderWorkspaceRegistration<ACPWorkspaceServices> = {
  consumesAgentSkills: false,
  initialize: async ({ plugin }) => createACPWorkspaceServices(plugin),
};

export function getACPWorkspaceServices(): ACPWorkspaceServices {
  return ProviderWorkspaceRegistry.requireServices(ACP_PROVIDER_ID) as ACPWorkspaceServices;
}
