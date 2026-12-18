import { getInstallationKey } from '@/core/device/InstallationKey';
import { isWindowsStyleCLIReference } from '@/core/process/cliPath';
import { stripSurroundingQuotes } from '@/utils/strings';

import { DEFAULT_ACP_CLI_BINARY } from '../config';

/** The Linux command a WSL installation runs; Windows paths saved for a native installation are skipped. */
export function resolveACPWSLCLIPath(config: { cliPathsByHost: Record<string, string> }): string {
  const configured = stripSurroundingQuotes((config.cliPathsByHost[getInstallationKey()] ?? '').trim());
  return configured && !isWindowsStyleCLIReference(configured) ? configured : DEFAULT_ACP_CLI_BINARY;
}
