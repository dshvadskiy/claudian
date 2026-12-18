import { getInstallationKey } from '@/core/device/InstallationKey';
import { resolveExecutionTarget } from '@/core/process/execution-target/ExecutionTargetResolver';
import { WSL_PROCESS_PROBE_TIMEOUT_MS } from '@/core/process/ProcessProbe';
import { t } from '@/i18n/i18n';

import type { ProviderRuntimeHost } from '../../../core/providers/ProviderRuntimeHost';
import type { ProviderModelCatalogRefreshResult } from '../../../core/providers/types';
import {
  type ACPCatalogSnapshot,
  type ACPProviderSettings,
  decodeACPConfig,
  updateACPConfig,
} from '../config';
import {
  type ACPNativeConnectionFactory,
  defaultACPNativeConnectionFactory,
} from '../execution/ACPNativeConnection';
import { ACP_DEFAULT_MODEL_RAW_ID, type ACPModel, readACPSessionModels } from '../models';
import { resolveACPLaunchSpec } from './ACPExecutionContext';
import { computeACPRuntimeInputHash } from './ACPRuntimeEnvironment';

const DISCOVERY_TIMEOUT_MS = 15_000;

/** Discovers models by querying an ACP session and merges live session reports. */
export class ACPModelCatalog {
  #state:
    | { phase: 'empty' | 'disposed' }
    | { phase: 'live'; contextKey: string; models: ACPModel[]; defaultModelId: string | null } = { phase: 'empty' };
  private readonly observers = new Set<() => void>();

  private get liveReport() {
    return this.#state.phase === 'live' ? this.#state : null;
  }

  constructor(
    private readonly host: ProviderRuntimeHost,
    private readonly options: {
      readonly nativeFactory?: ACPNativeConnectionFactory;
      readonly timeoutMs?: number;
    } = {},
  ) {}

  async refresh(signal: AbortSignal): Promise<ProviderModelCatalogRefreshResult> {
    if (
      this.#state.phase === 'disposed'
      || signal.aborted
      || !decodeACPConfig(this.host.config, this.host.selection).enabled
    ) {
      return { changed: false };
    }

    const contextKey = this.#getContextKey();
    if (this.liveReport?.contextKey === contextKey) {
      return this.#persist(this.liveReport.models, this.liveReport.defaultModelId, contextKey, 'live', signal);
    }

    try {
      const discovered = await this.#discoverViaSession(signal);
      if (signal.aborted) return { changed: false };
      const live = this.liveReport;
      if (live?.contextKey === contextKey) {
        return this.#persist(live.models, live.defaultModelId, contextKey, 'live', signal);
      }
      return this.#persist(discovered.models, discovered.currentModelId, contextKey, 'probe', signal);
    } catch (error) {
      const disposed = (this.#state as { phase: string }).phase === 'disposed';
      if (signal.aborted || disposed) {
        return { changed: false };
      }
      const message = error instanceof Error && error.message.trim()
        ? error.message.trim()
        : t('settings.acp.discoverModelsFailed');
      return { changed: false, diagnostics: message };
    }
  }

  mergeLiveModels(models: ACPModel[], defaultModelId: string | null): Promise<ProviderModelCatalogRefreshResult> {
    if (this.#state.phase === 'disposed' || models.length === 0) return Promise.resolve({ changed: false });
    const contextKey = this.#getContextKey();
    const merged = mergeModelMetadata(this.liveReport?.models, models);
    this.#state = { phase: 'live', contextKey, models: merged, defaultModelId };
    return this.#persist(merged, defaultModelId, contextKey, 'live');
  }

  observeCatalog(observer: () => void): () => void {
    this.observers.add(observer);
    return () => {
      this.observers.delete(observer);
    };
  }

  dispose(): void {
    this.#state = { phase: 'disposed' };
    this.observers.clear();
  }

  async #discoverViaSession(
    signal: AbortSignal,
  ): Promise<{ currentModelId: string | null; models: ACPModel[] }> {
    const launch = await resolveACPLaunchSpec(this.host);
    if (signal.aborted) throw new Error('ACP model discovery aborted.');

    const timeoutMs = this.options.timeoutMs
      ?? (launch.target.method === 'wsl' ? WSL_PROCESS_PROBE_TIMEOUT_MS : DISCOVERY_TIMEOUT_MS);

    const native = (this.options.nativeFactory ?? defaultACPNativeConnectionFactory).create({
      launch,
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      version: this.host.clientVersion ?? '0.0.0',
    });

    const onAbort = () => { void native.shutdown().catch(() => undefined); };
    signal.addEventListener('abort', onAbort, { once: true });
    let timer: number | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = window.setTimeout(() => {
        void native.shutdown().catch(() => undefined);
        reject(new Error(t('settings.acp.discoverModelsFailed')));
      }, timeoutMs);
    });

    try {
      const work = (async () => {
        const initResponse = await native.initialize();
        if (signal.aborted) throw new Error('ACP model discovery aborted.');
        const session = await native.newSession({ cwd: launch.targetCwd, mcpServers: [] });
        if (initResponse.agentCapabilities?.sessionCapabilities?.close && native.isAlive()) {
          await native.closeSession(session.sessionId).catch(() => undefined);
        }
        return readACPSessionModels(session.configOptions, session.models);
      })();

      return await Promise.race([work, timeoutPromise]);
    } finally {
      if (timer !== undefined) window.clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      await native.shutdown().catch(() => undefined);
    }
  }

  async #persist(
    models: ACPModel[],
    defaultModelId: string | null,
    contextKey: string,
    source: 'live' | 'probe',
    signal?: AbortSignal,
  ): Promise<ProviderModelCatalogRefreshResult> {
    let result: ProviderModelCatalogRefreshResult = { changed: false };
    await this.host.updateConfig((config, selection) => {
      const current = decodeACPConfig(config, selection);
      if (this.#state.phase === 'disposed' || signal?.aborted || this.#contextKeyOf(current) !== contextKey) {
        return false;
      }
      if (source === 'probe' && this.liveReport?.contextKey === contextKey) return false;
      const previous = current.currentCatalog;
      const mergedModels = mergeModelMetadata(previous?.models, models);
      const next: ACPCatalogSnapshot = {
        defaultModelId: defaultModelId ?? previous?.defaultModelId ?? null,
        models: mergedModels,
        refreshedAt: Date.now(),
      };
      const isDefaultOnlySelection = current.visibleModels !== null
        && current.visibleModels.length === 1
        && current.visibleModels[0] === ACP_DEFAULT_MODEL_RAW_ID;
      const hadNoDiscoveredModels = (previous?.models.length ?? 0) === 0;
      const adoptVisibleModels = mergedModels.length > 0 && isDefaultOnlySelection && hadNoDiscoveredModels
        ? orderDiscoveredModelIds(mergedModels, next.defaultModelId)
        : undefined;
      const catalogChanged = JSON.stringify([previous?.defaultModelId, previous?.models])
        !== JSON.stringify([next.defaultModelId, next.models]);
      if (!catalogChanged && !adoptVisibleModels) return false;
      updateACPConfig(config, selection, {
        ...(catalogChanged ? { catalogsByHost: { ...current.catalogsByHost, [getInstallationKey()]: next } } : {}),
        ...(adoptVisibleModels ? { visibleModels: adoptVisibleModels } : {}),
      });
      result = { changed: true };
      return true;
    });
    if (result.changed) {
      this.host.notifyChatOptionsChanged();
      for (const observer of this.observers) observer();
    }
    return result;
  }

  #getContextKey(): string {
    return this.#contextKeyOf(decodeACPConfig(this.host.config, this.host.selection));
  }

  #contextKeyOf(settings: ACPProviderSettings): string {
    return computeACPRuntimeInputHash(
      settings,
      this.host.environmentText,
      resolveExecutionTarget({ settings, hostVaultPath: this.host.workingDirectory }),
    );
  }
}

function orderDiscoveredModelIds(
  models: readonly ACPModel[],
  defaultModelId: string | null,
): string[] {
  const ids = models.map(model => model.rawId);
  if (!defaultModelId || !ids.includes(defaultModelId)) return ids;
  return [defaultModelId, ...ids.filter(id => id !== defaultModelId)];
}

function mergeModelMetadata(
  existing: readonly ACPModel[] | undefined,
  incoming: readonly ACPModel[],
): ACPModel[] {
  if (!existing?.length) return [...incoming];
  const byId = new Map(existing.map(model => [model.rawId, model]));
  return incoming.map(model => {
    if (model.reasoningEfforts.length > 0) return model;
    const previous = byId.get(model.rawId);
    return previous?.reasoningEfforts.length
      ? { ...model, reasoningEfforts: previous.reasoningEfforts }
      : model;
  });
}
