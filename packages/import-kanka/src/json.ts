/**
 * The Kanka export's JSON guards (#293): reading untrusted parsed values as records, rows, trimmed text, numbers and
 * flags. Shared by the entity and campaign readers so both read a file's values the same way.
 */

export const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
export const rows = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(record) : []);
export const text = (value: unknown): string => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '');
export const number = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : null);
export const flag = (value: unknown): boolean => value === true || value === 1 || value === '1';
