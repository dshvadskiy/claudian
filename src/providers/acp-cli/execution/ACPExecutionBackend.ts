import type {
  ProviderExecutionBackend,
  ProviderExecutionSession,
  ProviderSessionConfig,
} from '../../../core/execution';
import type { ProviderRuntimeHost } from '../../../core/providers/ProviderRuntimeHost';
import {
  ACPExecutionSession,
  type ACPExecutionSessionOptions,
} from './ACPExecutionSession';

export class ACPExecutionBackend implements ProviderExecutionBackend {
  readonly providerId = 'acp' as const;

  constructor(
    private readonly host: ProviderRuntimeHost,
    private readonly options: ACPExecutionSessionOptions = {},
  ) {}

  createSession(config: ProviderSessionConfig): ProviderExecutionSession {
    return new ACPExecutionSession(this.host, config, this.options);
  }
}
