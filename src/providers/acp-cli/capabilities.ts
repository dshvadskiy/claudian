import type { ProviderCapabilities } from '../../core/providers/types';

export const ACP_PROVIDER_CAPABILITIES: Readonly<ProviderCapabilities> = Object.freeze({
  providerId: 'acp',
  supportsNativeHistory: true,
  supportsEphemeralSessions: false,
  supportsFork: false,
  supportsProviderCommands: true,
  supportsImageAttachments: true,
  reasoningControl: 'effort',
});
