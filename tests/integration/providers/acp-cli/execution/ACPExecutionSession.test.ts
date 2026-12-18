// @test-ci {"inputs":["tests/fixtures/providers/acp-cli/FakeACPServer.mjs"],"native":true}
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { collect } from '@test/helpers/async';
import { createProviderHostFixture } from '@test/helpers/providerRuntimeHost';

import { getInstallationKey } from '@/core/device/InstallationKey';
import type {
  ProviderApprovalInteractionRequest,
  ProviderExecutionRequest,
  ProviderExecutionSession,
  ProviderInteractionPort,
  ProviderSessionConfig,
} from '@/core/execution';
import type { ProviderHost } from '@/core/providers/ProviderHost';
import { registerProviderModules } from '@/core/providers/registerProviderModules';
import { TOOL_READ } from '@/core/tools/toolNames';
import { ACPExecutionBackend } from '@/providers/acp-cli/execution/ACPExecutionBackend';
import { ACPConversationHistoryService } from '@/providers/acp-cli/history/ACPConversationHistoryService';
import { ACPHistoryReplayReader } from '@/providers/acp-cli/history/ACPHistoryReplayReader';
import { acpProviderRegistration } from '@/providers/acp-cli/registration';
import { ACPModelCatalog } from '@/providers/acp-cli/runtime/ACPModelCatalog';
import { getACPProviderSettings, updateACPProviderSettings } from '@/providers/acp-cli/settings';
import { claudeProviderRegistration } from '@/providers/claude/registration';

registerProviderModules([claudeProviderRegistration, acpProviderRegistration]);

const FAKE_SERVER_PATH = path.resolve('tests/fixtures/providers/acp-cli/FakeACPServer.mjs');
const sessions: ProviderExecutionSession[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map(session => session.dispose()));
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

async function setupACPFixture(fakeConfig: Record<string, unknown> = {}, overrides: Partial<ProviderHost> = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'claudian-acp-test-'));
  tempDirs.push(dir);
  const logPath = path.join(dir, 'acp-log.jsonl');
  const hostKey = getInstallationKey();

  const { host, dispose } = await createProviderHostFixture({
    overrides: {
      getResolvedProviderCliPath: async () => process.execPath,
      ...overrides,
    },
    settings: {
      providerConfigs: {
        acp: {
          cliArgsByHost: { [hostKey]: JSON.stringify(FAKE_SERVER_PATH) },
          cliPathsByHost: { [hostKey]: process.execPath },
          enabled: true,
          environmentVariables: [
            `FAKE_ACP_CONFIG=${JSON.stringify(fakeConfig)}`,
            `FAKE_ACP_LOG=${logPath}`,
          ].join('\n'),
        },
      },
    },
  });
  onTestFinished(dispose);

  const readLog = async (): Promise<Array<{
    argv?: string[];
    method: string;
    outcome?: unknown;
    params?: Record<string, unknown>;
    toolCallId?: string;
  }>> => {
    const raw = await fs.readFile(logPath, 'utf8').catch(() => '');
    return raw.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  };

  return { host, logPath, readLog };
}

function makeRequest(overrides: Partial<ProviderExecutionRequest> = {}): ProviderExecutionRequest {
  return {
    configuration: {
      permissionMode: 'normal',
      systemInstructions: { instructions: 'Follow vault rules.', kind: 'main-agent' },
    },
    input: [{ text: 'Hello agent', type: 'text' }],
    signal: new AbortController().signal,
    toolPolicy: { kind: 'provider-default' },
    ...overrides,
  };
}

function createInteractionPort(onApproval?: (req: ProviderApprovalInteractionRequest) => string | null): ProviderInteractionPort {
  return {
    askUserQuestion: async req => ({ answers: null, interactionId: req.interactionId }),
    dismissInteraction: () => undefined,
    requestApproval: async req => ({
      interactionId: req.interactionId,
      value: onApproval ? onApproval(req) : req.decisionOptions[0]?.value ?? null,
    }),
  };
}

function makeSessionConfig(
  host: ProviderHost,
  overrides: Partial<ProviderSessionConfig> = {},
): ProviderSessionConfig {
  return {
    interactionPort: createInteractionPort(),
    lifecycle: 'persistent',
    nativePersistence: 'enabled',
    workingDirectory: host.workingDirectory!,
    ...overrides,
  };
}

describe('ACPExecutionSession (real stdio ACP process)', () => {
  it('executes a prompt turn, streams normalized output, captures commands, and closes session on dispose', async () => {
    const { host, readLog } = await setupACPFixture({
      availableCommands: [{ description: 'Compact context', name: 'compact' }],
      configOptions: [
        {
          category: 'model',
          currentValue: 'kiro-auto',
          id: 'model',
          name: 'Model',
          options: [
            { name: 'Kiro Auto', value: 'kiro-auto' },
            { name: 'Claude Sonnet', value: 'claude-sonnet' },
          ],
          type: 'select',
        },
        {
          category: 'thought_level',
          currentValue: 'medium',
          id: 'thought_level',
          name: 'Effort',
          options: [
            { name: 'Medium', value: 'medium' },
            { name: 'High', value: 'high' },
          ],
          type: 'select',
        },
      ],
    });

    const runtimeHost = host.getRuntimeHost('acp');
    const catalog = new ACPModelCatalog(runtimeHost);
    const backend = new ACPExecutionBackend(runtimeHost, { modelSink: catalog });
    const session = backend.createSession(makeSessionConfig(host));
    sessions.push(session);

    const sessionEvents: string[] = [];
    const unsubscribeSessionEvents = session.onEvent(event => {
      sessionEvents.push(event.type);
    });

    const run = session.execute(makeRequest({
      configuration: {
        model: 'acp/claude-sonnet',
        permissionMode: 'normal',
        reasoning: 'high',
        systemInstructions: { instructions: 'Follow vault rules.', kind: 'main-agent' },
      },
    }));
    const events = await collect(run.events);

    expect(events.some(e => e.type === 'user_message_started' && e.content === 'Hello agent')).toBe(true);
    expect(events.some(e => e.type === 'thinking_delta' && e.text === 'Thinking...')).toBe(true);
    expect(events.some(e => e.type === 'tool_started' && e.name === TOOL_READ)).toBe(true);
    expect(events.some(e => e.type === 'tool_completed' && e.content === 'readme content')).toBe(true);
    expect(events.some(e => e.type === 'text_delta' && e.text === 'Done.')).toBe(true);
    expect(events.some(e => e.type === 'usage_updated' && e.usage.contextTokens === 120)).toBe(true);
    expect(events.at(-1)).toMatchObject({ reason: 'completed', type: 'turn_completed' });

    await vi.waitFor(() => {
      expect(session.getCommandSnapshot?.()).toEqual([
        {
          argumentHint: undefined,
          content: '',
          description: 'Compact context',
          id: 'acp:compact',
          name: 'compact',
          source: 'sdk',
        },
      ]);
    });
    expect(sessionEvents).toContain('commands_changed');
    unsubscribeSessionEvents();

    const log = await readLog();
    const promptEntry = log.find(entry => entry.method === 'session/prompt');
    expect(promptEntry?.params?.prompt).toEqual([
      { text: 'Follow vault rules.\n\nHello agent', type: 'text' },
    ]);
    expect(log.filter(entry => entry.method === 'session/set_config_option').map(e => e.params)).toEqual([
      { configId: 'model', sessionId: 'sess-1', value: 'claude-sonnet' },
      { configId: 'thought_level', sessionId: 'sess-1', value: 'high' },
    ]);

    // Second turn with identical instructions does not re-prepend system instructions.
    const secondRun = session.execute(makeRequest({ input: [{ text: 'Follow up', type: 'text' }] }));
    await collect(secondRun.events);
    const logAfterSecond = await readLog();
    const secondPrompt = logAfterSecond.filter(entry => entry.method === 'session/prompt')[1];
    expect(secondPrompt?.params?.prompt).toEqual([{ text: 'Follow up', type: 'text' }]);

    await session.dispose();
    const finalLog = await readLog();
    expect(finalLog.some(entry => entry.method === 'session/close')).toBe(true);
    catalog.dispose();
  });

  it('uses legacy session/set_model when configOptions has no model option, switches between models, and omits switching for acp/default', async () => {
    const { host, readLog } = await setupACPFixture({
      models: {
        availableModels: [
          { modelId: 'kiro-auto', name: 'Kiro Auto' },
          { modelId: 'kiro-pro', name: 'Kiro Pro' },
        ],
        currentModelId: 'kiro-auto',
      },
    });

    const backend = new ACPExecutionBackend(host.getRuntimeHost('acp'));
    const session = backend.createSession(makeSessionConfig(host));
    sessions.push(session);

    await collect(session.execute(makeRequest({
      configuration: {
        model: 'acp/default',
        permissionMode: 'normal',
        systemInstructions: { instructions: 'Sys', kind: 'main-agent' },
      },
    })).events);

    let log = await readLog();
    expect(log.some(e => e.method === 'session/set_model' || e.method === 'session/set_config_option')).toBe(false);

    await collect(session.execute(makeRequest({
      configuration: {
        model: 'acp/kiro-pro',
        permissionMode: 'normal',
        systemInstructions: { instructions: 'Sys', kind: 'main-agent' },
      },
    })).events);

    await collect(session.execute(makeRequest({
      configuration: {
        model: 'acp/kiro-auto',
        permissionMode: 'normal',
        systemInstructions: { instructions: 'Sys', kind: 'main-agent' },
      },
    })).events);

    log = await readLog();
    expect(log.filter(e => e.method === 'session/set_model').map(e => e.params)).toEqual([
      { modelId: 'kiro-pro', sessionId: 'sess-1' },
      { modelId: 'kiro-auto', sessionId: 'sess-1' },
    ]);
  });

  it('enforces permission modes (normal, acceptEdits, yolo) and tool policies (passive, read-only) fail-closed', async () => {
    const { host, readLog } = await setupACPFixture({
      permissionRequests: [
        { toolCall: { kind: 'read', rawInput: { path: 'a.md' }, status: 'pending', title: 'Read', toolCallId: 'p-read' } },
        { toolCall: { kind: 'edit', rawInput: { path: 'a.md' }, status: 'pending', title: 'Edit', toolCallId: 'p-edit' } },
        { toolCall: { kind: 'execute', rawInput: { cmd: 'rm -rf' }, status: 'pending', title: 'Run shell', toolCallId: 'p-exec' } },
      ],
    });
    const backend = new ACPExecutionBackend(host.getRuntimeHost('acp'));

    // 1. Normal mode prompts user for every request
    const normalPrompted: string[] = [];
    const sNormal = backend.createSession(makeSessionConfig(host, {
      interactionPort: createInteractionPort(req => {
        normalPrompted.push(req.toolName);
        return 'deny-1';
      }),
    }));
    sessions.push(sNormal);
    await collect(sNormal.execute(makeRequest()).events);
    expect(normalPrompted).toHaveLength(3);

    // 2. acceptEdits auto-approves read & edit, prompts only execute
    const acceptEditsPrompted: string[] = [];
    const sAcceptEdits = backend.createSession(makeSessionConfig(host, {
      interactionPort: createInteractionPort(req => {
        acceptEditsPrompted.push(req.toolName);
        return 'deny-1';
      }),
    }));
    sessions.push(sAcceptEdits);
    await collect(sAcceptEdits.execute(makeRequest({
      configuration: {
        permissionMode: 'acceptEdits',
        systemInstructions: { instructions: 'Sys', kind: 'main-agent' },
      },
    })).events);
    expect(acceptEditsPrompted).toHaveLength(1);

    // 3. YOLO mode auto-approves all without prompting
    const sYolo = backend.createSession(makeSessionConfig(host, {
      interactionPort: createInteractionPort(() => { throw new Error('Should not prompt in YOLO'); }),
    }));
    sessions.push(sYolo);
    await collect(sYolo.execute(makeRequest({
      configuration: {
        permissionMode: 'yolo',
        systemInstructions: { instructions: 'Sys', kind: 'main-agent' },
      },
    })).events);

    // 4. Passive policy cancels all without prompting
    const sPassive = backend.createSession(makeSessionConfig(host, {
      interactionPort: createInteractionPort(() => { throw new Error('Should not prompt in passive'); }),
    }));
    sessions.push(sPassive);
    await collect(sPassive.execute(makeRequest({ toolPolicy: { kind: 'passive' } })).events);

    // 5. Read-only policy allows read and denies edit & execute without prompting
    const sReadOnly = backend.createSession(makeSessionConfig(host, {
      interactionPort: createInteractionPort(() => { throw new Error('Should not prompt in read-only'); }),
    }));
    sessions.push(sReadOnly);
    await collect(sReadOnly.execute(makeRequest({ toolPolicy: { kind: 'read-only' } })).events);

    const log = await readLog();
    const outcomes = log
      .filter(e => e.method === 'permission_outcome')
      .map(e => ({ outcome: e.outcome, toolCallId: e.toolCallId }));

    expect(outcomes).toEqual([
      // normal
      { outcome: { outcome: { optionId: 'deny-1', outcome: 'selected' } }, toolCallId: 'p-read' },
      { outcome: { outcome: { optionId: 'deny-1', outcome: 'selected' } }, toolCallId: 'p-edit' },
      { outcome: { outcome: { optionId: 'deny-1', outcome: 'selected' } }, toolCallId: 'p-exec' },
      // acceptEdits
      { outcome: { outcome: { optionId: 'allow-1', outcome: 'selected' } }, toolCallId: 'p-read' },
      { outcome: { outcome: { optionId: 'allow-1', outcome: 'selected' } }, toolCallId: 'p-edit' },
      { outcome: { outcome: { optionId: 'deny-1', outcome: 'selected' } }, toolCallId: 'p-exec' },
      // yolo
      { outcome: { outcome: { optionId: 'allow-1', outcome: 'selected' } }, toolCallId: 'p-read' },
      { outcome: { outcome: { optionId: 'allow-1', outcome: 'selected' } }, toolCallId: 'p-edit' },
      { outcome: { outcome: { optionId: 'allow-1', outcome: 'selected' } }, toolCallId: 'p-exec' },
      // passive
      { outcome: { outcome: { outcome: 'cancelled' } }, toolCallId: 'p-read' },
      { outcome: { outcome: { outcome: 'cancelled' } }, toolCallId: 'p-edit' },
      { outcome: { outcome: { outcome: 'cancelled' } }, toolCallId: 'p-exec' },
      // read-only
      { outcome: { outcome: { optionId: 'allow-1', outcome: 'selected' } }, toolCallId: 'p-read' },
      { outcome: { outcome: { outcome: 'cancelled' } }, toolCallId: 'p-edit' },
      { outcome: { outcome: { outcome: 'cancelled' } }, toolCallId: 'p-exec' },
    ]);
  });

  it('supports resume, load fallback, and reports provider-session-missing when unsupported', async () => {
    // Resume supported
    const resumeFixture = await setupACPFixture({ resume: true });
    const sResume = new ACPExecutionBackend(resumeFixture.host.getRuntimeHost('acp')).createSession(
      makeSessionConfig(resumeFixture.host, { resumeSeed: { providerSessionId: 'existing-1' } }),
    );
    sessions.push(sResume);
    await collect(sResume.execute(makeRequest()).events);
    expect((await resumeFixture.readLog()).some(e => e.method === 'session/resume')).toBe(true);

    // Load fallback when resume is unsupported
    const loadFixture = await setupACPFixture({ loadSession: true, resume: false });
    const sLoad = new ACPExecutionBackend(loadFixture.host.getRuntimeHost('acp')).createSession(
      makeSessionConfig(loadFixture.host, { resumeSeed: { providerSessionId: 'existing-load' } }),
    );
    sessions.push(sLoad);
    await collect(sLoad.execute(makeRequest()).events);
    expect((await loadFixture.readLog()).some(e => e.method === 'session/load')).toBe(true);

    // Neither resume nor load supported -> provider-session-missing
    const noResumeFixture = await setupACPFixture({ loadSession: false, resume: false });
    const sMissing = new ACPExecutionBackend(noResumeFixture.host.getRuntimeHost('acp')).createSession(
      makeSessionConfig(noResumeFixture.host, { resumeSeed: { providerSessionId: 'existing-2' } }),
    );
    sessions.push(sMissing);
    const events = await collect(sMissing.execute(makeRequest()).events);
    expect(events.at(-1)).toMatchObject({
      category: 'provider-session-missing',
      type: 'execution_error',
    });
  });

  it('classifies kiro-cli authentication errors and unsupported image attachments', async () => {
    const authFixture = await setupACPFixture({
      authError: 'Authentication required. Not logged in. Set the KIRO_API_KEY environment variable or run `kiro-cli login` first.',
    });
    const sAuth = new ACPExecutionBackend(authFixture.host.getRuntimeHost('acp')).createSession(
      makeSessionConfig(authFixture.host),
    );
    sessions.push(sAuth);
    const authEvents = await collect(sAuth.execute(makeRequest()).events);
    expect(authEvents.at(-1)).toMatchObject({
      category: 'authentication',
      type: 'execution_error',
    });

    const noImageFixture = await setupACPFixture({ image: false });
    const sImg = new ACPExecutionBackend(noImageFixture.host.getRuntimeHost('acp')).createSession(
      makeSessionConfig(noImageFixture.host),
    );
    sessions.push(sImg);
    const imgEvents = await collect(sImg.execute(makeRequest({
      input: [
        { text: 'Check image', type: 'text' },
        {
          image: {
            data: 'AAAA',
            id: 'img-1',
            mediaType: 'image/png',
            name: 'test.png',
            size: 3,
            source: 'paste',
          },
          type: 'image',
        },
      ],
    })).events);
    expect(imgEvents.at(-1)).toMatchObject({
      category: 'configuration',
      type: 'execution_error',
    });
  });

  it('handles cancellation via session/cancel', async () => {
    const { host, readLog } = await setupACPFixture({ hangOnPrompt: true });
    const session = new ACPExecutionBackend(host.getRuntimeHost('acp')).createSession(
      makeSessionConfig(host),
    );
    sessions.push(session);

    const run = session.execute(makeRequest());
    const collectedPromise = collect(run.events);
    await vi.waitFor(async () => {
      const log = await readLog();
      expect(log.some(e => e.method === 'session/prompt')).toBe(true);
    });

    run.cancel();
    const events = await collectedPromise;
    expect(events.at(-1)).toMatchObject({ type: 'cancelled' });
    expect((await readLog()).some(e => e.method === 'session/cancel')).toBe(true);
  });

  it('discovers models via ACPModelCatalog, auto-adopts default selection, notifies observers, and hydrates history when loadSession is supported', async () => {
    const { host } = await setupACPFixture({
      loadSession: true,
      models: {
        availableModels: [
          { description: 'Fast model', modelId: 'kiro-fast', name: 'Kiro Fast' },
          { description: 'Auto router', modelId: 'auto', name: 'Auto' },
        ],
        currentModelId: 'auto',
      },
      replayUpdates: [
        { content: { text: 'Hi', type: 'text' }, messageId: 'u1', sessionUpdate: 'user_message_chunk' },
        { content: { text: 'Hello back', type: 'text' }, messageId: 'a1', sessionUpdate: 'agent_message_chunk' },
      ],
    });
    const runtimeHost = host.getRuntimeHost('acp');
    const catalog = new ACPModelCatalog(runtimeHost);
    const catalogUpdates = vi.fn();
    const unsubscribe = catalog.observeCatalog(catalogUpdates);

    const refreshResult = await catalog.refresh(new AbortController().signal);
    expect(refreshResult).toEqual({ changed: true });
    expect(catalogUpdates).toHaveBeenCalledTimes(1);
    const settingsAfterFirst = getACPProviderSettings(host.settings);
    expect(settingsAfterFirst.currentCatalog?.models).toEqual([
      { description: 'Fast model', displayName: 'Kiro Fast', rawId: 'kiro-fast', reasoningEfforts: [] },
      { description: 'Auto router', displayName: 'Auto', rawId: 'auto', reasoningEfforts: [] },
    ]);
    // Untouched ['default'] selection auto-adopts discovered models with currentModelId first.
    expect(settingsAfterFirst.visibleModels).toEqual(['auto', 'kiro-fast']);

    // Customizing visibleModels is preserved across subsequent catalog updates.
    await host.applyProviderRuntimeSettings(['acp'], settings => {
      updateACPProviderSettings(settings, { visibleModels: ['kiro-fast'] });
    });
    await catalog.mergeLiveModels(
      [
        { displayName: 'Kiro Fast', rawId: 'kiro-fast', reasoningEfforts: [] },
        { displayName: 'Auto', rawId: 'auto', reasoningEfforts: [] },
        { displayName: 'Kiro Pro', rawId: 'kiro-pro', reasoningEfforts: [] },
      ],
      'auto',
    );
    expect(getACPProviderSettings(host.settings).visibleModels).toEqual(['kiro-fast']);
    unsubscribe();
    catalog.dispose();

    const reader = new ACPHistoryReplayReader(runtimeHost);
    const historyService = new ACPConversationHistoryService({ getReplayReader: async () => reader });
    const hydrated = await historyService.hydrateConversationHistory(
      { messages: [], providerState: undefined, resumeAtMessageId: undefined, sessionId: 'sess-replay' },
      host.workingDirectory!,
    );
    expect(hydrated.messages).toHaveLength(2);
    expect(hydrated.messages?.[0]).toMatchObject({ content: 'Hi', role: 'user' });
    expect(hydrated.messages?.[1]).toMatchObject({ content: 'Hello back', role: 'assistant' });
    await reader.dispose();
  });

  it('handles agents with zero advertised models and loadSession=false cleanly', async () => {
    const { host } = await setupACPFixture({ loadSession: false });
    const runtimeHost = host.getRuntimeHost('acp');
    const catalog = new ACPModelCatalog(runtimeHost);
    const refreshResult = await catalog.refresh(new AbortController().signal);
    expect(refreshResult.diagnostics).toBeUndefined();
    catalog.dispose();

    const reader = new ACPHistoryReplayReader(runtimeHost);
    const historyService = new ACPConversationHistoryService({ getReplayReader: async () => reader });
    const hydrated = await historyService.hydrateConversationHistory(
      { messages: [], providerState: undefined, resumeAtMessageId: undefined, sessionId: 'sess-no-load' },
      host.workingDirectory!,
    );
    expect(hydrated).toEqual({});
    await reader.dispose();
  });
});
