import { SESSION_TOOL_MCP_SERVER_NAME } from '@/core/session-tools/sessionToolMCP';
import {
  isSessionTool,
  TOOL_BASH,
  TOOL_EDIT,
  TOOL_GLOB,
  TOOL_GREP,
  TOOL_READ,
  TOOL_WEB_FETCH,
  TOOL_WEB_SEARCH,
  TOOL_WRITE,
} from '@/core/tools/toolNames';
import type { ToolResultDetails } from '@/core/types';
import {
  type ACPResolvedToolRawName,
  ACPToolStreamAdapter,
} from '@/providers/acp';
import { isRecord } from '@/utils/plainData';

const ACP_TOOL_NAME_MAP: Readonly<Record<string, string>> = {
  bash: TOOL_BASH,
  edit: TOOL_EDIT,
  edit_file: TOOL_EDIT,
  execute: TOOL_BASH,
  fetch: TOOL_WEB_FETCH,
  file_edit: TOOL_EDIT,
  file_read: TOOL_READ,
  file_write: TOOL_WRITE,
  find: TOOL_GLOB,
  fs_read: TOOL_READ,
  fs_write: TOOL_WRITE,
  glob: TOOL_GLOB,
  grep: TOOL_GREP,
  read: TOOL_READ,
  read_file: TOOL_READ,
  run_command: TOOL_BASH,
  search: TOOL_GREP,
  shell: TOOL_BASH,
  web_fetch: TOOL_WEB_FETCH,
  web_search: TOOL_WEB_SEARCH,
  write: TOOL_WRITE,
  write_file: TOOL_WRITE,
};

const ACP_KIND_TOOL_MAP: Readonly<Record<string, string>> = {
  edit: TOOL_EDIT,
  execute: TOOL_BASH,
  fetch: TOOL_WEB_FETCH,
  read: TOOL_READ,
  search: TOOL_GREP,
};

const SESSION_TOOL_PREFIX = `mcp_${SESSION_TOOL_MCP_SERVER_NAME}_`;

export function normalizeACPToolName(rawName: string): string {
  const trimmed = rawName.trim();
  if (!trimmed) return 'tool';
  if (trimmed.startsWith(SESSION_TOOL_PREFIX)) {
    const sessionTool = trimmed.slice(SESSION_TOOL_PREFIX.length);
    if (isSessionTool(sessionTool)) return sessionTool;
  }
  const lower = trimmed.toLowerCase();
  if (Object.hasOwn(ACP_TOOL_NAME_MAP, lower)) return ACP_TOOL_NAME_MAP[lower];
  if (Object.hasOwn(ACP_KIND_TOOL_MAP, lower)) return ACP_KIND_TOOL_MAP[lower];
  return trimmed;
}

export function normalizeACPToolInput(
  _rawName: string | undefined,
  input: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...input };
  const filePath = pickString(input.file_path, input.path, input.filePath, input.Path);
  if (filePath !== undefined && next.file_path === undefined) {
    next.file_path = filePath;
  }
  const command = pickString(input.command, input.cmd, input.CommandLine);
  if (command !== undefined && next.command === undefined) {
    next.command = command;
  }
  return next;
}

export function createACPToolStreamAdapter(): ACPToolStreamAdapter {
  return new ACPToolStreamAdapter({
    normalizeToolInput(rawName, input) {
      return normalizeACPToolInput(rawName, input);
    },
    normalizeToolName(rawName) {
      return normalizeACPToolName(rawName ?? '');
    },
    normalizeToolResultDetails(): ToolResultDetails | undefined {
      return undefined;
    },
    resolveRawToolName(currentRawName, update) {
      const kind = typeof update.kind === 'string' ? update.kind.trim() : '';
      const title = typeof update.title === 'string' ? update.title.trim() : '';
      if (kind && (!currentRawName || currentRawName.provenance === 'fallback')) {
        return { provenance: 'kind', rawName: kind } satisfies ACPResolvedToolRawName;
      }
      if (title && (!currentRawName || currentRawName.provenance !== 'kind')) {
        return { provenance: 'title', rawName: title } satisfies ACPResolvedToolRawName;
      }
      return currentRawName ?? { provenance: 'fallback', rawName: 'tool' };
    },
  });
}

function pickString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return undefined;
}

export function readACPRequestToolKind(toolCall: unknown): string | null {
  if (!isRecord(toolCall)) return null;
  return typeof toolCall.kind === 'string' && toolCall.kind.trim() ? toolCall.kind.trim().toLowerCase() : null;
}
