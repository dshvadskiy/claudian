import { getInstallationKey } from '@/core/device/InstallationKey';
import { registerProviderModules } from '@/core/providers/registerProviderModules';
import {
  decodeACPConfig,
  DEFAULT_ACP_CLI_ARGS,
  DEFAULT_ACP_PROVIDER_SETTINGS,
  resolveACPCLIArgsText,
  updateACPConfig,
} from '@/providers/acp-cli/config';
import { acpProviderRegistration } from '@/providers/acp-cli/registration';
import {
  getACPProviderSettings,
  projectACPModelSettings,
  updateACPProviderSettings,
} from '@/providers/acp-cli/settings';
import { claudeProviderRegistration } from '@/providers/claude/registration';

registerProviderModules([claudeProviderRegistration, acpProviderRegistration]);

const selection = { referencedModelIds: [] };

describe('ACP settings and config', () => {
  it('defaults cliArgs to acp when unset and preserves explicit empty string overrides', () => {
    const hostKey = getInstallationKey();
    const unset = decodeACPConfig({}, selection);
    expect(resolveACPCLIArgsText(unset, hostKey)).toBe(DEFAULT_ACP_CLI_ARGS);

    const config: Record<string, unknown> = {};
    const cleared = updateACPConfig(config, selection, {
      cliArgsByHost: { [hostKey]: '' },
    });
    expect(cleared.cliArgsByHost[hostKey]).toBe('');
    expect(resolveACPCLIArgsText(cleared, hostKey)).toBe('');

    const custom = updateACPConfig(config, selection, {
      cliArgsByHost: { [hostKey]: '  --experimental-acp --verbose  ' },
    });
    expect(resolveACPCLIArgsText(custom, hostKey)).toBe('--experimental-acp --verbose');
  });

  it('sanitizes malformed scalars and preserves valid host entries', () => {
    const hostKey = getInstallationKey();
    const decoded = decodeACPConfig({
      cliArgsByHost: { [hostKey]: '--acp', invalid: 123 },
      cliPathsByHost: { [hostKey]: '  /usr/local/bin/kiro-cli  ', empty: '   ' },
      enabled: 'true',
      environmentHash: 42,
      environmentVariables: ['A=1'],
      visibleModels: ['acp/claude-sonnet', 'acp/claude-sonnet', '   '],
    }, selection);

    expect(decoded.enabled).toBe(false);
    expect(decoded.environmentHash).toBe('');
    expect(decoded.environmentVariables).toBe('');
    expect(decoded.cliPathsByHost).toEqual({ [hostKey]: '/usr/local/bin/kiro-cli' });
    expect(decoded.cliArgsByHost).toEqual({ [hostKey]: '--acp' });
    expect(decoded.visibleModels).toEqual(['claude-sonnet']);
  });

  it('projects only selected models for durable persistence', () => {
    const hostKey = getInstallationKey();
    const settings: Record<string, unknown> = {};
    updateACPProviderSettings(settings, {
      catalogsByHost: {
        [hostKey]: {
          defaultModelId: 'model-b',
          models: [
            { displayName: 'Model A', rawId: 'model-a', reasoningEfforts: [] },
            { displayName: 'Model B', rawId: 'model-b', reasoningEfforts: [] },
          ],
          refreshedAt: 100,
        },
      },
      modelAliases: { 'model-a': 'Alias A', 'model-b': 'Alias B' },
      preferredReasoningByModel: { 'model-a': 'high', 'model-b': 'low' },
      visibleModels: ['default', 'model-a'],
    });

    const projected = projectACPModelSettings(settings);
    expect(projected).not.toHaveProperty('catalogsByHost');
    expect(projected).not.toHaveProperty('currentCatalog');
    expect(projected.modelAliases).toEqual({ 'model-a': 'Alias A' });
    expect(projected.preferredReasoningByModel).toEqual({ 'model-a': 'high' });
    expect((projected.selectedModelsByHost as Record<string, { defaultModelId: string | null; models: unknown[] }>)[hostKey]).toEqual({
      defaultModelId: null,
      models: [{ displayName: 'Model A', rawId: 'model-a', reasoningEfforts: [] }],
      refreshedAt: 100,
    });
  });

  it('does not mark canonical defaults as changed in normalizeStored', () => {
    const target: Record<string, unknown> = {};
    const stored = { providerConfigs: { acp: { ...DEFAULT_ACP_PROVIDER_SETTINGS } } };
    expect(acpProviderRegistration.settingsStorage.normalizeStored(target, stored)).toBe(false);
    expect(getACPProviderSettings(target).visibleModels).toEqual(['default']);
  });

  it('requests startup model metadata discovery until catalog models are populated', () => {
    const hostKey = getInstallationKey();
    const needsDiscovery = acpProviderRegistration.settingsStorage.needsReasoningMetadata;
    expect(needsDiscovery).toBeDefined();

    const defaultOnly: Record<string, unknown> = {};
    updateACPProviderSettings(defaultOnly, { enabled: true, visibleModels: ['default'] });
    expect(needsDiscovery!(defaultOnly)).toBe(true);

    const emptyCatalog: Record<string, unknown> = {};
    updateACPProviderSettings(emptyCatalog, {
      catalogsByHost: { [hostKey]: { defaultModelId: null, models: [], refreshedAt: 100 } },
      enabled: true,
      visibleModels: ['default'],
    });
    expect(needsDiscovery!(emptyCatalog)).toBe(true);

    const unpopulatedSelection: Record<string, unknown> = {};
    updateACPProviderSettings(unpopulatedSelection, {
      catalogsByHost: { [hostKey]: { defaultModelId: null, models: [], refreshedAt: 100 } },
      enabled: true,
      visibleModels: ['claude-sonnet-4.5'],
    });
    expect(needsDiscovery!(unpopulatedSelection)).toBe(true);

    const populated: Record<string, unknown> = {};
    updateACPProviderSettings(populated, {
      catalogsByHost: {
        [hostKey]: {
          defaultModelId: 'auto',
          models: [
            { displayName: 'Auto', rawId: 'auto', reasoningEfforts: [] },
            { displayName: 'Claude Sonnet 4.5', rawId: 'claude-sonnet-4.5', reasoningEfforts: [] },
          ],
          refreshedAt: 100,
        },
      },
      enabled: true,
      visibleModels: ['auto', 'claude-sonnet-4.5'],
    });
    expect(needsDiscovery!(populated)).toBe(false);
  });
});
