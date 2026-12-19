/**
 * The Plottr JSON guards (#290): reading an untrusted parsed value as a record, a list, trimmed text, an id string or
 * a finite number, and collecting a deduplicated list of ids. Shared by the reader and the entity module.
 */

export type Json = Record<string, unknown>;
export const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
export const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
export const idText = (value: unknown): string | undefined => typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
export const number = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? value : 0;
export const ids = (value: unknown): string[] => [...new Set(list(value).map(idText).filter((id): id is string => id !== undefined))];
