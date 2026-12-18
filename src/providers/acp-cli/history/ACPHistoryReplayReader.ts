import { buildTargetLaunchSpec } from '@/core/process/execution-target/TargetLaunchSpec';
import { ProviderTransitionFence } from '@/core/providers/metadata/ProviderTransitionFence';
import type { ProviderRuntimeHost } from '@/core/providers/ProviderRuntimeHost';
import type { ACPSessionNotification } from '@/providers/acp';

import {
  type ACPNativeConnectionFactory,
  type ACPNativeConnectionLike,
  defaultACPNativeConnectionFactory,
} from '../execution/ACPNativeConnection';
import { resolveACPExecutionContext } from '../runtime/ACPExecutionContext';

const DEFAULT_IDLE_MS = 60_000;
const DISPOSED_REASON = 'ACP history reader is disposed.';

export type ACPReplayRead =
  | { readonly kind: 'history'; readonly replay: readonly ACPSessionNotification[] }
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'unavailable'; readonly reason: string };

interface ReaderProcess {
  readonly collectors: Map<string, ACPSessionNotification[]>;
  readonly cwd: string;
  readonly key: string;
  readonly native: ACPNativeConnectionLike;
  state:
    | { phase: 'starting'; ready: Promise<void> }
    | { phase: 'reading'; count: number }
    | { phase: 'idle'; timer: number }
    | { phase: 'retiring'; completion: Promise<void> };
  supportsCloseSession: boolean;
  supportsLoadSession: boolean;
  unsubscribe(): void;
}

/**
 * Reads ACP native history via `session/load` when the configured agent advertises `loadSession`.
 */
export class ACPHistoryReplayReader {
  #current: ReaderProcess | null = null;
  readonly #sessionReads = new Map<string, Promise<ACPReplayRead>>();
  readonly #transitionFence = new ProviderTransitionFence({ abortMessage: DISPOSED_REASON });

  constructor(
    private readonly host: ProviderRuntimeHost,
    private readonly options: {
      readonly idleMs?: number;
      readonly nativeFactory?: ACPNativeConnectionFactory;
    } = {},
  ) {}

  async read(sessionId: string): Promise<ACPReplayRead> {
    if (this.#transitionFence.isUnavailable() && !await this.#transitionFence.waitUntilAvailable()) {
      return { kind: 'unavailable', reason: DISPOSED_REASON };
    }
    const previous = this.#sessionReads.get(sessionId);
    const read = (previous ?? Promise.resolve()).then(() => this.#read(sessionId));
    this.#sessionReads.set(sessionId, read);
    try {
      return await read;
    } finally {
      if (this.#sessionReads.get(sessionId) === read) this.#sessionReads.delete(sessionId);
    }
  }

  beginEnvironmentTransition(): void {
    this.#transitionFence.beginTransition();
    void this.#retire(this.#current);
  }

  quiesceForEnvironmentChange(): Promise<void> {
    return this.#retire(this.#current);
  }

  endEnvironmentTransition(): void {
    this.#transitionFence.endTransition();
  }

  dispose(): Promise<void> {
    this.#transitionFence.dispose();
    return this.#retire(this.#current);
  }

  async #read(sessionId: string): Promise<ACPReplayRead> {
    let reader: ReaderProcess;
    try {
      reader = await this.#acquire();
    } catch (error) {
      return { kind: 'unavailable', reason: error instanceof Error ? error.message : String(error) };
    }
    if (reader !== this.#current || reader.state.phase === 'retiring') {
      return { kind: 'unavailable', reason: DISPOSED_REASON };
    }
    if (reader.state.phase === 'idle') window.clearTimeout(reader.state.timer);
    if (reader.state.phase === 'reading') reader.state.count += 1;
    else reader.state = { count: 1, phase: 'reading' };

    if (!reader.supportsLoadSession) {
      this.#releaseRead(reader);
      return { kind: 'unsupported' };
    }

    const replay: ACPSessionNotification[] = [];
    reader.collectors.set(sessionId, replay);
    try {
      await reader.native.loadSession({ cwd: reader.cwd, mcpServers: [], sessionId });
      return { kind: 'history', replay };
    } catch (error) {
      return { kind: 'unavailable', reason: error instanceof Error ? error.message : String(error) };
    } finally {
      reader.collectors.delete(sessionId);
      if (reader.supportsCloseSession && reader.native.isAlive()) {
        await reader.native.closeSession(sessionId).catch(() => undefined);
      }
      this.#releaseRead(reader);
    }
  }

  #releaseRead(reader: ReaderProcess): void {
    if (this.#current !== reader || reader.state.phase !== 'reading' || --reader.state.count !== 0) return;
    const timer = window.setTimeout(() => { void this.#retire(reader); }, this.options.idleMs ?? DEFAULT_IDLE_MS);
    reader.state = { phase: 'idle', timer };
  }

  async #acquire(): Promise<ReaderProcess> {
    if (this.#transitionFence.isUnavailable() && !await this.#transitionFence.waitUntilAvailable()) {
      throw new Error(DISPOSED_REASON);
    }
    const context = await resolveACPExecutionContext(this.host);
    const launch = buildTargetLaunchSpec(context);
    const key = JSON.stringify([launch.command, launch.args, launch.env, launch.spawnCwd, launch.targetCwd]);
    const current = this.#current;
    if (current) {
      if (current.state.phase === 'retiring' || current.key !== key || !current.native.isAlive()) {
        await this.#retire(current);
        return this.#acquire();
      }
      if (current.state.phase === 'starting') await current.state.ready;
      return current;
    }
    if (this.#transitionFence.isUnavailable()) throw new Error(DISPOSED_REASON);

    const native = (this.options.nativeFactory ?? defaultACPNativeConnectionFactory).create({
      launch,
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      version: this.host.clientVersion ?? '0.0.0',
    });

    const collectors = new Map<string, ACPSessionNotification[]>();
    const unsubscribeNotifications = native.onNotification(notification => {
      collectors.get(notification.sessionId)?.push(notification);
    });
    const ready = native.initialize().then(response => {
      reader.supportsLoadSession = response.agentCapabilities?.loadSession === true;
      reader.supportsCloseSession = Boolean(response.agentCapabilities?.sessionCapabilities?.close);
    });
    const unsubscribeClose = native.onClose(() => {
      if (this.#current === reader) this.#current = null;
    });
    const reader: ReaderProcess = {
      collectors,
      cwd: launch.targetCwd,
      key,
      native,
      state: { phase: 'starting', ready },
      supportsCloseSession: false,
      supportsLoadSession: false,
      unsubscribe: () => {
        unsubscribeNotifications();
        unsubscribeClose();
      },
    };
    this.#current = reader;
    try {
      await ready;
    } catch (error) {
      await this.#retire(reader);
      throw error;
    }
    return reader;
  }

  #retire(reader: ReaderProcess | null): Promise<void> {
    if (!reader) return Promise.resolve();
    if (reader.state.phase === 'retiring') return reader.state.completion;
    if (reader.state.phase === 'idle') window.clearTimeout(reader.state.timer);
    reader.unsubscribe();
    const completion = reader.native.shutdown().catch(() => undefined).finally(() => {
      if (this.#current === reader) this.#current = null;
    });
    reader.state = { completion, phase: 'retiring' };
    return completion;
  }
}
