/**
 * The provider setup's constants (ProviderSetup.tsx, use-provider-setup.ts, key-form.tsx): the steps a setup moves through, the
 * key length and check delay before a recognised key is probed, the hosted presets a key can belong to, the custom endpoint
 * kinds, and the custom headers a generic endpoint sends.
 */
import { PRESETS, type PresetDef } from '@caotang/gateway';

import type { AdvancedDraft } from '../ProviderFormParts.js';

/** A key shorter than this is still being typed or pasted in part; nothing is checked before it. */
export const MIN_KEY_LENGTH = 20;
/** The pause after the last change before a recognised key is checked, so a typed key is not sent half-written. */
export const CHECK_DELAY_MS = 700;

export type Step = 'form' | 'checking' | 'models' | 'saving' | 'done';

/** Providers that can be picked from the key's format: hosted, with a key, reachable from a page. */
export const HOSTED: readonly PresetDef[] = PRESETS.filter((entry) => entry.local === undefined && entry.id !== 'mock' && entry.id !== 'generic');
export const CUSTOM_KINDS: readonly string[] = ['generic', 'ollama', 'lmstudio', 'llamacpp'];

export function headersOf(draft: AdvancedDraft): Record<string, string> | undefined {
  const rows = draft.headers.filter((header) => header.name.trim() !== '');
  return rows.length === 0 ? undefined : Object.fromEntries(rows.map((header) => [header.name, header.value]));
}
