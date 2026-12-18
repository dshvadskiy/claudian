import { TOOL_READ } from '@/core/tools/toolNames';
import type { ACPSessionNotification } from '@/providers/acp';
import { parseACPReplayHistory } from '@/providers/acp-cli/history/ACPHistoryStore';

describe('parseACPReplayHistory', () => {
  it('reconstructs user, thinking, text, and tool call blocks from session/load replay', () => {
    const sessionId = 'sess-1';
    const replay: ACPSessionNotification[] = [
      {
        sessionId,
        update: {
          content: { text: 'Inspect note.md', type: 'text' },
          messageId: 'u1',
          sessionUpdate: 'user_message_chunk',
        },
      },
      {
        sessionId,
        update: {
          content: { text: 'Let me read it.', type: 'text' },
          messageId: 'a1',
          sessionUpdate: 'agent_thought_chunk',
        },
      },
      {
        sessionId,
        update: {
          kind: 'read',
          rawInput: { path: 'note.md' },
          sessionUpdate: 'tool_call',
          status: 'in_progress',
          title: 'Read note.md',
          toolCallId: 'tc-1',
        },
      },
      {
        sessionId,
        update: {
          content: [{ content: { text: 'Hello world', type: 'text' }, type: 'content' }],
          sessionUpdate: 'tool_call_update',
          status: 'completed',
          toolCallId: 'tc-1',
        },
      },
      {
        sessionId,
        update: {
          content: { text: 'The note says Hello world.', type: 'text' },
          messageId: 'a1',
          sessionUpdate: 'agent_message_chunk',
        },
      },
    ];

    const messages = parseACPReplayHistory(sessionId, replay);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({
      content: 'Inspect note.md',
      role: 'user',
    });
    expect(messages[1]).toMatchObject({
      content: 'The note says Hello world.',
      contentBlocks: [
        { content: 'Let me read it.', type: 'thinking' },
        { toolId: 'tc-1', type: 'tool_use' },
        { content: 'The note says Hello world.', type: 'text' },
      ],
      role: 'assistant',
      toolCalls: [
        {
          id: 'tc-1',
          input: { file_path: 'note.md', path: 'note.md' },
          name: TOOL_READ,
          result: 'Hello world',
          status: 'completed',
        },
      ],
    });
  });
});
