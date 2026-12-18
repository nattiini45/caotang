/** The fields of `T` that hold a value, each optional: what `...(x === undefined ? {} : { x })` spreads, one field at a time. */
export type DefinedFields<T> = { [K in keyof T]?: Exclude<T[K], undefined> };

/** `fields` without those that are undefined, so an optional field is left out rather than set to undefined. */
export function definedFields<T extends object>(fields: T): DefinedFields<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as DefinedFields<T>;
}
