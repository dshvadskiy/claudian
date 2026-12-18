import { applyToolResultPresentation } from '@/core/tools/toolResultDetails';
import type { ChatMessage, ContentBlock, ToolCallInfo } from '@/core/types';
import {
  type ACPSessionNotification,
  ACPSessionUpdateNormalizer,
} from '@/providers/acp';

import { createACPToolStreamAdapter } from '../normalization/acpToolNormalization';

interface PendingAssistant {
  content: string;
  contentBlocks: ContentBlock[];
  toolCalls: ToolCallInfo[];
  toolIndexById: Map<string, number>;
}

/**
 * Reconstructs `ChatMessage[]` from ACP `session/load` replayed notifications.
 */
export function parseACPReplayHistory(
  sessionId: string,
  replay: readonly ACPSessionNotification[],
): ChatMessage[] {
  const normalizer = new ACPSessionUpdateNormalizer();
  const toolAdapter = createACPToolStreamAdapter();
  const messages: ChatMessage[] = [];
  let messageSeq = 0;
  let pendingUser: { content: string } | null = null;
  let pendingAssistant: PendingAssistant | null = null;

  const flushUser = (): void => {
    if (!pendingUser) return;
    if (pendingUser.content) {
      messages.push({
        content: pendingUser.content,
        id: `acp:${sessionId}:${++messageSeq}`,
        role: 'user',
        timestamp: 0,
      });
    }
    pendingUser = null;
  };

  const ensureAssistant = (): PendingAssistant => {
    flushUser();
    if (!pendingAssistant) {
      pendingAssistant = {
        content: '',
        contentBlocks: [],
        toolCalls: [],
        toolIndexById: new Map(),
      };
    }
    return pendingAssistant;
  };

  const flushAssistant = (): void => {
    if (!pendingAssistant) return;
    if (pendingAssistant.content || pendingAssistant.contentBlocks.length > 0 || pendingAssistant.toolCalls.length > 0) {
      messages.push({
        content: pendingAssistant.content,
        ...(pendingAssistant.contentBlocks.length > 0 ? { contentBlocks: pendingAssistant.contentBlocks } : {}),
        id: `acp:${sessionId}:${++messageSeq}`,
        role: 'assistant',
        timestamp: 0,
        ...(pendingAssistant.toolCalls.length > 0 ? { toolCalls: pendingAssistant.toolCalls } : {}),
      });
    }
    pendingAssistant = null;
  };

  for (const notification of replay) {
    if (notification.sessionId !== sessionId) continue;
    const normalized = normalizer.normalizeUnknown(notification.update);
    if (normalized.type === 'message_chunk') {
      if (normalized.role === 'user') {
        flushAssistant();
        for (const chunk of normalized.streamChunks) {
          if (chunk.type === 'user_message_start') {
            flushUser();
            pendingUser = { content: chunk.content ?? '' };
          }
        }
        // Fallback if a user_message_chunk had no user_message_start (anonymous follow-up chunk)
        if (!pendingUser) pendingUser = { content: '' };
        const text = normalized.content.type === 'text' ? normalized.content.text : '';
        if (text && !normalized.streamChunks.some(chunk => chunk.type === 'user_message_start' && chunk.content === text)) {
          pendingUser.content += text;
        }
        continue;
      }

      const assistant = ensureAssistant();
      for (const chunk of normalized.streamChunks) {
        if (chunk.type === 'text' && chunk.content) {
          assistant.content += chunk.content;
          appendTextBlock(assistant.contentBlocks, 'text', chunk.content);
        } else if (chunk.type === 'thinking' && chunk.content) {
          appendTextBlock(assistant.contentBlocks, 'thinking', chunk.content);
        }
      }
      continue;
    }

    if (normalized.type === 'tool_call' || normalized.type === 'tool_call_update') {
      const assistant = ensureAssistant();
      const chunks = normalized.type === 'tool_call'
        ? toolAdapter.normalizeToolCall(normalized.toolCall, normalized.streamChunks)
        : toolAdapter.normalizeToolCallUpdate(normalized.toolCallUpdate, normalized.streamChunks);

      for (const chunk of chunks) {
        if (chunk.type === 'tool_use') {
          const existingIndex = assistant.toolIndexById.get(chunk.id);
          if (existingIndex === undefined) {
            assistant.toolIndexById.set(chunk.id, assistant.toolCalls.length);
            assistant.toolCalls.push({
              id: chunk.id,
              input: chunk.input,
              name: chunk.name,
              status: 'running',
            });
            assistant.contentBlocks.push({ toolId: chunk.id, type: 'tool_use' });
          } else {
            const existing = assistant.toolCalls[existingIndex];
            existing.input = chunk.input;
            existing.name = chunk.name;
          }
        } else if (chunk.type === 'tool_output') {
          const existingIndex = assistant.toolIndexById.get(chunk.id);
          if (existingIndex !== undefined) {
            const existing = assistant.toolCalls[existingIndex];
            existing.result = `${existing.result ?? ''}${chunk.content}`;
          }
        } else if (chunk.type === 'tool_result') {
          const existingIndex = assistant.toolIndexById.get(chunk.id);
          if (existingIndex !== undefined) {
            const existing = assistant.toolCalls[existingIndex];
            existing.isExpanded = false;
            existing.result = chunk.content;
            existing.status = chunk.isError ? 'error' : 'completed';
            if (chunk.resultDetails) {
              applyToolResultPresentation(existing, chunk.resultDetails);
              if (chunk.resultDetails.diff) {
                existing.diffData = {
                  diffLines: chunk.resultDetails.diff.diffLines,
                  filePath: chunk.resultDetails.diff.filePath ?? '',
                  stats: chunk.resultDetails.diff.stats,
                };
              }
            }
          }
        }
      }
    }
  }

  flushUser();
  flushAssistant();
  return messages;
}

function appendTextBlock(
  blocks: ContentBlock[],
  type: 'text' | 'thinking',
  delta: string,
): void {
  const last = blocks[blocks.length - 1];
  if (last && last.type === type) {
    last.content += delta;
    return;
  }
  blocks.push({ content: delta, type });
}
