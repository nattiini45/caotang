/**
 * The yWriter date readers (#291): a `SpecificDateTime` stamp (and the older `Date`/`Time` pair) as an epoch day,
 * with the clock time kept alongside for the notes the reader writes. The epoch day is re-anchored to a story day by
 * the preview, never stored as a calendar date.
 */

const epochDay = (year: number, month: number, day: number): number | undefined => {
  // Date.UTC maps years 0-99 to 1900-1999; setUTCFullYear keeps the year the file wrote.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  const value = Math.floor(date.getTime() / 86_400_000);
  return Math.abs(value) <= 10_000_000 ? value : undefined;
};

export const specificDate = (text: string): { day: number; time?: string } | undefined => {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text.trim());
  if (match === null) return undefined;
  const day = epochDay(Number(match[1]), Number(match[2]), Number(match[3]));
  if (day === undefined) return undefined;
  if (match[4] !== undefined && (Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6] ?? 0) > 59)) return undefined;
  const time = match[4] === undefined ? undefined : `${match[4]}:${match[5]}${match[6] === undefined ? '' : `:${match[6]}`}`;
  return { day, ...(time === undefined ? {} : { time }) };
};
