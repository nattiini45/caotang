/**
 * Owns the Home screen's status lines: the busy line, the error alert, the notice and the
 * start-up notices passed in from the shell above, in the one order the screen shows them.
 * Home.tsx computes each value and passes it here; this module declares no messages.
 */

import type { ReactNode } from 'react';

import { busyText, type HomeAction } from './action-texts.js';

export interface HomeStatusLinesProps {
  readonly busyAction: HomeAction | null;
  readonly openingAction: boolean;
  readonly error: string | null;
  readonly notice: string | null;
  readonly blocked: boolean;
  readonly notices: readonly string[];
}

export function HomeStatusLines({ busyAction, openingAction, error, notice, blocked, notices }: HomeStatusLinesProps): ReactNode {
  return (
    <>
      {busyAction ? (
        <p className={openingAction ? 'visually-hidden' : 'status-line is-info'} role="status" aria-live="polite">
          {busyText(busyAction)}…
        </p>
      ) : null}
      {error ? (
        <p className="status-line is-error" role="alert">
          {error}
        </p>
      ) : null}
      {notice && !blocked ? (
        <p className="status-line is-info" role="status">
          {notice}
        </p>
      ) : null}
      {notices.map((text) => (
        <p key={text} className="status-line is-info" role="status">
          {text}
        </p>
      ))}
    </>
  );
}
