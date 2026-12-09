/** An extension's name as the manifest allows it (extensions.md §2): lower-case letters, digits and hyphens. Its own module so a
 * consumer of only the pattern — the bus's descriptor, in the first load — never pulls the manifest reader in with it. */
export const NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
