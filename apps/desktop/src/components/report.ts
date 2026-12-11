/**
 * The status line's message and the function that says one. They live apart from shared.tsx so that a plain module, such as
 * actions.ts, can take a report without reaching a JSX file.
 */

export interface StatusMessage {
  readonly text: string;
  readonly tone: 'info' | 'error';
  /**
   * A place the sentence names and the writer can go to, drawn as a link-looking button straight after `text`, with `after` (its closing
   * punctuation) following it. The button's visible words are its accessible name.
   */
  readonly link?: { readonly label: string; readonly after: string; readonly onClick: () => void };
}

export type Report = (message: StatusMessage) => void;
