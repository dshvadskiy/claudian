import { parseEnvironmentVariables } from '@/core/process/env';
import { selectWSLForwardedEnvironment, type WSLForwardedVariable } from '@/core/process/execution-target/WSLEnvironment';

export function getACPWSLForwardedEnvironment(env: Record<string, string>, environmentText: string): WSLForwardedVariable[] {
  return selectWSLForwardedEnvironment({
    env,
    configured: parseEnvironmentVariables(environmentText),
    inheritedKeys: Object.keys(env).filter(key => /^(?:KIRO_|ACP_)/u.test(key)),
    providerPathVariables: [],
  });
}
