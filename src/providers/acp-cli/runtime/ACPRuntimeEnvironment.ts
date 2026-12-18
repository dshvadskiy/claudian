import { getInstallationKey } from '@/core/device/InstallationKey';
import { getEnhancedPath, parseEnvironmentVariables } from '@/core/process/env';
import { resolveExecutionTarget } from '@/core/process/execution-target/ExecutionTargetResolver';
import type { ExecutionTarget } from '@/core/process/execution-target/types';

import { createEnvironmentRuntimeInputFingerprint } from '../../../core/providers/settings/RuntimeInputFingerprint';
import { type ACPProviderSettings, resolveACPCLIArgsText } from '../config';

export function buildACPRuntimeEnv(
  environmentText: string,
  cliPath: string,
  target?: ExecutionTarget,
): Record<string, string> {
  const configured = parseEnvironmentVariables(environmentText);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...configured,
    ...(target?.method === 'wsl' ? {} : { PATH: getEnhancedPath(configured.PATH, cliPath || undefined) }),
  };
  return Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

/** Fingerprint of the launch inputs: this installation's CLI path, arguments, execution target, and environment. */
export function computeACPRuntimeInputHash(
  settings: Pick<ACPProviderSettings, 'cliArgsByHost' | 'cliPathsByHost' | 'installationMethod' | 'wslDistroOverride'>,
  environmentText: string,
  target = resolveExecutionTarget({ settings }),
): string {
  const hostKey = getInstallationKey();
  return createEnvironmentRuntimeInputFingerprint(environmentText, {
    hostnameCliArgs: resolveACPCLIArgsText(settings, hostKey),
    hostnameCliPath: (settings.cliPathsByHost[hostKey] ?? '').trim(),
    target: JSON.stringify(target),
  });
}
