/**
 * The IndexedDB runtime store — [project-format.md §4](docs/architecture/project-format.md)
 * and [§8](docs/architecture/project-format.md).
 *
 * §4, quoted: "**Browser working store (v0.1):** every mutation is one IndexedDB
 * transaction (atomic by construction). … Every mutation bumps a per-document
 * `revision` counter (used by agent tools for optimistic concurrency, see
 * [agent-harness.md](docs/architecture/agent-harness.md) §3)."
 *
 * §8, quoted: "**Runtime truth (v0.1):** IndexedDB … All commands read/write the
 * runtime store", and the hard acceptance test: "lossless round-trip to this
 * artifact is the acceptance test for any runtime store."
 *
 * Two sentences in that paragraph do the real work for this file, and both are
 * about *where a line of code is allowed to sit*.
 *
 * **One transaction per mutation** is why the two document-writing paths are
 * separate and why nothing in this file uses `Promise.all`. IndexedDB gives
 * atomicity only for what a single transaction covers, so a mutation that
 * touched two object stores in two transactions would be two mutations wearing
 * one name — and the gap between them is precisely the torn-write class §4 says
 * cannot occur here. The test suite proves this by failing a transaction
 * part-way and asserting that none of it survived.
 *
 * There are now three write entry points, and the third is a different kind of
 * thing rather than a third way to write a body: `appendSession` writes a
 * `sessions.jsonl` line (§4's append-only stats tier), which touches no document
 * and no revision. It lives here because it is a mutation of the same store
 * under the same one-transaction rule, not because it belongs to the document
 * half.
 *
 * **The `expectedRevision` guard lives inside the write transaction**, on
 * purpose. Comparing a revision in JavaScript before opening the transaction
 * is a check-then-act race: a second tab can commit in the gap, and the write
 * then lands on a row nobody looked at. IndexedDB transactions read their own
 * writes, so the read, the comparison and the write belong in one transaction —
 * and the second tab's transaction serializes behind it rather than through it.
 *
 * **Revisions are persisted here and never in the manifest.** `state.ts` calls
 * the counter "in-memory only", and for the artifact that is exactly right: it
 * is concurrency state, not content, and putting it in `caotang.json` would make
 * every save produce a diff. The runtime store is not the manifest, though — it
 * is the place a reload goes to. A revision that restarted at 0 on reopen would
 * make an `expectedRevision` captured before a reload silently match a document
 * that had moved on, which is the one failure the counter exists to prevent.
 *
 * ## Why callback style
 *
 * An IndexedDB transaction is closed to new requests the moment the current task
 * ends, so a transaction body may not `await` anything that resolves on a later
 * task. The store is therefore written in callbacks, and `transact` below
 * settles on the transaction's terminal event rather than on a request — which
 * is what makes `await writeDocumentBody(…)` mean *committed*, not *issued*.
 *
 * ## Where the code lives
 *
 * The schema constants and row types are in `schema.ts`; the connection and `transact` in `transact.ts`; the project and
 * document writes in `project-state.ts`; and the rows beside the manifest in `side-files.ts`. This module re-exports the
 * runtime store surface they make up.
 */

export * from './schema.js';
export * from './transact.js';
export * from './project-state.js';
export * from './side-files.js';
