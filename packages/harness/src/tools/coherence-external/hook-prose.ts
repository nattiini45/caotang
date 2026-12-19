/**
 * The prose a `coherence.apply` records, decoded from the extraction and verification replies: the hooks runner
 * calls it through the row's host-only metadata, and a reply it cannot parse is a hook failure, never a pass.
 */

import { isRecord } from '../../util.js';

const unreadable = (): Error => new Error('the hook cannot read the findings coherence.apply records');

function jsonValue(text: string): unknown {
  try {
    let reply = text.trim();
    if (reply.startsWith('```') && reply.endsWith('```')) {
      const tagged = /^```json/i.test(reply.slice(0, 7));
      reply = reply.slice(tagged ? 7 : 3, reply.length - 3).trim();
    }
    return JSON.parse(reply);
  } catch {
    throw unreadable();
  }
}

function extractionJsonProse(text: string, out: string[]): void {
  const value = jsonValue(text);
  if (!isRecord(value) || !Array.isArray(value['spans'])) return;
  for (const span of value['spans']) {
    if (isRecord(span) && typeof span['quote'] === 'string') out.push(span['quote']);
  }
}

function verificationJsonProse(text: string, out: string[]): void {
  const value = jsonValue(text);
  if (!isRecord(value) || !Array.isArray(value['verdicts'])) return;
  for (const verdict of value['verdicts']) {
    if (!isRecord(verdict) || verdict['verdict'] !== 'contradictory') continue;
    if (typeof verdict['reasoning'] === 'string') out.push(verdict['reasoning']);
    const group = verdict['factGroup'];
    if (isRecord(group)) {
      if (typeof group['entity'] === 'string') out.push(group['entity']);
      if (typeof group['attribute'] === 'string') out.push(group['attribute']);
    }
    if (Array.isArray(verdict['evidence'])) {
      for (const evidence of verdict['evidence']) {
        if (isRecord(evidence) && typeof evidence['quote'] === 'string') out.push(evidence['quote']);
      }
    }
  }
}

/**
 * The prose a `coherence.apply` records, decoded from the extraction and verification JSON. The hooks runner calls this through
 * the row's host-only metadata; a reply it cannot parse is a hook failure, never a pass.
 */
export function coherenceHookProse(params: Readonly<Record<string, unknown>>): string {
  const extraction = params['extraction'];
  if (!isRecord(extraction)) throw unreadable();
  const out: string[] = [];
  for (const reply of Object.values(extraction)) {
    if (typeof reply !== 'string') throw unreadable();
    extractionJsonProse(reply, out);
  }
  if (params['verification'] !== undefined) {
    if (!Array.isArray(params['verification'])) throw unreadable();
    for (const reply of params['verification']) {
      if (typeof reply !== 'string') throw unreadable();
      verificationJsonProse(reply, out);
    }
  }
  return out.join('\n');
}
