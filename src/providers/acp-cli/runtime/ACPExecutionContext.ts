import { resolveExecutionTargetAsync } from '@/core/process/execution-target/ExecutionTargetResolver';
import { buildTargetLaunchSpec, type BuildTargetLaunchSpecOptions } from '@/core/process/execution-target/TargetLaunchSpec';
import type { ExecutionTarget, TargetLaunchSpec } from '@/core/process/execution-target/types';
import { createExecutionPathMapper } from '@/core/process/execution-target/WSLPathMapper';
import type { ProviderRuntimeHost } from '@/core/providers/ProviderRuntimeHost';
import type { ProviderCLIResolutionContext } from '@/core/providers/types';

import { decodeACPConfig, DEFAULT_ACP_CLI_BINARY, resolveACPCLIArgsText } from '../config';
import { parseACPCLIArgs } from './acpCLIArgs';
import { resolveACPWSLCLIPath } from './acpCLIReference';
import { buildACPRuntimeEnv } from './ACPRuntimeEnvironment';
import { getACPWSLForwardedEnvironment } from './acpWSLEnvironment';

export type ACPExecutionContext = Omit<BuildTargetLaunchSpecOptions, 'args'> & {
  args: string[];
  env: Record<string, string>;
};

function resolveACPExecutionTarget(host: ProviderRuntimeHost, hostCwd: string): Promise<ExecutionTarget> {
  return resolveExecutionTargetAsync({
    settings: decodeACPConfig(host.config, host.selection),
    hostVaultPath: hostCwd,
  });
}

export async function resolveACPExecutionWorkingDirectory(host: ProviderRuntimeHost, hostCwd: string): Promise<string> {
  const target = await resolveACPExecutionTarget(host, hostCwd);
  if (target.method !== 'wsl') return hostCwd;
  const targetPath = createExecutionPathMapper(target).toTargetPath(hostCwd);
  if (!targetPath) throw new Error('The Vault path cannot be represented in the selected WSL distro.');
  return targetPath;
}

export async function resolveACPExecutionContext(
  host: ProviderRuntimeHost,
  hostCwd = host.workingDirectory ?? process.cwd(),
  ownerContext?: ProviderCLIResolutionContext,
): Promise<ACPExecutionContext> {
  const settings = decodeACPConfig(host.config, host.selection);
  const target = await resolveACPExecutionTarget(host, hostCwd);
  const command = target.method === 'wsl'
    ? resolveACPWSLCLIPath(settings)
    : await host.resolveCliPath(ownerContext) ?? DEFAULT_ACP_CLI_BINARY;
  const args = parseACPCLIArgs(resolveACPCLIArgsText(settings));
  const environmentText = host.environmentText;
  const env = buildACPRuntimeEnv(environmentText, command, target);
  return {
    args,
    command,
    env,
    forwardEnvironment: getACPWSLForwardedEnvironment(env, environmentText),
    hostCwd,
    target,
  };
}

export async function resolveACPLaunchSpec(
  host: ProviderRuntimeHost,
  argsOverride?: readonly string[],
  hostCwd = host.workingDirectory ?? process.cwd(),
  ownerContext?: ProviderCLIResolutionContext,
): Promise<TargetLaunchSpec> {
  const context = await resolveACPExecutionContext(host, hostCwd, ownerContext);
  return buildTargetLaunchSpec({
    ...context,
    args: argsOverride ?? context.args,
  });
}
