/**
 * Reading a trace file back — agent-harness §5.2: `parseTrace` checks that the first line is a header in a format this
 * build reads and every later line is a known record kind and version carrying the fields `REQUIRED_FIELDS` (from
 * `trace/kinds.ts`) says that kind must carry; a line of a kind this build does not know is skipped, so a newer minor
 * version still opens. Replay (#82) and the golden tasks (#83) read through here.
 *
 * The field-type checks are a table too, so a type added to `FieldType` has one place to say how it is read.
 * `trace.ts` re-exports `parseTrace` and `REQUIRED_FIELDS`; `trace.schema.json` lists the same required fields.
 */

import type { Result } from '@caotang/bus';

import { isRecord } from '../../util.js';
import { REQUIRED_FIELDS, type FieldType } from './kinds.js';
import { TRACE_FORMAT, TRACE_VERSION, type TraceKind, type TraceRecord } from './records.js';

/** What each field type accepts. `text` is a string or an `omitted` stub; `any` accepts anything. */
const TYPE_CHECKS: Readonly<Record<FieldType, (value: unknown) => boolean>> = {
  string: (value) => typeof value === 'string',
  number: (value) => typeof value === 'number',
  boolean: (value) => typeof value === 'boolean',
  object: (value) => isRecord(value),
  array: (value) => Array.isArray(value),
  text: (value) => typeof value === 'string' || (isRecord(value) && isRecord(value['omitted']) && typeof value['omitted']['chars'] === 'number'),
  any: () => true,
};

function typeOk(value: unknown, type: FieldType): boolean {
  return TYPE_CHECKS[type](value);
}

/**
 * Reads a trace file. The first line must be a header in a format this build reads, and no later line may be another header or carry
 * another record version: a different major version is refused, not guessed at. A line of a kind this build does not know is skipped, so a newer minor version still opens; a line of a known kind that lacks
 * a field it must carry is an error, with its line number. Replay (#82) and the golden tasks (#83) read through here.
 */
export function parseTrace(jsonl: string): Result<readonly TraceRecord[], string> {
  const out: TraceRecord[] = [];
  let line = 0;
  let begin = 0;
  while (begin < jsonl.length) {
    let end = jsonl.indexOf('\n', begin);
    if (end < 0) end = jsonl.length;
    const text = jsonl.slice(begin, end).trim();
    begin = end + 1;
    line += 1;
    if (text === '') continue;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return { ok: false, error: `line ${line} is not JSON` };
    }
    if (!isRecord(value) || typeof value['kind'] !== 'string') return { ok: false, error: `line ${line} is not a trace record` };
    if (out.length === 0) {
      if (value['kind'] !== 'header') return { ok: false, error: 'the first line is not a trace header' };
      if (value['v'] !== TRACE_VERSION || value['format'] !== TRACE_FORMAT) {
        return { ok: false, error: `this trace is ${String(value['format'])} (record version ${String(value['v'])}), and this build reads ${TRACE_FORMAT}` };
      }
    } else if (value['kind'] === 'header') {
      return { ok: false, error: `line ${line} is a second trace header` };
    }
    const kind = value['kind'] as TraceKind;
    if (!Object.hasOwn(REQUIRED_FIELDS, kind)) continue;
    if (value['v'] !== TRACE_VERSION) return { ok: false, error: `line ${line} (${kind}) is record version ${String(value['v'])}, and this build reads ${TRACE_VERSION}` };
    if (typeof value['seq'] !== 'number' || typeof value['at'] !== 'number' || typeof value['sessionId'] !== 'string') {
      return { ok: false, error: `line ${line} (${kind}) lacks seq, at or sessionId` };
    }
    for (const [field, type] of Object.entries(REQUIRED_FIELDS[kind])) {
      if (!typeOk(value[field], type)) return { ok: false, error: `line ${line} (${kind}) lacks ${field}, or it is not a ${type}` };
    }
    if (kind === 'machine' && value['subjectId'] !== undefined && typeof value['subjectId'] !== 'string') {
      return { ok: false, error: `line ${line} (machine) subjectId is not a string` };
    }
    out.push(value as unknown as TraceRecord);
  }
  if (out.length === 0) return { ok: false, error: 'the trace is empty' };
  return { ok: true, value: out };
}
