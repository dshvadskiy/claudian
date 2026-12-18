import { Notice } from 'obsidian';

import { resolveExecutionTargetAsync } from '@/core/process/execution-target/ExecutionTargetResolver';
import { probeTargetCLIInstallation } from '@/core/providers/cli/TargetCLIInstallationProbe';
import { getRuntimeEnvironmentText } from '@/core/providers/providerEnvironment';
import { ACP_PROVIDER_ICON } from '@/shared/icons';
import { AccessibleSetting } from '@/shared/settings/AccessibleSetting';
import { renderCLIInstallationSetting } from '@/shared/settings/CLIInstallationSetting';
import {
  renderExecutionTargetSettings,
  validateExecutableCLIPath,
  validateExecutionTargetCLIPath,
} from '@/shared/settings/ExecutionTargetSettings';
import { createProviderEnablement } from '@/shared/settings/ProviderEnablementSetting';

import type { ProviderModelCatalog } from '../../../core/providers/models/ProviderModelCatalog';
import type { ProviderCLIResolver, ProviderId, ProviderSettingsTabRenderer } from '../../../core/providers/types';
import { type ClaudianSettings } from '../../../core/types';
import { SettingsPostCommitError } from '../../../core/types/settings';
import { t } from '../../../i18n/i18n';
import { renderEnvironmentSettingsSection } from '../../../shared/settings/EnvironmentSettingsSection';
import { renderProviderModelsSection } from '../../../shared/settings/ProviderModelsSection';
import { DEFAULT_ACP_CLI_ARGS, DEFAULT_ACP_CLI_BINARY, resolveACPCLIArgsText } from '../config';
import { getEffectiveACPModels } from '../models';
import { resolveACPWSLCLIPath } from '../runtime/acpCLIReference';
import { buildACPRuntimeEnv } from '../runtime/ACPRuntimeEnvironment';
import { getACPWSLForwardedEnvironment } from '../runtime/acpWSLEnvironment';
import {
  ACP_PROVIDER_ID,
  getACPProviderSettings,
  updateACPProviderSettings,
} from '../settings';

const DISPLAY_NAME = 'ACP';

function nativeCLIPlaceholder(): string {
  return process.platform === 'win32' ? `${DEFAULT_ACP_CLI_BINARY}.exe` : `~/.local/bin/${DEFAULT_ACP_CLI_BINARY}`;
}

export function createACPSettingsTabRenderer(workspace: {
  cliResolver: Pick<ProviderCLIResolver, 'reset'>;
  modelCatalog: ProviderModelCatalog;
}): ProviderSettingsTabRenderer {
  return {
    render(container, context) {
      const settingsBag = context.plugin.settings as unknown as Record<string, unknown>;
      const hostnameKey = context.plugin.storage.installationKey;

      const maybeDiscoverModels = (): void => {
        const current = getACPProviderSettings(settingsBag);
        if (!current.enabled || (current.currentCatalog?.models.length ?? 0) > 0) return;
        if (workspace.modelCatalog.getSnapshot().status === 'idle') {
          void workspace.modelCatalog.refresh();
        }
      };

      const tabContext = {
        ...context,
        notifyProviderModelOptionsChanged(providerId: ProviderId) {
          context.notifyProviderModelOptionsChanged(providerId);
          if (providerId === ACP_PROVIDER_ID) {
            maybeDiscoverModels();
          }
        },
      };

      const installationContainer = container.createDiv();
      const enablement = createProviderEnablement(container, tabContext, {
        getHasEnabledModels: () => {
          const current = getACPProviderSettings(settingsBag);
          const effective = getEffectiveACPModels(current.currentCatalog?.models ?? []);
          const visible = current.visibleModels ?? effective.map(model => model.rawId);
          return visible.some(id => effective.some(model => model.rawId === id));
        },
        getIsEnabled: () => getACPProviderSettings(settingsBag).enabled,
        providerId: ACP_PROVIDER_ID,
        providerName: DISPLAY_NAME,
      });

      const usesWSL = () => process.platform === 'win32' && getACPProviderSettings(settingsBag).installationMethod === 'wsl';
      const cliPathControl = renderCLIInstallationSetting({
        cliName: DISPLAY_NAME,
        container: installationContainer,
        enablement: enablement.toggle,
        getValue: () => {
          const current = getACPProviderSettings(settingsBag);
          return current.cliPathsByHost[hostnameKey] ?? '';
        },
        icon: ACP_PROVIDER_ICON,
        inspect: async () => {
          const settings = context.plugin.settings as unknown as Record<string, unknown>;
          const config = getACPProviderSettings(settings);
          const hostCwd = context.plugin.workingDirectory ?? process.cwd();
          const target = await resolveExecutionTargetAsync({ settings: config, hostVaultPath: hostCwd });
          const command = target.method === 'wsl'
            ? resolveACPWSLCLIPath(config)
            : await context.plugin.getResolvedProviderCliPath(ACP_PROVIDER_ID);
          const environmentText = getRuntimeEnvironmentText(settings, ACP_PROVIDER_ID);
          const env = buildACPRuntimeEnv(environmentText, command ?? '', target);
          return probeTargetCLIInstallation({
            args: ['--version'],
            command,
            configuredPath: config.cliPathsByHost[hostnameKey] ?? '',
            env,
            forwardEnvironment: getACPWSLForwardedEnvironment(env, environmentText),
            hostCwd,
            target,
          });
        },
        name: t('settings.cliPath.genericName'),
        onChange: async (value) => {
          const cliPathsByHost = { ...getACPProviderSettings(settingsBag).cliPathsByHost };
          if (value) cliPathsByHost[hostnameKey] = value;
          else delete cliPathsByHost[hostnameKey];
          await context.plugin.applyProviderRuntimeSettings(
            [ACP_PROVIDER_ID],
            (settings: ClaudianSettings) => { updateACPProviderSettings(settings, { cliPathsByHost }); },
            () => workspace.cliResolver.reset(),
          );
          enablement.context.notifyProviderModelOptionsChanged(ACP_PROVIDER_ID);
        },
        placeholder: usesWSL() ? DEFAULT_ACP_CLI_BINARY : nativeCLIPlaceholder(),
        renderDetails: details => {
          details.createEl('p', {
            cls: 'setting-item-description',
            text: t('settings.acp.installation.desc'),
          });
        },
        validate: value => usesWSL()
          ? validateExecutionTargetCLIPath(value, getACPProviderSettings(settingsBag))
          : validateExecutableCLIPath(value),
      });

      const cliArgsKey = `cliArgs:${ACP_PROVIDER_ID}`;
      let cliArgsInput!: HTMLInputElement;
      const refreshCliArgs = (): void => {
        cliArgsInput.value = context.textEdits.getText(cliArgsKey)?.value
          ?? resolveACPCLIArgsText(getACPProviderSettings(settingsBag), hostnameKey);
      };
      const commitCliArgs = async (): Promise<void> => {
        const draft = context.textEdits.getText(cliArgsKey);
        if (!draft || draft.phase === 'saving') return;
        const value = draft.value.trim();
        const committed = resolveACPCLIArgsText(getACPProviderSettings(settingsBag), hostnameKey);
        if (draft.phase !== 'revised' && value === committed) {
          context.textEdits.discardText(cliArgsKey);
          refreshCliArgs();
          return;
        }
        try {
          await context.textEdits.saveText([cliArgsKey], async () => {
            const cliArgsByHost = { ...getACPProviderSettings(settingsBag).cliArgsByHost, [hostnameKey]: value };
            await context.plugin.applyProviderRuntimeSettings(
              [ACP_PROVIDER_ID],
              (settings: ClaudianSettings) => { updateACPProviderSettings(settings, { cliArgsByHost }); },
              () => workspace.cliResolver.reset(),
            );
            enablement.context.notifyProviderModelOptionsChanged(ACP_PROVIDER_ID);
            void cliPathControl.refresh();
          });
        } catch (error) {
          new Notice(t(error instanceof SettingsPostCommitError
            ? 'settings.acp.cliArgs.refreshFailed'
            : 'settings.acp.cliArgs.saveFailed'));
        }
      };

      new AccessibleSetting(container)
        .setName(t('settings.acp.cliArgs.name'))
        .setDesc(t('settings.acp.cliArgs.desc'))
        .addText(text => {
          cliArgsInput = text.inputEl;
          cliArgsInput.setAttribute('aria-label', t('settings.acp.cliArgs.name'));
          cliArgsInput.addClass('claudian-settings-cli-path-input');
          text
            .setPlaceholder(DEFAULT_ACP_CLI_ARGS)
            .onChange(value => { context.textEdits.editText(cliArgsKey, value); });
          cliArgsInput.addEventListener('blur', () => { void commitCliArgs(); });
          cliArgsInput.addEventListener('keydown', event => {
            if (event.key !== 'Enter' || event.isComposing) return;
            event.preventDefault();
            void commitCliArgs();
          });
        });
      refreshCliArgs();
      const stopCliArgs = context.textEdits.onTextSettled(keys => {
        if (keys.includes(cliArgsKey)) refreshCliArgs();
      });

      const stopTarget = renderExecutionTargetSettings({
        providerId: ACP_PROVIDER_ID,
        textEdits: context.textEdits,
        container,
        getValue: () => getACPProviderSettings(settingsBag),
        onChange: async updates => {
          await context.plugin.applyProviderRuntimeSettings(
            [ACP_PROVIDER_ID],
            settings => { updateACPProviderSettings(settings, updates); },
            () => workspace.cliResolver.reset(),
          );
        },
        onRefresh: () => {
          cliPathControl.setPlaceholder(usesWSL() ? DEFAULT_ACP_CLI_BINARY : nativeCLIPlaceholder());
          cliPathControl.revalidate();
          void cliPathControl.refresh();
        },
        providerName: DISPLAY_NAME,
      });

      new AccessibleSetting(container).setName(t('settings.models')).setHeading();
      const modelPicker = renderProviderModelsSection(
        container,
        ACP_PROVIDER_ID,
        DISPLAY_NAME,
        workspace.modelCatalog,
        context.textEdits,
        () => enablement.refresh(),
      );

      const stopEnvironment = renderEnvironmentSettingsSection({
        textEdits: context.textEdits,
        container,
        desc: t('settings.acp.environment.desc'),
        heading: t('settings.environment'),
        name: t('settings.acp.environment.name'),
        placeholder: 'KIRO_API_KEY=your-key',
        plugin: context.plugin,
        scope: `provider:${ACP_PROVIDER_ID}`,
      });

      return {
        refresh: () => {
          refreshCliArgs();
          modelPicker.refresh();
        },
        dispose() {
          stopCliArgs();
          stopTarget();
          stopEnvironment();
          modelPicker.dispose();
        },
      };
    },
  };
}
