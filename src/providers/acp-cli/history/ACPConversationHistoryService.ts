import { copyProviderHistoryState } from '@/core/providers/providerHistory';

import type {
  ProviderConversationHistoryService,
  ProviderHistoryInput,
  ProviderHistoryPathContext,
  ProviderHistoryUpdate,
  ProviderSessionBinding,
} from '../../../core/providers/types';
import type { ACPHistoryReplayReader } from './ACPHistoryReplayReader';
import { parseACPReplayHistory } from './ACPHistoryStore';

export interface ACPConversationHistoryServiceOptions {
  readonly getReplayReader: (context?: ProviderHistoryPathContext) => Promise<Pick<ACPHistoryReplayReader, 'read'> | null | undefined>;
}

export class ACPConversationHistoryService implements ProviderConversationHistoryService {
  constructor(private readonly options: ACPConversationHistoryServiceOptions) {}

  resolveSessionIdForConversation(conversation: ProviderSessionBinding | null): string | null {
    return conversation?.sessionId ?? null;
  }

  async hydrateConversationHistory(
    input: ProviderHistoryInput,
    _vaultPath: string | null,
    pathContext?: ProviderHistoryPathContext,
  ): Promise<ProviderHistoryUpdate> {
    const conversation = copyProviderHistoryState(input);
    const sessionId = this.resolveSessionIdForConversation(conversation);
    if (!sessionId) return {};

    await pathContext?.ensureWorkspace?.();
    const reader = await this.options.getReplayReader(pathContext).catch(() => null);
    if (!reader) return {};

    const read = await reader.read(sessionId).catch(() => null);
    if (read?.kind !== 'history') return {};

    const messages = parseACPReplayHistory(sessionId, read.replay);
    return messages.length > 0 ? { messages } : {};
  }

  readNativeHistoryRevision(): Promise<string | null> {
    return Promise.resolve(null);
  }

  buildForkProviderState(): Record<string, unknown> {
    throw new Error('ACP does not support conversation forking.');
  }
}
