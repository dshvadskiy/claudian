import { SESSION_TOOL_MCP_SERVER_NAME } from '@/core/session-tools/sessionToolMCP';
import {
  TOOL_BASH,
  TOOL_CLAUDIAN_SEND_MESSAGE,
  TOOL_EDIT,
  TOOL_GREP,
  TOOL_READ,
  TOOL_WRITE,
} from '@/core/tools/toolNames';
import {
  createACPToolStreamAdapter,
  normalizeACPToolInput,
  normalizeACPToolName,
} from '@/providers/acp-cli/normalization/acpToolNormalization';

describe('ACP tool normalization', () => {
  it('maps ACP kinds, common tool names, and session tool prefixes', () => {
    expect(normalizeACPToolName('read')).toBe(TOOL_READ);
    expect(normalizeACPToolName('fs_read')).toBe(TOOL_READ);
    expect(normalizeACPToolName('edit')).toBe(TOOL_EDIT);
    expect(normalizeACPToolName('write_file')).toBe(TOOL_WRITE);
    expect(normalizeACPToolName('execute')).toBe(TOOL_BASH);
    expect(normalizeACPToolName('search')).toBe(TOOL_GREP);
    expect(normalizeACPToolName(`mcp_${SESSION_TOOL_MCP_SERVER_NAME}_${TOOL_CLAUDIAN_SEND_MESSAGE}`)).toBe(
      TOOL_CLAUDIAN_SEND_MESSAGE,
    );
    expect(normalizeACPToolName('custom_tool')).toBe('custom_tool');
  });

  it('aliases common path and command fields while preserving native input keys', () => {
    expect(normalizeACPToolInput('read', { path: 'notes/a.md', line: 10 })).toEqual({
      file_path: 'notes/a.md',
      line: 10,
      path: 'notes/a.md',
    });
    expect(normalizeACPToolInput('execute', { cmd: 'ls -la' })).toEqual({
      cmd: 'ls -la',
      command: 'ls -la',
    });
  });

  it('prefers ACP kind over title once available', () => {
    const adapter = createACPToolStreamAdapter();
    const [toolUse] = adapter.normalizeToolCall(
      {
        kind: 'read',
        rawInput: { path: 'note.md' },
        status: 'in_progress',
        title: 'Read note.md',
        toolCallId: 'call-1',
      },
      [{
        id: 'call-1',
        input: { path: 'note.md' },
        name: 'Read note.md',
        type: 'tool_use',
      }],
    );

    expect(toolUse).toMatchObject({
      input: { file_path: 'note.md', path: 'note.md' },
      name: TOOL_READ,
      type: 'tool_use',
    });
  });
});
