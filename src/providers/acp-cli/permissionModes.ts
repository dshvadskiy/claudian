import {
  buildPermissionModeOptions,
  createPermissionModePolicy,
  type ProviderPermissionModeDefinition,
} from '../../core/providers/permissionModes';
import type { ProviderPermissionModeOption } from '../../core/providers/types';

const ACP_PERMISSION_MODES: readonly ProviderPermissionModeDefinition[] = Object.freeze([
  {
    value: 'normal',
    label: 'Ask',
    description: 'Ask before running tools that require approval.',
  },
  {
    value: 'acceptEdits',
    label: 'Accept edits',
    description: 'Auto-approve file reads and edits; ask for other tools.',
  },
  {
    value: 'yolo',
    label: 'YOLO',
    description: 'Auto-approve all tool permission requests.',
    bypassesApprovals: true,
  },
]);

export const ACP_PERMISSION_MODE_POLICY = createPermissionModePolicy(ACP_PERMISSION_MODES, {
  fallbackValue: 'normal',
  defaultValue: 'normal',
});

export function getACPPermissionModeOptions(): ProviderPermissionModeOption[] {
  return buildPermissionModeOptions(ACP_PERMISSION_MODES);
}

const ACCEPT_EDITS_KINDS = new Set(['read', 'edit', 'search', 'think']);
const READ_ONLY_KINDS = new Set(['read', 'search']);

export function shouldAutoApproveACPPermission(
  permissionMode: string | undefined,
  toolKind: string | null | undefined,
): boolean {
  if (permissionMode === 'yolo') return true;
  if (permissionMode === 'acceptEdits') {
    return typeof toolKind === 'string' && ACCEPT_EDITS_KINDS.has(toolKind);
  }
  return false;
}

export function isReadOnlyACPToolKind(toolKind: string | null | undefined): boolean {
  return typeof toolKind === 'string' && READ_ONLY_KINDS.has(toolKind);
}
