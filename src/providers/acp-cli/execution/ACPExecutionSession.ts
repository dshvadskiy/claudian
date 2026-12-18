import { randomUUID } from 'node:crypto';

import { appendExecutionContext } from '@/core/prompt/promptContext';
import { JSONRPCErrorResponse } from '@/core/rpc/JSONRPCTransport';
import { invokeSessionTool } from '@/core/session-tools/invokeSessionTool';
import { SESSION_TOOL_ROUTE_HEADER, type SessionToolRoute } from '@/core/session-tools/SessionToolEndpoint';
import { SESSION_TOOL_MCP_SERVER_NAME } from '@/core/session-tools/sessionToolMCP';
import { createWSLSessionToolRelay } from '@/core/session-tools/WSLSessionToolRelay';
import { isSessionTool } from '@/core/tools/toolNames';
import {
  type ACPAgentCapabilities,
  type ACPContentBlock,
  ACPInteractionController,
  type ACPMCPServer,
  ACPNativeOwnerSlot,
  type ACPPromptResponse,
  ACPRequestedTurn,
  type ACPRequestPermissionRequest,
  type ACPRequestPermissionResponse,
  type ACPSessionConfigOption,
  type ACPSessionModelState,
  type ACPSessionNotification,
  allowACPPermission,
  buildACPUsageInfo,
  CANCELLED_ACP_PERMISSION_RESPONSE,
  normalizeACPAvailableCommands,
} from '@/providers/acp';
import { AsyncDisposal } from '@/utils/AsyncDisposal';

import {
  type ProviderExecutionRequest,
  type ProviderExecutionRun,
  type ProviderExecutionSession,
  type ProviderSessionConfig,
  type ProviderSessionEvent,
  type ProviderSessionInvalidation,
  type ProviderSessionSnapshot,
  type ProviderSessionStatus,
  RequestedRunChannel,
  SessionSnapshotState,
} from '../../../core/execution';
import type { ProviderRuntimeHost } from '../../../core/providers/ProviderRuntimeHost';
import type { SlashCommand } from '../../../core/types';
import {
  ACP_DEFAULT_MODEL_RAW_ID,
  type ACPModel,
  decodeACPModelId,
  findACPModelConfigOption,
  findACPReasoningConfigOption,
  readACPSessionModels,
  readACPThinkingLevels,
} from '../models';
import {
  createACPToolStreamAdapter,
  normalizeACPToolName,
  readACPRequestToolKind,
} from '../normalization/acpToolNormalization';
import {
  isReadOnlyACPToolKind,
  shouldAutoApproveACPPermission,
} from '../permissionModes';
import { resolveACPLaunchSpec } from '../runtime/ACPExecutionContext';
import {
  type ACPNativeConnectionFactory,
  type ACPNativeConnectionLike,
  defaultACPNativeConnectionFactory,
} from './ACPNativeConnection';

export interface ACPLiveModelSink {
  mergeLiveModels(models: ACPModel[], defaultModelId: string | null): Promise<unknown>;
}

export interface ACPExecutionSessionOptions {
  readonly modelSink?: ACPLiveModelSink;
  readonly nativeFactory?: ACPNativeConnectionFactory;
}

interface AgentCapabilityFlags {
  readonly supportsCloseSession: boolean;
  readonly supportsHTTPMCP: boolean;
  readonly supportsImagePrompt: boolean;
  readonly supportsLoadSession: boolean;
  readonly supportsResumeSession: boolean;
}

interface LoadedNativeSession {
  readonly sessionId: string;
}

interface NativeOwner {
  appliedModelId: string | null;
  readonly capabilities: AgentCapabilityFlags;
  readonly commandsBySession: Map<string, SlashCommand[]>;
  configOptions: ACPSessionConfigOption[];
  readonly native: ACPNativeConnectionLike;
  sessionModels: ACPSessionModelState | null | undefined;
  state: { phase: 'initializing' | 'ready' } | { phase: 'loaded'; session: LoadedNativeSession };
  unsubscribe: () => void;
}

interface ActiveExecution {
  readonly abortController: AbortController;
  native:
    | { phase: 'waiting' | 'preparing' }
    | { phase: 'prompting'; response: Promise<ACPPromptResponse> };
  readonly request: ProviderExecutionRequest;
  readonly run: RequestedRunChannel;
  readonly turn: ACPRequestedTurn;
}

const CANCEL_SETTLE_TIMEOUT_MS = 2_000;
const CLOSE_TIMEOUT_MS = 2_000;

const PASSIVE_TOOL_INSTRUCTION = [
  'Do not use any tools for this request.',
  'Answer only from information supplied directly in the prompt.',
].join(' ');

export class ACPExecutionSession implements ProviderExecutionSession {
  readonly providerId = 'acp' as const;
  readonly sessionInstanceId = randomUUID();

  private active: ActiveExecution | null = null;
  private cancellationFlight: Promise<void> | null = null;
  private deliveredInstructions: string | undefined;
  private readonly disposal = new AsyncDisposal();
  private readonly interactionController: ACPInteractionController;
  private readonly nativeSlot = new ACPNativeOwnerSlot<NativeOwner>(async (owner, wasCurrent) => {
    if (wasCurrent) owner.unsubscribe();
    const sessionId = owner.state.phase === 'loaded' ? owner.state.session.sessionId : undefined;
    if (sessionId && owner.capabilities.supportsCloseSession && owner.native.isAlive()) {
      await settleWithin(owner.native.closeSession(sessionId), CLOSE_TIMEOUT_MS);
    }
    await owner.native.shutdown();
  });
  private providerSessionId: string | undefined;
  private sessionToolRoute: Promise<SessionToolRoute> | null = null;
  private readonly state: SessionSnapshotState;

  constructor(
    private readonly host: ProviderRuntimeHost,
    private readonly config: ProviderSessionConfig,
    private readonly options: ACPExecutionSessionOptions = {},
  ) {
    this.providerSessionId = config.resumeSeed?.providerSessionId;
    this.state = new SessionSnapshotState({
      providerId: this.providerId,
      providerState: config.resumeSeed?.providerState ? { ...config.resumeSeed.providerState } : {},
      readProviderSessionId: () => this.providerSessionId,
      sessionInstanceId: this.sessionInstanceId,
    });
    this.interactionController = new ACPInteractionController({
      getTurnId: () => this.active?.run.turnId ?? null,
      interactionPort: config.interactionPort,
      presentPermission: request => {
        const name = normalizeACPToolName(readNativeToolName(request) ?? request.toolCall.title ?? request.toolCall.kind ?? 'tool');
        return { description: request.toolCall.title || name, toolName: name };
      },
      sessionInstanceId: this.sessionInstanceId,
    });
  }

  execute(request: ProviderExecutionRequest): ProviderExecutionRun {
    if (this.disposal.started) throw new Error('ACP execution session is disposed.');
    if (this.active) throw new Error('ACP execution session is already executing.');

    const run = new RequestedRunChannel({
      onCancel: source => { void this.#cancelRun(run, source === 'abort-signal' ? 'aborted' : 'cancelled'); },
      sessionInstanceId: this.sessionInstanceId,
    });
    const active: ActiveExecution = {
      abortController: new AbortController(),
      native: { phase: 'waiting' },
      request,
      run,
      turn: new ACPRequestedTurn({
        run,
        toolStreamAdapter: createACPToolStreamAdapter(),
      }),
    };
    this.active = active;
    this.#updateSnapshot('executing');
    this.#emitCurrentSnapshot();
    run.attachAbortSignal(request.signal);
    if (!run.isCancellationRequested) void this.#performExecution(active);
    return run;
  }

  cancel(): void {
    this.active?.run.cancel();
  }

  getCommandSnapshot(): readonly SlashCommand[] | undefined {
    const sessionId = this.providerSessionId;
    const commands = sessionId ? this.nativeSlot.current?.commandsBySession.get(sessionId) : undefined;
    return commands?.map(command => ({ ...command }));
  }

  getSnapshot(): ProviderSessionSnapshot {
    return this.state.getSnapshot();
  }

  onEvent(listener: (event: ProviderSessionEvent) => void): () => void {
    return this.state.onEvent(listener);
  }

  dispose(): Promise<void> {
    return this.disposal.run(async () => {
      try {
        const active = this.active;
        if (active) await this.#cancelRun(active.run, 'session-disposed');
        if (this.cancellationFlight) await this.cancellationFlight;
        await this.nativeSlot.shutdown();
      } finally {
        const route = await this.sessionToolRoute?.catch(() => null);
        route?.dispose();
        this.interactionController.dispose();
        this.state.clearListeners();
        this.#updateSnapshot('disposed');
      }
    });
  }

  async #performExecution(active: ActiveExecution): Promise<void> {
    let unsubscribeClose: (() => void) | undefined;
    try {
      if (this.cancellationFlight) await this.cancellationFlight;
      if (this.#isCancellationRequested(active)) return;
      active.native = { phase: 'preparing' };
      const owner = await this.#ensureSession(active);
      if (this.#isCancellationRequested(active)) return;

      if (!owner.capabilities.supportsImagePrompt && hasImageAttachment(active.request)) {
        throw new ACPConfigurationError('The configured ACP agent does not support image attachments.');
      }

      await this.#applyConfiguration(owner, active);
      if (this.#isCancellationRequested(active)) return;

      const sessionId = this.providerSessionId!;
      active.turn.beginLiveOutput();

      const closed = new Promise<never>((_resolve, reject) => {
        unsubscribeClose = owner.native.onClose(error => {
          reject(new Error('ACP transport closed', { cause: error }));
        });
      });

      const effectiveInstructions = resolveEffectiveInstructions(active.request);
      const prependInstructions = effectiveInstructions && effectiveInstructions !== this.deliveredInstructions
        ? effectiveInstructions
        : undefined;
      const blocks = buildPromptBlocks(active.request, prependInstructions);
      if (prependInstructions) {
        this.deliveredInstructions = prependInstructions;
      }

      const responsePromise = owner.native.prompt({ prompt: blocks, sessionId });
      active.native = { phase: 'prompting', response: responsePromise };
      active.run.emit({ content: getInputText(active.request), type: 'user_message_started' });

      const response = await Promise.race([closed, responsePromise]);
      if (this.#isCancellationRequested(active)) return;
      this.#finishCompleted(active, response);
    } catch (error) {
      if (this.#isCancellationRequested(active)) return;
      this.#failRecoverable(active, error);
    } finally {
      unsubscribeClose?.();
    }
  }

  async #ensureNative(active: ActiveExecution): Promise<NativeOwner> {
    const started = await this.nativeSlot.ensure(
      owner => owner.state.phase !== 'initializing' && owner.native.isAlive(),
      () => this.#startNative(active),
    );
    this.#throwIfCancellationRequested(active);
    return started;
  }

  async #startNative(active: ActiveExecution): Promise<NativeOwner> {
    const previous = this.nativeSlot.current;
    if (previous) await this.nativeSlot.detach(previous);

    const launch = await resolveACPLaunchSpec(this.host, undefined, this.config.workingDirectory);
    this.#throwIfCancellationRequested(active);

    const native = (this.options.nativeFactory ?? defaultACPNativeConnectionFactory).create({
      launch,
      requestPermission: request => this.#handlePermission(request),
      version: this.host.clientVersion ?? '0.0.0',
    });

    const owner: NativeOwner = {
      appliedModelId: null,
      capabilities: {
        supportsCloseSession: false,
        supportsHTTPMCP: false,
        supportsImagePrompt: true,
        supportsLoadSession: false,
        supportsResumeSession: false,
      },
      commandsBySession: new Map(),
      configOptions: [],
      native,
      sessionModels: undefined,
      state: { phase: 'initializing' },
      unsubscribe: () => {},
    };
    this.nativeSlot.install(owner);

    try {
      const unsubscribeNotifications = native.onNotification(notification => {
        if (this.#isCurrentOwner(owner)) this.#handleNotification(owner, notification);
      });
      owner.unsubscribe = unsubscribeNotifications;

      const initResponse = await native.initialize();
      if (this.disposal.started || !this.#isCurrentOwner(owner)) {
        throw new ACPExecutionCancellationError();
      }
      (owner as { capabilities: AgentCapabilityFlags }).capabilities = readAgentCapabilityFlags(
        initResponse.agentCapabilities,
      );
      owner.state = { phase: 'ready' };
      return owner;
    } catch (error) {
      await this.nativeSlot.detach(owner).catch(() => undefined);
      throw error;
    }
  }

  async #ensureSession(active: ActiveExecution): Promise<NativeOwner> {
    const owner = await this.#ensureNative(active);
    const loaded = owner.state.phase === 'loaded' ? owner.state.session : null;
    if (this.providerSessionId && loaded?.sessionId === this.providerSessionId) {
      return owner;
    }

    const mcpServers = await this.#getMCPServers(owner);
    this.#throwIfCancellationRequested(active);
    const cwd = owner.native.launch.targetCwd;

    let sessionId = this.providerSessionId;
    let configOptions: ACPSessionConfigOption[] | null | undefined;
    let sessionModels: ACPSessionModelState | null | undefined;

    if (sessionId) {
      if (owner.capabilities.supportsResumeSession) {
        const response = await owner.native.resumeSession({ cwd, mcpServers, sessionId });
        this.#throwIfCancellationRequested(active);
        sessionId = response.sessionId ?? sessionId;
        configOptions = response.configOptions;
        sessionModels = response.models;
      } else if (owner.capabilities.supportsLoadSession) {
        const response = await owner.native.loadSession({ cwd, mcpServers, sessionId });
        this.#throwIfCancellationRequested(active);
        sessionId = response.sessionId ?? sessionId;
        configOptions = response.configOptions;
        sessionModels = response.models;
      } else {
        throw new ACPSessionMissingError(
          'This ACP agent does not support resuming saved sessions across restarts.',
        );
      }
    } else {
      const response = await owner.native.newSession({ cwd, mcpServers });
      sessionId = response.sessionId;
      configOptions = response.configOptions;
      sessionModels = response.models;
      this.deliveredInstructions = undefined;
      this.providerSessionId = sessionId;
      this.#emitCurrentSnapshot();
      this.#throwIfCancellationRequested(active);
    }

    this.providerSessionId = sessionId;
    owner.appliedModelId = sessionModels?.currentModelId ?? null;
    owner.sessionModels = sessionModels;
    owner.state = { phase: 'loaded', session: { sessionId } };
    this.#adoptSessionMetadata(owner, configOptions, sessionModels);
    this.#updateSnapshot(this.active ? 'executing' : 'idle');
    this.#emitCurrentSnapshot();
    return owner;
  }

  async #applyConfiguration(owner: NativeOwner, active: ActiveExecution): Promise<void> {
    const sessionId = this.providerSessionId!;
    const { configuration } = active.request;
    const rawModel = configuration.model ? decodeACPModelId(configuration.model) : null;

    if (rawModel && rawModel !== ACP_DEFAULT_MODEL_RAW_ID) {
      const modelOption = findACPModelConfigOption(owner.configOptions);
      if (modelOption) {
        if (modelOption.currentValue !== rawModel) {
          const response = await owner.native.setConfigOption({
            configId: modelOption.id,
            sessionId,
            value: rawModel,
          });
          this.#throwIfCancellationRequested(active);
          owner.appliedModelId = rawModel;
          this.#adoptSessionMetadata(owner, response.configOptions, owner.sessionModels);
        }
      } else if (owner.appliedModelId !== rawModel) {
        await owner.native.setModel({ modelId: rawModel, sessionId });
        this.#throwIfCancellationRequested(active);
        owner.appliedModelId = rawModel;
        if (owner.sessionModels) {
          owner.sessionModels = { ...owner.sessionModels, currentModelId: rawModel };
        }
      }
    }

    const reasoning = configuration.reasoning?.trim();
    if (reasoning) {
      const reasoningOption = findACPReasoningConfigOption(owner.configOptions);
      if (reasoningOption) {
        const supported = readACPThinkingLevels(owner.configOptions);
        if (supported.length > 0 && !supported.some(effort => effort.value === reasoning)) {
          throw new ACPConfigurationError(`ACP agent does not support reasoning level "${reasoning}".`);
        }
        if (reasoningOption.currentValue !== reasoning) {
          const response = await owner.native.setConfigOption({
            configId: reasoningOption.id,
            sessionId,
            value: reasoning,
          });
          this.#throwIfCancellationRequested(active);
          this.#adoptSessionMetadata(owner, response.configOptions, owner.sessionModels);
        }
      }
    }
  }

  #adoptSessionMetadata(
    owner: NativeOwner,
    configOptions: ACPSessionConfigOption[] | null | undefined,
    sessionModels?: ACPSessionModelState | null,
  ): void {
    if (configOptions?.length) {
      owner.configOptions = configOptions;
    }
    if (sessionModels !== undefined) {
      owner.sessionModels = sessionModels;
    }
    const { currentModelId, models } = readACPSessionModels(owner.configOptions, owner.sessionModels);
    if (models.length > 0) {
      void this.options.modelSink?.mergeLiveModels(models, currentModelId).catch(() => undefined);
    }
  }

  async #getMCPServers(owner: NativeOwner): Promise<ACPMCPServer[]> {
    if (!this.config.sessionTools) return [];
    const launch = owner.native.launch;
    if (launch.target.method !== 'wsl' && !owner.capabilities.supportsHTTPMCP) {
      return [];
    }

    this.sessionToolRoute ??= this.host.sessionToolEndpoint.registerMCPRoute(call => {
      const active = this.active;
      return invokeSessionTool(call.name, call.args, {
        port: this.config.sessionTools,
        signal: active ? AbortSignal.any([active.abortController.signal, call.signal]) : AbortSignal.abort(),
        toolPolicy: active?.request.toolPolicy,
      });
    }).then(route => {
      if (this.disposal.started) {
        route.dispose();
        throw new ACPExecutionCancellationError();
      }
      return route;
    }).catch(error => {
      this.sessionToolRoute = null;
      throw error;
    });

    const route = await this.sessionToolRoute;
    if (launch.target.method === 'wsl') {
      const relay = await createWSLSessionToolRelay({
        env: launch.env,
        hostCwd: launch.spawnCwd,
        mode: 'mcp',
        route,
        target: launch.target,
      });
      return [{
        args: relay.args,
        command: relay.command,
        env: Object.entries(relay.env).map(([name, value]) => ({ name, value })),
        name: SESSION_TOOL_MCP_SERVER_NAME,
      }];
    }

    return [{
      headers: [{ name: SESSION_TOOL_ROUTE_HEADER, value: route.routeId }],
      name: SESSION_TOOL_MCP_SERVER_NAME,
      type: 'http',
      url: route.url,
    }];
  }

  #handlePermission(request: ACPRequestPermissionRequest): Promise<ACPRequestPermissionResponse> {
    if (request.sessionId !== this.providerSessionId) {
      return Promise.resolve(CANCELLED_ACP_PERMISSION_RESPONSE);
    }
    const active = this.active;
    if (!active || this.#isCancellationRequested(active)) {
      return Promise.resolve(CANCELLED_ACP_PERMISSION_RESPONSE);
    }

    const policy = active.request.toolPolicy.kind;
    const toolKind = readACPRequestToolKind(request.toolCall);
    if (policy === 'passive') {
      return Promise.resolve(CANCELLED_ACP_PERMISSION_RESPONSE);
    }
    if (policy === 'read-only') {
      return Promise.resolve(
        isReadOnlyACPToolKind(toolKind)
          ? allowACPPermission(request.options)
          : CANCELLED_ACP_PERMISSION_RESPONSE,
      );
    }

    const toolName = normalizeACPToolName(
      readNativeToolName(request) ?? request.toolCall.title ?? request.toolCall.kind ?? '',
    );
    if (isSessionTool(toolName)) {
      return Promise.resolve(
        this.config.sessionTools
          ? allowACPPermission(request.options)
          : CANCELLED_ACP_PERMISSION_RESPONSE,
      );
    }

    if (shouldAutoApproveACPPermission(active.request.configuration.permissionMode, toolKind)) {
      return Promise.resolve(allowACPPermission(request.options));
    }

    return this.interactionController.requestPermission(request, active.abortController.signal);
  }

  #handleNotification(owner: NativeOwner, notification: ACPSessionNotification): void {
    if (notification.update.sessionUpdate === 'available_commands_update') {
      owner.commandsBySession.set(
        notification.sessionId,
        normalizeACPAvailableCommands(notification.update.availableCommands),
      );
      if (notification.sessionId === this.providerSessionId) {
        this.state.emit({ type: 'commands_changed' });
      }
      return;
    }

    if (notification.sessionId !== this.providerSessionId) return;

    const update = notification.update;
    if (update.sessionUpdate === 'user_message_chunk' || update.sessionUpdate === 'session_info_update') {
      return;
    }

    if (update.sessionUpdate === 'tool_call_update' && (update.status === 'completed' || update.status === 'failed')) {
      this.interactionController.dismissToolCall(update.toolCallId);
    }

    const active = this.active;
    if (!active || this.#isCancellationRequested(active)) return;

    const metadata = active.turn.handleUpdate(update);
    if (metadata?.type === 'config_options') {
      this.#adoptSessionMetadata(owner, metadata.configOptions, owner.sessionModels);
    }
  }

  #finishCompleted(active: ActiveExecution, response: ACPPromptResponse): void {
    active.turn.accept();
    const contextUsage = active.turn.contextUsage;
    if (response.usage || contextUsage) {
      const model = active.request.configuration.model
        ? decodeACPModelId(active.request.configuration.model) ?? undefined
        : undefined;
      const usage = buildACPUsageInfo({
        contextWindow: contextUsage,
        model,
        promptUsage: response.usage,
      });
      if (usage) active.run.emit({ type: 'usage_updated', usage });
    }
    this.#updateSnapshot('idle');
    this.#emitCurrentSnapshot();
    active.abortController.abort();
    this.#endRun(active, {
      providerPayload: response,
      reason: response.stopReason === 'max_tokens'
        ? 'max-tokens'
        : response.stopReason === 'end_turn'
          ? 'completed'
          : 'provider-ended',
      type: 'turn_completed',
    });
  }

  #failRecoverable(active: ActiveExecution, error: unknown): void {
    const category = classifyError(error);
    const message = error instanceof Error ? error.message : String(error);
    this.#updateSnapshot('invalidated', {
      message,
      reason: category === 'provider-session-missing'
        ? 'provider-session-missing'
        : category === 'transport'
          ? 'transport-closed'
          : 'provider-error',
      recoverable: true,
    });
    this.#emitCurrentSnapshot();
    active.abortController.abort();
    this.#endRun(active, {
      category,
      message,
      recoverable: true,
      type: 'execution_error',
    });
  }

  async #cancelRun(run: RequestedRunChannel, reason: string): Promise<void> {
    const active = this.active;
    if (!active || active.run !== run || run.isTerminal) return;
    if (this.cancellationFlight) return this.cancellationFlight;

    this.#updateSnapshot('cancelling');
    this.#emitCurrentSnapshot();
    active.abortController.abort();
    this.interactionController.dismissAll('cancelled');

    const owner = this.nativeSlot.current;
    const sessionId = this.providerSessionId;
    this.cancellationFlight = (async () => {
      try {
        const responsePromise = active.native.phase === 'prompting' ? active.native.response : null;
        if (owner && sessionId && responsePromise) {
          owner.native.cancel(sessionId);
          const settled = await settleWithin(responsePromise, CANCEL_SETTLE_TIMEOUT_MS);
          if (!settled) await this.nativeSlot.shutdown();
          else if (await responsePromise.then(() => true, () => false)) active.turn.accept();
        } else if (active.native.phase !== 'waiting') {
          await this.nativeSlot.shutdown();
        }
      } catch {
        // Teardown failure cannot replace the already-requested cancellation terminal.
      } finally {
        if (!this.disposal.started) {
          this.#updateSnapshot('idle');
          this.#emitCurrentSnapshot();
        }
        this.#endRun(active, { reason, type: 'cancelled' });
      }
    })().finally(() => { this.cancellationFlight = null; });

    return this.cancellationFlight;
  }

  #endRun(active: ActiveExecution, terminal: Parameters<RequestedRunChannel['finish']>[0]): void {
    active.run.finish(terminal);
    active.turn.dispose();
    if (this.active === active) this.active = null;
  }

  #isCancellationRequested(active: ActiveExecution): boolean {
    return this.disposal.started || active.run.isCancellationRequested || this.active !== active || active.run.isTerminal;
  }

  #throwIfCancellationRequested(active: ActiveExecution): void {
    if (this.#isCancellationRequested(active)) throw new ACPExecutionCancellationError();
  }

  #isCurrentOwner(owner: NativeOwner): boolean {
    return !this.disposal.started && this.nativeSlot.isCurrent(owner);
  }

  #updateSnapshot(status: ProviderSessionStatus, invalidation?: ProviderSessionInvalidation): void {
    if (status === 'invalidated') this.state.invalidate(invalidation!);
    else this.state.setStatus(status);
  }

  #emitCurrentSnapshot(): void {
    const active = this.active;
    const event = { snapshot: this.state.getSnapshot(), type: 'session_state_changed' as const };
    if (active && !active.run.isTerminal) {
      active.run.emit(event);
      return;
    }
    this.state.emit(event);
  }
}

class ACPExecutionCancellationError extends Error {
  constructor() {
    super('ACP execution was cancelled.');
    this.name = 'ACPExecutionCancellationError';
  }
}

class ACPSessionMissingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ACPSessionMissingError';
  }
}

class ACPConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ACPConfigurationError';
  }
}

function readAgentCapabilityFlags(capabilities: ACPAgentCapabilities | undefined): AgentCapabilityFlags {
  return {
    supportsCloseSession: Boolean(capabilities?.sessionCapabilities?.close),
    supportsHTTPMCP: capabilities?.mcpCapabilities?.http === true,
    supportsImagePrompt: capabilities?.promptCapabilities?.image !== false,
    supportsLoadSession: capabilities?.loadSession === true,
    supportsResumeSession: Boolean(capabilities?.sessionCapabilities?.resume),
  };
}

function readNativeToolName(request: ACPRequestPermissionRequest): string | undefined {
  const name = (request.toolCall as { name?: unknown }).name;
  return typeof name === 'string' && name.trim() ? name.trim() : undefined;
}

function resolveEffectiveInstructions(request: ProviderExecutionRequest): string {
  const instructions = request.configuration.systemInstructions.instructions.trim();
  if (request.toolPolicy.kind !== 'passive') return instructions;
  return instructions ? `${instructions}\n\n${PASSIVE_TOOL_INSTRUCTION}` : PASSIVE_TOOL_INSTRUCTION;
}

function getInputText(request: ProviderExecutionRequest): string {
  return request.input.filter(block => block.type === 'text').map(block => block.text).join('\n');
}

function hasImageAttachment(request: ProviderExecutionRequest): boolean {
  return request.input.some(block => block.type === 'image' && Boolean(block.image.data));
}

function buildPromptBlocks(request: ProviderExecutionRequest, instructions?: string): ACPContentBlock[] {
  const blocks: ACPContentBlock[] = [];
  const rawText = appendExecutionContext(getInputText(request), request.context);
  const text = instructions ? (rawText ? `${instructions}\n\n${rawText}` : instructions) : rawText;
  if (text) blocks.push({ text, type: 'text' });
  for (const block of request.input) {
    if (block.type === 'image' && block.image.data) {
      blocks.push({ data: block.image.data, mimeType: block.image.mediaType, type: 'image' });
    }
  }
  return blocks;
}

async function settleWithin(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  let timer: number | undefined;
  const timeout = new Promise<false>(resolve => { timer = window.setTimeout(() => resolve(false), timeoutMs); });
  try {
    return await Promise.race([promise.then(() => true, () => true), timeout]);
  } finally {
    window.clearTimeout(timer);
  }
}

function classifyError(
  error: unknown,
): 'authentication' | 'configuration' | 'provider-session-missing' | 'transport' | 'unknown' {
  if (error instanceof ACPSessionMissingError) return 'provider-session-missing';
  if (error instanceof ACPConfigurationError) return 'configuration';
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  if (
    (error instanceof JSONRPCErrorResponse && error.code === -32000 && /auth|log[ -]?in|sign[ -]?in|credential/.test(message))
    || /auth|sign[ -]?in|log[ -]?in|credential/.test(message)
  ) {
    return 'authentication';
  }
  if (message.includes('session') && (message.includes('not found') || message.includes('missing'))) {
    return 'provider-session-missing';
  }
  if (message.includes('transport') || message.includes('closed')) return 'transport';
  if (message.includes('model') || message.includes('reasoning') || message.includes('config')) return 'configuration';
  return 'unknown';
}
