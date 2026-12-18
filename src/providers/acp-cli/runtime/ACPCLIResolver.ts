import { CachedProviderCLIResolver } from '../../../core/providers/cli/CachedProviderCLIResolver';
import { getRuntimeEnvironmentText } from '../../../core/providers/providerEnvironment';
import { DEFAULT_ACP_CLI_BINARY } from '../config';
import { ACP_PROVIDER_ID, getACPProviderSettings } from '../settings';
import { resolveACPWSLCLIPath } from './acpCLIReference';

export class ACPCLIResolver {
  private readonly resolver = new CachedProviderCLIResolver({
    binaryName: DEFAULT_ACP_CLI_BINARY,
    getSettingsProjection: (settings) => {
      const providerSettings = getACPProviderSettings(settings);
      return {
        cliPathsByHost: providerSettings.cliPathsByHost,
        environmentText: getRuntimeEnvironmentText(settings, ACP_PROVIDER_ID),
      };
    },
    providerId: ACP_PROVIDER_ID,
  });

  resolveFromSettings(settings: Record<string, unknown>): string | null {
    const config = getACPProviderSettings(settings);
    if (process.platform === 'win32' && config.installationMethod === 'wsl') {
      return resolveACPWSLCLIPath(config);
    }
    return this.resolver.resolveFromSettings(settings);
  }

  reset(): void {
    this.resolver.reset();
  }
}
