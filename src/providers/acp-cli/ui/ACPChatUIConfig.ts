import type { ProviderChatUIConfig } from '../../../core/providers/types';
import { ACP_PROVIDER_ICON } from '../../../shared/icons';
import { acpModelPolicy } from '../ACPModelPolicy';
import { getACPPermissionModeOptions } from '../permissionModes';

export const acpChatUIConfig: ProviderChatUIConfig = {
  ...acpModelPolicy,
  getPermissionModeOptions: getACPPermissionModeOptions,
  getProviderIcon() {
    return ACP_PROVIDER_ICON;
  },
};
