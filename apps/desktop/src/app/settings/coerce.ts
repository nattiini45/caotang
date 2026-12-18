/**
 * The two coercion helpers every settings reader shares: a stored value that is not a record reads as an empty one, and a
 * stored number is read as a whole number clamped into its range with a fallback. Part of the settings model
 * (settings.ts).
 */
import { clamp, isRecord } from '@caotang/ids';

/** `value` when it is a record, else an empty one: a stored slice that is not an object loads field by field from nothing. */
export const recordOf = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

/** A whole number within `[min, max]`, or the fallback. */
export function clampInteger(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return clamp(Math.round(value), min, max);
}
