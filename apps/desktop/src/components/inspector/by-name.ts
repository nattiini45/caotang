/**
 * Orders codex entries by name in the project's language (i18n.md I2, D9), for the inspector sections that list entries:
 * the codex attach chooser and the scene's expected-present chooser.
 */
import type { CodexEntry } from '@caotang/store';
import { projectCollator } from '../../i18n/project-collator.js';

export function byNameOf(projectLanguage: string | undefined): (a: CodexEntry, b: CodexEntry) => number {
  const collator = projectCollator(projectLanguage);
  return (a, b) => collator.compare(a.name, b.name);
}
