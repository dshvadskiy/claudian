#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

if (process.argv.includes('--version')) {
  process.stdout.write('fake-acp 1.2.3\n');
  process.exit(0);
}

const config = process.env.FAKE_ACP_CONFIG ? JSON.parse(process.env.FAKE_ACP_CONFIG) : {};
const logPath = process.env.FAKE_ACP_LOG || '';

function record(entry) {
  if (!logPath) return;
  appendFileSync(logPath, `${JSON.stringify(entry)}\n`, 'utf8');
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

let nextClientRequestId = 1;
const pendingClientRequests = new Map();
let activePromptCancel = null;
let sessionCounter = 0;

let configOptions = config.configOptions ? structuredClone(config.configOptions) : null;
const modelsState = config.models ? structuredClone(config.models) : null;

function callClient(method, params) {
  const id = `srv-${nextClientRequestId++}`;
  return new Promise((resolve, reject) => {
    pendingClientRequests.set(id, { resolve, reject });
    send({ id, jsonrpc: '2.0', method, params });
  });
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }

  if (msg.id !== undefined && msg.method === undefined) {
    const pending = pendingClientRequests.get(msg.id);
    if (pending) {
      pendingClientRequests.delete(msg.id);
      if (msg.error) pending.reject(new Error(msg.error.message || 'Client error'));
      else pending.resolve(msg.result);
    }
    return;
  }

  record({ argv: process.argv.slice(2), method: msg.method, params: msg.params });

  if (msg.method === 'session/cancel') {
    activePromptCancel?.();
    return;
  }

  if (msg.id === undefined) return;

  try {
    const result = await handleRequest(msg.method, msg.params || {});
    send({ id: msg.id, jsonrpc: '2.0', result });
  } catch (error) {
    send({
      error: {
        code: typeof error.code === 'number' ? error.code : -32000,
        message: error.message || String(error),
      },
      id: msg.id,
      jsonrpc: '2.0',
    });
  }
});

async function handleRequest(method, params) {
  switch (method) {
    case 'initialize':
      return {
        agentCapabilities: {
          loadSession: config.loadSession === true,
          mcpCapabilities: { http: config.httpMcp === true, sse: false },
          promptCapabilities: { image: config.image !== false },
          sessionCapabilities: {
            ...(config.close !== false ? { close: {} } : {}),
            ...(config.resume === true ? { resume: {} } : {}),
          },
        },
        agentInfo: { name: 'fake-acp', version: '1.2.3' },
        protocolVersion: 1,
      };

    case 'session/new': {
      if (config.authError) {
        const err = new Error(config.authError);
        err.code = -32000;
        throw err;
      }
      const sessionId = config.sessionId || `sess-${++sessionCounter}`;
      if (Array.isArray(config.availableCommands)) {
        setTimeout(() => {
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId,
              update: {
                availableCommands: config.availableCommands,
                sessionUpdate: 'available_commands_update',
              },
            },
          });
        }, 10);
      }
      return {
        ...(configOptions ? { configOptions } : {}),
        ...(modelsState ? { models: modelsState } : {}),
        sessionId,
      };
    }

    case 'session/resume':
      return {
        ...(configOptions ? { configOptions } : {}),
        ...(modelsState ? { models: modelsState } : {}),
        sessionId: params.sessionId,
      };

    case 'session/load': {
      const sessionId = params.sessionId;
      for (const update of config.replayUpdates || []) {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId, update },
        });
      }
      return {
        ...(configOptions ? { configOptions } : {}),
        ...(modelsState ? { models: modelsState } : {}),
        sessionId,
      };
    }

    case 'session/close':
      return {};

    case 'session/set_config_option': {
      if (Array.isArray(configOptions)) {
        configOptions = configOptions.map((opt) => (
          opt.id === params.configId ? { ...opt, currentValue: params.value } : opt
        ));
      }
      return { configOptions: configOptions || [] };
    }

    case 'session/set_model':
      if (modelsState) modelsState.currentModelId = params.modelId;
      return {};

    case 'session/prompt': {
      const sessionId = params.sessionId;
      if (config.hangOnPrompt) {
        return await new Promise((resolve) => {
          activePromptCancel = () => {
            if (!config.ignoreCancel) {
              resolve({ stopReason: 'cancelled' });
            }
          };
        });
      }

      const permissionRequests = Array.isArray(config.permissionRequests)
        ? config.permissionRequests
        : (config.permissionRequest ? [config.permissionRequest] : []);
      for (const req of permissionRequests) {
        const toolCall = req.toolCall || {
          kind: 'execute',
          rawInput: { cmd: 'echo hi' },
          status: 'pending',
          title: 'Run shell',
          toolCallId: 'perm-tc-1',
        };
        const options = req.options || [
          { kind: 'allow_once', name: 'Allow once', optionId: 'allow-1' },
          { kind: 'reject_once', name: 'Deny', optionId: 'deny-1' },
        ];
        const permissionResult = await callClient('session/request_permission', {
          options,
          sessionId,
          toolCall,
        });
        record({ method: 'permission_outcome', outcome: permissionResult, toolCallId: toolCall.toolCallId });
      }

      const promptUpdates = config.promptUpdates || [
        { content: { text: 'Thinking...', type: 'text' }, sessionUpdate: 'agent_thought_chunk' },
        {
          kind: 'read',
          rawInput: { path: 'README.md' },
          sessionUpdate: 'tool_call',
          status: 'in_progress',
          title: 'Read README.md',
          toolCallId: 'tc-read-1',
        },
        {
          content: [{ content: { text: 'readme content', type: 'text' }, type: 'content' }],
          sessionUpdate: 'tool_call_update',
          status: 'completed',
          toolCallId: 'tc-read-1',
        },
        { content: { text: 'Done.', type: 'text' }, sessionUpdate: 'agent_message_chunk' },
        { sessionUpdate: 'usage_update', size: 1000, used: 120 },
      ];

      for (const update of promptUpdates) {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId, update },
        });
      }

      return {
        stopReason: 'end_turn',
        usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
      };
    }

    default:
      throw new Error(`Unsupported method: ${method}`);
  }
}
