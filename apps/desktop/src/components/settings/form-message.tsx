/**
 * Owns FormFeedback and FormMessage, the inline message shown beside a Settings form: its tone
 * (info or error), an optional labelled detail line, and the role it announces with. The section
 * modules render it under the controls it is about; it holds no messages of its own.
 */

import type { ReactNode } from 'react';

/** A message beside a form: inline, next to what it is about, and never a toast alone. */
export interface FormFeedback {
  readonly text: string;
  readonly tone: 'info' | 'error';
  readonly detail?: { readonly label: string; readonly text: string };
}

export function FormMessage({ message }: { message: FormFeedback | null }): ReactNode {
  if (message === null) return null;
  return (
    <p className={`form-message is-${message.tone}`} role={message.tone === 'error' ? 'alert' : 'status'}>
      {message.text}
      {message.detail === undefined ? null : <><br /><strong>{message.detail.label}</strong> <bdi>{message.detail.text}</bdi></>}
    </p>
  );
}
