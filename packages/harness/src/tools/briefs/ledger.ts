/**
 * The brief ledger (agent-harness.md §3): the in-memory handles a brief mints and an apply recalls, with the TTL,
 * the cap, and the record of what each brief was made from. Memory only: a restart forgets every brief.
 */

import { ok, type CommandError, type Result } from '@caotang/bus';
import type { SelectionSpan } from '@caotang/context';
import { newId, type RandomBytes } from '@caotang/ids';

import { failure, invalidParams } from '../../errors.js';

export const BRIEF_TTL_MS = 30 * 60 * 1000;

/** How many briefs the ledger holds. The oldest is let go first, so the memory a long-running server spends on them is bounded. */
export const BRIEF_CAP = 64;

export type BriefKind = 'scene' | 'synopsis' | 'dialogue' | 'shots' | 'prompt' | 'continuity' | 'coherence';

/** What a brief was made from, as the apply checks it. */
export interface BriefRecord {
  readonly id: string;
  readonly kind: BriefKind;
  /** The node the brief is for: a document, or a dialogue container. */
  readonly focus: string;
  /** The focus's revision when the brief was made. The apply writes against it. */
  readonly revision: number;
  /** A fingerprint of the messages the brief returned, for a record of what the host was handed. */
  readonly digest: string;
  readonly mode?: 'draft' | 'continue' | 'rewrite_selection';
  readonly selection?: SelectionSpan;
  /** A kind-specific shape of the brief, compared exactly at apply (for shots: granularity and styleNote as JSON; for synopsis: source, word limit and document order). */
  readonly variant?: string;
  /** Every focus revision of a multi-document brief, by document id. Single-focus briefs use `focus` and `revision`. */
  readonly revisions?: Readonly<Record<string, number>>;
  /** Fingerprints of brief inputs a document revision does not cover, by document id or by a kind-specific input name. */
  readonly inputDigests?: Readonly<Record<string, string>>;
  readonly expiresAt: number;
}

type BriefInput = Omit<BriefRecord, 'id' | 'expiresAt'>;

export interface BriefLedger {
  /** Records a brief and returns it with its handle. */
  mint(input: BriefInput): BriefRecord;
  /** The record of `id`, or the refusal that says why it cannot be used: not held, expired, or the wrong kind. */
  recall(id: string, kind: BriefKind): Result<BriefRecord, CommandError>;
  /** How many briefs are held, expired ones included until the next mint. */
  readonly size: number;
}

interface BriefLedgerOptions {
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly cap?: number;
  readonly randomBytes?: RandomBytes;
}

export const NO_NAMES: ReadonlySet<string> = new Set();

export const BRIEF_TOOL: Readonly<Record<BriefKind, string>> = { scene: 'scene.brief', synopsis: 'synopsis.brief', dialogue: 'dialogue.brief', shots: 'shots.brief', prompt: 'prompt.brief', continuity: 'continuity.brief', coherence: 'coherence.brief' };

/** The ledger. Memory only: a restart forgets every brief, and the apply that names one says to ask again. */
export function createBriefLedger(options: BriefLedgerOptions = {}): BriefLedger {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? BRIEF_TTL_MS;
  const cap = options.cap ?? BRIEF_CAP;
  const held = new Map<string, BriefRecord>();
  return {
    mint(input) {
      const at = now();
      for (const [id, record] of held) if (record.expiresAt <= at) held.delete(id);
      // `newId` draws from `t_`'s family; the handle is `b_` so that no id of the project can be mistaken for it.
      const record: BriefRecord = { ...input, id: `b_${newId('t', options.randomBytes === undefined ? {} : { randomBytes: options.randomBytes }).slice(2)}`, expiresAt: at + ttlMs };
      held.set(record.id, record);
      while (held.size > cap) {
        const oldest = held.keys().next();
        if (oldest.done === true) break;
        held.delete(oldest.value);
      }
      return record;
    },
    recall(id, kind) {
      const tool = BRIEF_TOOL[kind];
      const record = held.get(id);
      if (record === undefined) {
        return failure(
          invalidParams(`briefId "${id}" is not one this server holds, so nothing was written. A brief is held in memory for ${ttlMs / 60000} minutes, and the server keeps the last ${cap}`, `ask for a new brief with ${tool}, write from it, and apply with the briefId it returns`, 'params.briefId'),
        );
      }
      if (record.expiresAt <= now()) {
        return failure(
          invalidParams(`briefId "${id}" expired after ${ttlMs / 60000} minutes, so nothing was written`, `ask for a new brief with ${tool}, which is made from the text as it is now`, 'params.briefId'),
        );
      }
      if (record.kind !== kind) {
        return failure(
          invalidParams(`briefId "${id}" is a ${record.kind} brief, and this call applies a ${kind} one, so nothing was written`, `apply it with ${record.kind}.apply, or ask for a ${kind} brief with ${tool}`, 'params.briefId'),
        );
      }
      return ok(record);
    },
    get size() {
      return held.size;
    },
  };
}
