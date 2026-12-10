/**
 * The Worker side of the reader-under-CSP specs (import-read.worker.ts, import-rtf.worker.ts): it records the Worker's own CSP
 * violations and answers the page's one message with what `summarise` read. Not part of the app; the dev server serves it under `/@fs/`.
 */

const scope = self as unknown as {
  location: { origin: string };
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown): void;
  addEventListener(type: 'securitypolicyviolation', listener: (event: SecurityPolicyViolationEvent) => void): void;
};

/** Answers each message from the page with `{ summary, violations, isWorker }`, or `{ error }` when `summarise` throws or rejects. */
export function answerWith<T>(summarise: (input: T) => unknown): void {
  const violations: string[] = [];
  scope.addEventListener('securitypolicyviolation', (event) => {
    violations.push(`${event.effectiveDirective} refused ${event.blockedURI || '(inline)'}`);
  });
  scope.onmessage = (event) => {
    // A dedicated worker hears only the page that made it, whose messages carry an empty origin (or this origin). Anything that
    // names another origin is not the spec's page, so it is ignored rather than read.
    if (event.origin !== '' && event.origin !== scope.location.origin) return;
    void Promise.resolve()
      .then(() => summarise(event.data as T))
      .then(
        (summary) => scope.postMessage({ summary, violations, isWorker: typeof (self as { document?: unknown }).document === 'undefined' }),
        (error: unknown) => scope.postMessage({ error: String(error) }),
      );
  };
}
