/** Pure helpers over the shapes the import sources build: a tree's nodes in order, and an object's fields that are set. No imports. */

/** Every node of a tree, each before its children. */
export function flattenTree<T extends { readonly children?: readonly T[] | undefined }>(nodes: readonly T[]): T[] {
  return nodes.flatMap((node) => [node, ...flattenTree(node.children ?? [])]);
}

/** The named fields of an object that are not undefined, so spreading them leaves an unset field absent rather than undefined. */
export function definedFields<T extends object, K extends keyof T>(source: T, keys: readonly K[]): { [P in K]?: Exclude<T[P], undefined> } {
  return Object.fromEntries(keys.flatMap((key) => (source[key] === undefined ? [] : [[key, source[key]]]))) as { [P in K]?: Exclude<T[P], undefined> };
}
