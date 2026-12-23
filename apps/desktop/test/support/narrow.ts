/**
 * Narrowing assertions for result unions. Each replaces an `if (!x.ok) return` (or `throw`) line after an expectation: the case
 * fails with the value that was refused, and the compiler knows the success branch from then on.
 */

function described(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Fails the case unless `value.ok`, and narrows `value` to its success branch. */
export function expectOk<T extends { readonly ok: boolean }>(value: T, message?: string): asserts value is Extract<T, { readonly ok: true }> {
  if (!value.ok) throw new Error(message ?? `Expected ok, got ${described(value)}`);
}

/** Fails the case unless `value.kind` is `kind`, and narrows `value` to that member of its union. */
export function expectKind<T extends { readonly kind: string }, K extends T['kind']>(
  value: T,
  kind: K,
  message?: string,
): asserts value is Extract<T, { readonly kind: K }> {
  if (value.kind !== kind) throw new Error(message ?? `Expected kind ${kind}, got ${described(value)}`);
}
