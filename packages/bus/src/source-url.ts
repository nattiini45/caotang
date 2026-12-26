/**
 * Provenance addresses (sources-and-evidence.md §2.6): an http or https address with a host, as the source
 * inspector and `source.setMeta` both accept it. The address is provenance the writer supplies and is never fetched.
 */

/** The longest provenance address source.setMeta accepts, in characters. */
export const SOURCE_ADDRESS_MAX = 2000;

/** Whether the trimmed writer-supplied address is an http or https URL with a host, at most 2,000 characters. */
export function validSourceAddress(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length > SOURCE_ADDRESS_MAX) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname !== '';
  } catch {
    return false;
  }
}
