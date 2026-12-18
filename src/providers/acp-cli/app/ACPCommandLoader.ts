import { createHash } from 'node:crypto';

import type { ProviderCommandDiscoveryResult } from '@/core/providers/commands/ProviderCommandDiscoveryResult';
import { loadRuntimeCommands } from '@/core/providers/commands/RuntimeCommandLoader';
import type {
  ProviderCommandLoader,
  ProviderCommandLoaderContext,
} from '@/core/providers/types';
import type { SlashCommand } from '@/core/types';

import { resolveACPCLIArgsText } from '../config';
import { getACPProviderSettings } from '../settings';
import type { ACPMetadataProbe } from './ACPMetadataProbe';

export class ACPCommandLoader implements ProviderCommandLoader {
  constructor(private readonly metadataProbe: Pick<ACPMetadataProbe, 'load'>) {}

  getCacheFingerprint(settings: Record<string, unknown>): string {
    const current = getACPProviderSettings(settings);
    const configuredCli = Object.values(current.cliPathsByHost).some(path => path.trim().length > 0);
    const argsDigest = createHash('sha256').update(resolveACPCLIArgsText(current)).digest('hex').slice(0, 12);
    return [
      'acp:commands:v1',
      current.enabled ? 'enabled' : 'disabled',
      configuredCli ? 'configured-cli' : 'auto-cli',
      argsDigest,
    ].join(':');
  }

  isAvailable(settings: Record<string, unknown>): boolean {
    return getACPProviderSettings(settings).enabled;
  }

  loadCommands(context: ProviderCommandLoaderContext): Promise<ProviderCommandDiscoveryResult<SlashCommand>> {
    return loadRuntimeCommands({
      allowIsolatedMetadataCreation: context.allowIsolatedMetadataCreation,
      discover: signal => this.metadataProbe.load(signal),
      errorMessage: 'Could not load ACP commands.',
      projectItems: commands => commands,
      readyCommandSnapshot: context.readyCommandSnapshot,
      requiresSessionMessage: 'ACP command metadata has not been loaded for this tab.',
      signal: context.signal,
    });
  }
}
