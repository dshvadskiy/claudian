/** @vitest-environment jsdom */

import { deserialize, serialize } from 'node:v8';

import { axe } from '@test/helpers/accessibility';
import { createProviderHostFixture } from '@test/helpers/providerRuntimeHost';
import { createSettingsTextEdits, mountProviderSettings } from '@test/helpers/ProviderSettingsHarness';
import { fireEvent, waitFor, within } from '@testing-library/dom';

import { registerProviderModules } from '@/core/providers/registerProviderModules';
import {
  type ACPWorkspaceServices,
  createACPWorkspaceServices,
} from '@/providers/acp-cli/app/ACPWorkspaceServices';
import { DEFAULT_ACP_CLI_ARGS } from '@/providers/acp-cli/config';
import { acpProviderRegistration } from '@/providers/acp-cli/registration';
import { getACPProviderSettings, updateACPProviderSettings } from '@/providers/acp-cli/settings';
import { claudeProviderRegistration } from '@/providers/claude/registration';

registerProviderModules([claudeProviderRegistration, acpProviderRegistration]);

let fixture: Awaited<ReturnType<typeof createProviderHostFixture>>;
let workspace: ACPWorkspaceServices;

beforeEach(async () => {
  globalThis.structuredClone ??= value => deserialize(serialize(value));
  fixture = await createProviderHostFixture();
  updateACPProviderSettings(fixture.settings, { enabled: true });
  workspace = await createACPWorkspaceServices(fixture.host);
});

afterEach(async () => {
  await workspace.dispose();
  await fixture.dispose();
});

describe('ACPSettingsTab', () => {
  it('renders CLI arguments defaulting to acp, commits edits and empty clears, ignores unchanged blur, and preserves drafts across recreation', async () => {
    const renderer = workspace.settingsTabRenderer;
    if (!renderer) throw new Error('ACP settings renderer missing');

    const textEdits = createSettingsTextEdits();
    const transitionSpy = vi.spyOn(fixture.host, 'applyProviderRuntimeSettings');

    const firstMount = mountProviderSettings(renderer, fixture.host, { textEdits });
    const argsInput = () => within(firstMount.container).getByRole('textbox', { name: 'CLI arguments' }) as HTMLInputElement;

    expect(argsInput().value).toBe(DEFAULT_ACP_CLI_ARGS);

    // Unchanged blur must not trigger a provider runtime transition.
    fireEvent.blur(argsInput());
    await waitFor(() => expect(transitionSpy).not.toHaveBeenCalled());

    // Edit CLI arguments and blur -> commits new value.
    fireEvent.input(argsInput(), { target: { value: '--experimental-acp' } });
    fireEvent.blur(argsInput());
    await waitFor(() => {
      expect(getACPProviderSettings(fixture.settings).cliArgsByHost[fixture.storage.installationKey])
        .toBe('--experimental-acp');
    });
    expect(transitionSpy).toHaveBeenCalledTimes(1);

    // Clear CLI arguments to '' and press Enter -> preserves explicit empty string.
    fireEvent.input(argsInput(), { target: { value: '' } });
    fireEvent.keyDown(argsInput(), { key: 'Enter' });
    await waitFor(() => {
      expect(getACPProviderSettings(fixture.settings).cliArgsByHost[fixture.storage.installationKey])
        .toBe('');
    });
    expect(argsInput().value).toBe('');

    // Uncommitted draft survives panel disposal and recreation.
    fireEvent.input(argsInput(), { target: { value: 'acp --verbose' } });
    firstMount.dispose();

    const secondMount = mountProviderSettings(renderer, fixture.host, { textEdits });
    const recreatedInput = within(secondMount.container).getByRole('textbox', { name: 'CLI arguments' }) as HTMLInputElement;
    expect(recreatedInput.value).toBe('acp --verbose');
    expect((await axe(secondMount.container)).violations).toEqual([]);
  });
});
