import type { MessageRef } from '@caotang/i18n';

import { ProfileError } from './errors.js';

/** The English a ref renders as today: its template with each `{name}` replaced by its value. */
export function englishOf(ref: MessageRef): string {
  return ref.message.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = ref.values?.[name];
    return value === undefined ? whole : String(value);
  });
}

/** A save refused for one field, its message rendered from the ref so the two cannot drift apart. */
export function invalidField(field: string, messageRef: MessageRef): ProfileError {
  return new ProfileError('invalid', englishOf(messageRef), { field, messageRef });
}
