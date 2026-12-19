/**
 * The status channel: one line the user can read, for the last thing that went wrong or was worth saying
 * (`ReportChannel`, `ReportContext`, `useReport`); the sentence a form says under its fields
 * (`FormMessage`); and the busy flag one slow form action at a time runs under (`useBusyAction`).
 * Exported through `shared.tsx`.
 */

import { createContext, useContext, useRef, useState, type ReactNode } from 'react';

import { messageOf } from '@caotang/ids';

import type { Report, StatusMessage } from '../report.js';

/* ------------------------------------------------------------------ *
 * The status channel: one line the user can read, for the last thing
 * that went wrong or was worth saying.
 * ------------------------------------------------------------------ */

export type { Report, StatusMessage } from '../report.js';

export class ReportChannel {
  private held: 'error' | 'action' | null = null;
  dismiss(): void { this.held = null; }
  reveal(): void {
    if (this.held === 'action') this.held = null;
  }
  next(message: StatusMessage, covered: boolean): StatusMessage | null {
    if (message.tone === 'error') {
      this.held = 'error';
      return message;
    }
    if (this.held === 'error') return null;
    if (!covered) {
      this.reveal();
      return message;
    }
    if (message.link !== undefined) {
      this.held = 'action';
      return message;
    }
    return this.held === null ? message : null;
  }
}

export const ReportContext = createContext<Report>(() => {});

export function useReport(): Report {
  return useContext(ReportContext);
}

/** A sentence a form says under its fields: a refusal, or what happened. */
export interface FormFeedback {
  readonly text: string;
  readonly tone: 'info' | 'error';
}

/**
 * A form's message: an error is an alert, anything else a status. With `persistentStatus`, an empty status region stays in place so a
 * screen reader hears the next message without the region being added first.
 */
export function FormMessage({ message, id, persistentStatus = false }: { message: FormFeedback | null; id?: string; persistentStatus?: boolean }): ReactNode {
  if (message === null) return persistentStatus ? <p id={id} className="visually-hidden" role="status" /> : null;
  return (
    <p id={id} className={`form-message is-${message.tone}`} role={message.tone === 'error' ? 'alert' : 'status'}>
      {message.text}
    </p>
  );
}

export interface BusyAction {
  readonly busy: boolean;
  readonly message: FormFeedback | null;
  readonly setMessage: (message: FormFeedback | null) => void;
  /**
   * Runs one action at a time: a second call while one runs does nothing. A throw becomes an error message; `describe` turns the
   * result into the message, else `done` is said as information. `after` runs once the action has settled, either way.
   */
  readonly run: (
    action: () => Promise<unknown> | unknown,
    options?: { readonly done?: string; readonly describe?: (result: unknown) => FormFeedback | null; readonly after?: () => void },
  ) => Promise<void>;
}

/** The busy flag and the message of a form whose buttons start one slow action at a time. */
export function useBusyAction(): BusyAction {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<FormFeedback | null>(null);
  const running = useRef(false);
  const run: BusyAction['run'] = async (action, options = {}) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const result = await action();
      setMessage(options.describe !== undefined ? options.describe(result) : options.done === undefined ? null : { text: options.done, tone: 'info' });
    } catch (error) {
      setMessage({ text: messageOf(error), tone: 'error' });
    } finally {
      running.current = false;
      setBusy(false);
      options.after?.();
    }
  };
  return { busy, message, setMessage, run };
}
