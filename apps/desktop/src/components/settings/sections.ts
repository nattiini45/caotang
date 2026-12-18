/**
 * Owns the Settings sections list: the SettingsSection id union and the SECTIONS table the
 * dialog's navigation renders (each id with the catalogue message for its name). Settings.tsx
 * renders the nav and picks the section body from this id; the shell's route and palette types
 * read SettingsSection through Settings.tsx's re-export.
 */
/* lingui-set comment="Interpolated values: DEBOUNCE_MAX_MS, DEBOUNCE_MIN_MS, DEMO_PROFILE_NAME, checkpointCap, checkpointDays, completion, entryCount, error, field, keptCount, keptDocuments, max, min, model, note, number, problem, product, profile, prompt, provider, requestsTotal, role, size" */

import type { MessageDescriptor } from '@lingui/core';
import { msg } from '@lingui/core/macro';

export type SettingsSection = 'providers' | 'context' | 'agent' | 'macros' | 'hooks' | 'writing' | 'coherence' | 'mcp' | 'extensions' | 'appearance' | 'data';

export const SECTIONS: readonly { readonly id: SettingsSection; readonly label: MessageDescriptor }[] = [
  { id: 'providers', label: msg`Providers` },
  { id: 'context', label: msg`Context` },
  { id: 'agent', label: msg`Agent` },
  { id: 'macros', label: msg`Macros` },
  { id: 'hooks', label: msg`Hooks` },
  { id: 'writing', label: msg`Writing` },
  { id: 'coherence', label: msg`Coherence` },
  { id: 'mcp', label: msg`MCP & tools` },
  { id: 'extensions', label: msg`Extensions` },
  { id: 'appearance', label: msg`Appearance` },
  { id: 'data', label: msg`Data` },
];
