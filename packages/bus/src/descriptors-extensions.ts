/**
 * Extensions: the descriptors of the three commands that install, enable and remove a writer's extension (extensions.md §4). Their
 * applies are the host's, never the project store's — an extension lives in app scope, exactly as `mcp.invoke`'s effect is external
 * (command-bus.md §9): `mutates: 'none'` and `undo: 'none'`, and the bus still gates, audits and dedupes each call.
 *
 * **All three are `agentRisk: 'never'`.** A bundle is instruction text the agent will read later, so an agent that could install,
 * enable or remove one would be writing its own instructions (extensions.md §4; extensibility §4 rule 7). The writer does all three
 * from Settings › Extensions, none is a harness tool, none is on the primitive allowlist, and none is offered over `caotang-mcp`.
 *
 * Validation is pure and total (command-bus §2): it checks the key set and the shape of each param. What a staged bundle holds is the
 * apply's to check with the reader, before anything is written, because only the host holds the staged files.
 */

import { NAME_PATTERN } from '@caotang/extensions';

import type { ExtensionInstallParams, ExtensionRemoveParams, ExtensionSetEnabledParams } from './command.js';
import { defineCommand, invalid, requireNonBlankString, showValue } from './params.js';
import { ok } from './result.js';

function nameOf(params: Record<string, unknown>) {
  const name = params['name'];
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) {
    return invalid(
      `${showValue(name)} is not an extension name`,
      'use lower-case letters, digits and hyphens, up to 64 characters, with no hyphen at either end',
      'name',
    );
  }
  return ok(name);
}

export const extensionInstall = defineCommand<ExtensionInstallParams>('extension.install', {
  mutates: 'none',
  agentRisk: 'never',
  undo: 'none',
  asyncApply: true,
  params: ['stagingId'],
  validate: (p) => {
    const stagingId = requireNonBlankString(p, 'stagingId', { maxChars: 64 });
    if (!stagingId.ok) return stagingId;
    return ok({ stagingId: stagingId.value });
  },
});

export const extensionSetEnabled = defineCommand<ExtensionSetEnabledParams>('extension.setEnabled', {
  mutates: 'none',
  agentRisk: 'never',
  undo: 'none',
  asyncApply: true,
  params: ['name', 'enabled'],
  validate: (p) => {
    const name = nameOf(p);
    if (!name.ok) return name;
    const enabled = p['enabled'];
    if (typeof enabled !== 'boolean') return invalid(`params.enabled must be a boolean, got ${showValue(enabled)}`, undefined, 'enabled');
    return ok({ name: name.value, enabled });
  },
});

export const extensionRemove = defineCommand<ExtensionRemoveParams>('extension.remove', {
  mutates: 'none',
  agentRisk: 'never',
  undo: 'none',
  asyncApply: true,
  params: ['name'],
  validate: (p) => {
    const name = nameOf(p);
    if (!name.ok) return name;
    return ok({ name: name.value });
  },
});
