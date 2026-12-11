/**
 * Crockford base32 ids — [project-format.md §2](docs/architecture/project-format.md).
 *
 * One generator family for every id in the system:
 *   `p_` project · `n_` tree node · `c_` codex entry · `cmd_` command
 *   · `f_` coherence finding · `r_` coherence run · `w_` world rule · `k_` knowledge fact (coherence.md §3, §4.1, §4.3, §4.4)
 *   · `prv_` provider profile (provider-gateway.md — the gateway mints its own today)
 *   · `task_` background task (agent-harness.md §2, kept in the app database, never in a project)
 *   · `t_` recurring task (agent-harness.md §12, in `tasks.json`)
 *   · `s_` shelf source · `h_` source highlight or citation annotation (sources-and-evidence.md §2.1)
 *
 * 10 chars of Crockford base32 = 32^10 ≈ 10^15. The alphabet omits I, L, O and U
 * so an id can be read aloud or copied without ambiguity.
 *
 * Renames and reorganisations never touch disk because ids are opaque and never
 * derived from the title — that is the point of the whole scheme.
 */

export { canonicalJson } from './canonical.js';
export { clamp, escapeXml, isRecord, messageOf, unknownKeys } from './guards.js';
export { concatBytes, crc32, decodeBase64, encodeBase64, sha256HexOfBytes, sha256HexOfText, toHex } from './bytes.js';

/** Crockford base32: no I, L, O, or U. */
export const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * Crockford base32 escaped for a regex character class: an unescaped `]` or `-` would build a class with the wrong
 * language, and a checker built on it would silently accept ids the mint never produces.
 */
export const CROCKFORD_ALPHABET_ESCAPED = CROCKFORD_ALPHABET.replace(/[\\^\]-]/g, '\\$&');

/** Every prefix the family uses; the coherence module's `f`, `r`, `w`, `k` and the gateway's `prv` are minted here too. */
export type IdPrefix = 'p' | 'n' | 'c' | 'cmd' | 'f' | 'r' | 'w' | 'k' | 'prv' | 'task' | 't' | 'ref' | 'rel' | 'g' | 's' | 'h';

/**
 * The number of characters an id's body carries, after its prefix, exported so dependants need not restate it. The bus
 * (no dependencies), the exporter and the gateway still spell it out in their own id patterns.
 */
export const ID_LENGTH = 10;

/** An id's body as a regex fragment, built from the constants above so a pattern cannot drift from the mint. */
export const ID_BODY_PATTERN = `[${CROCKFORD_ALPHABET_ESCAPED}]{${ID_LENGTH}}`;

const FIXED_ROOTS = new Set(['root', 'manuscript', 'research']);

/** True for the three fixed root ids, which are reserved and not deletable. */
export function isFixedRoot(id: string): boolean {
  return FIXED_ROOTS.has(id);
}

export function isGeneratedId(id: string): boolean {
  const [prefix, body] = splitId(id);
  if (prefix === undefined || body.length !== ID_LENGTH) return false;
  return [...body].every((c) => CROCKFORD_ALPHABET.includes(c));
}

function splitId(id: string): [string | undefined, string] {
  const idx = id.indexOf('_');
  if (idx <= 0 || idx === id.length - 1) return [undefined, id];
  return [id.slice(0, idx), id.slice(idx + 1)];
}

/**
 * True when `id` is a well-formed id *of that family*. `isGeneratedId` is family-agnostic; the format spec fixes the prefix
 * per field, and a `p_` id is not a node.
 */
export function isIdWithPrefix(prefix: IdPrefix, id: string): boolean {
  const [found, body] = splitId(id);
  return found === prefix && body.length === ID_LENGTH && isGeneratedId(id);
}

/**
 * Randomness source, injectable so tests can be deterministic.
 * `crypto.getRandomValues` when available, else a seeded fallback.
 */
export type RandomBytes = (n: number) => Uint8Array;

function defaultRandomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(out);
    return out;
  }
  for (let i = 0; i < n; i += 1) out[i] = Math.floor(Math.random() * 256);
  return out;
}

function encode(bytes: Uint8Array, length: number): string {
  let out = '';
  // Rejection-free mapping: each byte yields 5 base32 chars would waste entropy,
  // so take a 64-bit BigInt path for exact, unbiased coverage of 32^10.
  let acc = 0n;
  let bits = 0n;
  for (const b of bytes) {
    acc = (acc << 8n) | BigInt(b);
    bits += 8n;
    while (bits >= 5n) {
      bits -= 5n;
      const digit = Number((acc >> bits) & 31n);
      out += CROCKFORD_ALPHABET[digit] ?? '0';
      if (out.length === length) return out;
    }
  }
  while (out.length < length) out += '0';
  return out.slice(0, length);
}

/**
 * Generate an id, e.g. `newId('n')` → `n_7K2QX9M4A1`.
 *
 * Callers that need a hard uniqueness guarantee pass `taken`, and the generator re-rolls on collision (project-format.md
 * §2) for two rounds of `maxAttempts` draws.
 *
 * @throws {Error} when every one of the `maxAttempts * 2` candidates was taken: failing loudly is the guarantee, since the
 * alternatives are a duplicate id or a shape no consumer accepts.
 */
export function newId(
  prefix: IdPrefix,
  opts: { randomBytes?: RandomBytes; taken?: ReadonlySet<string>; maxAttempts?: number } = {},
): string {
  const randomBytes = opts.randomBytes ?? defaultRandomBytes;
  const maxAttempts = opts.maxAttempts ?? 8;
  const taken = opts.taken;
  // 8 bytes → 12.8 base32 chars, of which 10 are kept; 7 bytes would fall short of 32^10. There is no fallback shape (an
  // id of another length is not of this family), so the draws simply continue until both rounds are spent.
  for (let attempt = 0; attempt < maxAttempts * 2; attempt += 1) {
    const candidate = `${prefix}_${encode(randomBytes(8), ID_LENGTH)}`;
    if (!taken || !taken.has(candidate)) return candidate;
  }
  throw new Error(`could not mint a unique ${prefix}_ id after ${maxAttempts * 2} attempts`);
}

/** Deterministic id for fixtures and tests — same seed, same id, every run. */
export function seededId(prefix: IdPrefix, seed: number): string {
  const bytes = new Uint8Array(8);
  let x = seed >>> 0;
  for (let i = 0; i < 8; i += 1) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    bytes[i] = (x >>> 24) & 0xff;
  }
  return `${prefix}_${encode(bytes, ID_LENGTH)}`;
}
