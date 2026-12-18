import { getInstallationKey } from '@/core/device/InstallationKey';
import { findAvailableModelOption } from '@/core/providers/models/modelOptions';
import { registerProviderModules } from '@/core/providers/registerProviderModules';
import { acpModelPolicy } from '@/providers/acp-cli/ACPModelPolicy';
import {
  ACP_DEFAULT_MODEL_RAW_ID,
  decodeACPModelId,
  encodeACPModelId,
  getEffectiveACPModels,
  readACPSessionModels,
} from '@/providers/acp-cli/models';
import { acpProviderRegistration } from '@/providers/acp-cli/registration';
import { updateACPProviderSettings } from '@/providers/acp-cli/settings';
import { claudeProviderRegistration } from '@/providers/claude/registration';

registerProviderModules([claudeProviderRegistration, acpProviderRegistration]);

describe('ACP models and policy', () => {
  it('encodes and decodes acp/ prefixed model ids', () => {
    expect(encodeACPModelId('claude-sonnet-4')).toBe('acp/claude-sonnet-4');
    expect(encodeACPModelId('acp/claude-sonnet-4')).toBe('acp/claude-sonnet-4');
    expect(decodeACPModelId('acp/claude-sonnet-4')).toBe('claude-sonnet-4');
    expect(decodeACPModelId('claude-sonnet-4')).toBeNull();
    expect(acpModelPolicy.ownsModel('acp/default', {})).toBe(true);
    expect(acpModelPolicy.isDefaultModel('acp/default')).toBe(true);
    expect(acpModelPolicy.isDefaultModel('acp/custom')).toBe(false);
  });

  it('extracts models and thinking levels from configOptions and legacy models state', () => {
    const fromConfig = readACPSessionModels([
      {
        category: 'model',
        currentValue: 'model-a',
        id: 'model',
        name: 'Model',
        options: [
          { name: 'Model A', value: 'model-a' },
          { name: 'Model B', value: 'model-b' },
        ],
        type: 'select',
      },
      {
        category: 'thought_level',
        currentValue: 'high',
        id: 'thought_level',
        name: 'Reasoning',
        options: [
          { name: 'Low', value: 'low' },
          { name: 'High', value: 'high' },
        ],
        type: 'select',
      },
    ]);

    expect(fromConfig.currentModelId).toBe('model-a');
    expect(fromConfig.models).toEqual([
      {
        displayName: 'Model A',
        rawId: 'model-a',
        reasoningEfforts: [
          { label: 'Low', value: 'low' },
          { label: 'High', value: 'high' },
        ],
      },
      {
        displayName: 'Model B',
        rawId: 'model-b',
        reasoningEfforts: [],
      },
    ]);

    const fromLegacy = readACPSessionModels(undefined, {
      availableModels: [{ description: 'Fast auto mode', modelId: 'kiro-auto', name: 'Kiro Auto' }],
      currentModelId: 'kiro-auto',
    });
    expect(fromLegacy.currentModelId).toBe('kiro-auto');
    expect(fromLegacy.models).toEqual([
      { description: 'Fast auto mode', displayName: 'Kiro Auto', rawId: 'kiro-auto', reasoningEfforts: [] },
    ]);
  });

  it('always retains the synthetic default model alongside discovered models', () => {
    const effective = getEffectiveACPModels([
      { displayName: 'Kiro Auto', rawId: 'kiro-auto', reasoningEfforts: [] },
    ]);
    expect(effective.map(model => model.rawId)).toEqual([ACP_DEFAULT_MODEL_RAW_ID, 'kiro-auto']);

    const settings: Record<string, unknown> = {};
    updateACPProviderSettings(settings, { enabled: true });
    expect(acpModelPolicy.getModelOptions(settings)).toEqual([
      { label: 'Default', value: 'acp/default' },
    ]);
    expect(acpModelPolicy.getDefaultModel?.(settings)).toBe('acp/default');
  });

  it('normalizes legacy acp/default selections to an available discovered model when default is unselected', () => {
    const hostKey = getInstallationKey();
    const withCatalogDefault: Record<string, unknown> = {};
    updateACPProviderSettings(withCatalogDefault, {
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
    expect(findAvailableModelOption('acp', acpModelPolicy, 'acp/default', withCatalogDefault)).toBe('acp/auto');

    const withFirstVisibleFallback: Record<string, unknown> = {};
    updateACPProviderSettings(withFirstVisibleFallback, {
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
      visibleModels: ['claude-sonnet-4.5'],
    });
    expect(findAvailableModelOption('acp', acpModelPolicy, 'acp/default', withFirstVisibleFallback))
      .toBe('acp/claude-sonnet-4.5');

    const withExplicitDefault: Record<string, unknown> = {};
    updateACPProviderSettings(withExplicitDefault, {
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
      visibleModels: ['default', 'auto', 'claude-sonnet-4.5'],
    });
    expect(findAvailableModelOption('acp', acpModelPolicy, 'acp/default', withExplicitDefault)).toBe('acp/default');
  });
});
