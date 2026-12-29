/**
 * Confidentiality mode — provider-gateway.md §10. A local-only lock refuses a cloud profile before any socket opens,
 * and the pseudonym map replaces party names on a cloud request and restores them in the reply, while the trace and
 * request log see only pseudonyms.
 */

import { describe, expect, it } from 'vitest';
import {
  EgressDeniedError,
  createRestoreStream,
  isLocalProvider,
  pseudonymiseRequest,
  pseudonymiseText,
  restoreText,
  type ConfidentialityPolicy,
  type ChatChunk,
  type ProfileView,
} from '../src/index.js';
import { anthropicMessagesAdapter } from '../src/adapters/anthropic-messages.js';
import { cacheSettingsFor } from '../src/adapters/cache.js';
import type { AdapterContext } from '../src/adapters/types.js';
import { wireMessages } from '../src/adapters/openai-chat.js';
import { resolveRoute } from '../src/presets/index.js';
import { addEndpoint, bodyInput, collect, delta, finish, harness, ScriptedFetch, sseResponse, userMessage } from './helpers.js';

const PAIRS = [
  { from: 'Acme GmbH', to: 'Party A' },
  { from: 'Acme', to: 'Party B' },
];

const localProfile = (preset: string, baseUrl: string): ProfileView => ({
  id: 'prv_local', name: 'Local', kind: 'endpoint', preset, baseUrl, defaultModel: 'm', isActive: false, hasKey: false,
});

describe('isLocalProvider', () => {
  it('accepts the three local server presets on loopback and the mock, and refuses every cloud profile', () => {
    expect(isLocalProvider(localProfile('ollama', 'http://127.0.0.1:11434/v1'))).toBe(true);
    expect(isLocalProvider(localProfile('lmstudio', 'http://127.0.0.1:1234/v1'))).toBe(true);
    expect(isLocalProvider(localProfile('llamacpp', 'http://[::1]:8080/v1'))).toBe(true);
    expect(isLocalProvider({ ...localProfile('ollama', 'http://127.0.0.1:11434/v1'), kind: 'mock' })).toBe(true);
    // A local preset must point at this computer; a cloud preset is never local, even at a loopback address.
    expect(isLocalProvider(localProfile('ollama', 'https://api.example/v1'))).toBe(false);
    expect(isLocalProvider(localProfile('anthropic', 'http://127.0.0.1:11434/v1'))).toBe(false);
    expect(isLocalProvider({ ...localProfile('generic', 'https://api.example/v1'), preset: 'generic' })).toBe(false);
  });
});

describe('the pseudonym map', () => {
  it('replaces names before a call and restores them after, longest name first, in one pass', () => {
    expect(pseudonymiseText('Acme GmbH and Acme agree.', PAIRS)).toBe('Party A and Party B agree.');
    expect(restoreText('Party A and Party B agree.', PAIRS)).toBe('Acme GmbH and Acme agree.');
    // A name that is a piece of a pseudonym or the reverse is never rewritten twice.
    expect(pseudonymiseText('Party A means nothing here.', PAIRS)).toBe('Party A means nothing here.');
  });

  it('pseudonymises message text, parts, tool-call arguments and reasoning text, and leaves other fields alone', () => {
    const req = {
      ...userMessage('Acme GmbH signed'),
      model: 'model-x',
      messages: [
        { role: 'user' as const, content: 'Acme GmbH signed', parts: [{ text: 'Acme GmbH signed', cacheBoundary: true }] },
        { role: 'assistant' as const, content: '', toolCalls: [{ id: 'c1', name: 'note', argumentsJson: '{"party":"Acme"}' }] },
        { role: 'assistant' as const, content: 'thinking', reasoning: [{ text: 'Acme is late', raw: { signature: 'opaque-signature' } }] },
      ],
    };
    const out = pseudonymiseRequest(req, PAIRS);
    expect(out.model).toBe('model-x');
    expect(out.messages[0]?.content).toBe('Party A signed');
    expect(out.messages[0]?.parts?.[0]?.text).toBe('Party A signed');
    expect(out.messages[1]?.toolCalls?.[0]?.argumentsJson).toBe('{"party":"Party B"}');
    expect(out.messages[2]?.reasoning?.[0]?.text).toBe('Party B is late');
    expect(out.messages[2]?.reasoning?.[0]?.raw).toEqual({ signature: 'opaque-signature' });
  });

  it('matches any capitalisation and an NFD or NFC spelling of a name, in both directions', () => {
    const pairs = [{ from: 'Acme GmbH', to: 'Party A' }, { from: 'José', to: 'Party B' }];
    expect(pseudonymiseText('ACME GMBH and acme gmbh and Acme GmbH agree.', pairs)).toBe('Party A and Party A and Party A agree.');
    expect(pseudonymiseText('Jose\u0301 signs.', pairs)).toBe('Party B signs.');
    expect(pseudonymiseText('JOSÉ signs.', pairs)).toBe('Party B signs.');
    expect(restoreText('party a and PARTY B arrive.', pairs)).toBe('Acme GmbH and José arrive.');
    expect(restoreText('Party B and Party A arrive.', pairs)).toBe('José and Acme GmbH arrive.');
    // Full lower case: İ matches i plus a combining dot, in both directions.
    const dotted = [{ from: 'İ', to: 'Party A' }];
    expect(pseudonymiseText('İ arrived.', dotted)).toBe('Party A arrived.');
    expect(pseudonymiseText('i\u0307 arrived.', dotted)).toBe('Party A arrived.');
    expect(restoreText('party a arrived.', [{ from: 'İstanbul', to: 'Party A' }])).toBe('İstanbul arrived.');
  });

  it('matches whole words only, so a short name or pseudonym never corrupts a longer word', () => {
    expect(restoreText('XML and Xylophone and X.', [{ from: 'Acme', to: 'X' }])).toBe('XML and Xylophone and Acme.');
    expect(pseudonymiseText('Ann and Annabel and ann.', [{ from: 'Ann', to: 'X' }])).toBe('X and Annabel and X.');
    expect(restoreText('Party Aides and Party A.', [{ from: 'Acme GmbH', to: 'Party A' }])).toBe('Party Aides and Acme GmbH.');
    expect(restoreText('Party A.', [{ from: 'Acme GmbH', to: 'Party A' }])).toBe('Acme GmbH.');
    expect(pseudonymiseText('Acme GmbHides.', [{ from: 'Acme GmbH', to: 'Party A' }])).toBe('Acme GmbHides.');
    // The pattern hook's word characters: underscore and every kind of number close a word edge.
    expect(restoreText('X_1, X2, X² and X.', [{ from: 'Acme', to: 'X' }])).toBe('X_1, X2, X² and Acme.');
  });

  it('folds expanding capital spellings (ß → ss, ligatures) in both directions', () => {
    const pairs = [{ from: 'Wei\u00DF', to: 'Party A' }, { from: 'Stra\u00DFe', to: 'Party B' }, { from: '\uFB01le', to: 'Party C' }];
    expect(pseudonymiseText('WEISS, Weiss and wei\u00DF agree.', pairs)).toBe('Party A, Party A and Party A agree.');
    expect(pseudonymiseText('STRASSE and Stra\u00DFe close.', pairs)).toBe('Party B and Party B close.');
    expect(pseudonymiseText('FILE and \uFB01le open.', pairs)).toBe('Party C and Party C open.');
    expect(restoreText('party a and PARTY B arrive.', pairs)).toBe('Wei\u00DF and Stra\u00DFe arrive.');
  });

  it('folds the rest of Unicode default case folding (µ → μ) and normalises apostrophes after expansions (ŉ)', () => {
    const pairs = [{ from: 'µ', to: 'Party D' }, { from: '\u0149', to: 'Party E' }];
    expect(pseudonymiseText('\u03BC and \u039C arrive.', pairs)).toBe('Party D and Party D arrive.');
    expect(pseudonymiseText('\u0149 and \u02BCn and \u2019n arrive.', pairs)).toBe('Party E and Party E and Party E arrive.');
    expect(restoreText('party d and party e arrive.', pairs)).toBe('\u00B5 and \u0149 arrive.');
  });

  it('normalises the completed fold to NFC so ΐ matches its uppercase spelling in both directions', () => {
    const pairs = [{ from: '\u0390', to: 'Party A' }];
    const upper = '\u0390'.toUpperCase();
    expect(upper).not.toBe('\u0390');
    expect(pseudonymiseText(`${upper} arrives.`, pairs)).toBe('Party A arrives.');
    expect(pseudonymiseText('\u0390 arrives.', pairs)).toBe('Party A arrives.');
    expect(restoreText('party a arrives.', pairs)).toBe('\u0390 arrives.');
  });

  it('normalises an LV Hangul syllable with a following trailing jamo as one cluster (가 + ᆨ = 각)', () => {
    const pairs = [{ from: '\uAC01', to: 'Party A' }];
    expect(pseudonymiseText('\uAC00\u11A8 and \uAC01 agree.', pairs)).toBe('Party A and Party A agree.');
    expect(restoreText('\uAC01 and \uAC00\u11A8 arrive.', [{ from: 'Elena', to: '\uAC01' }])).toBe('Elena and Elena arrive.');
    const other = [{ from: '\uAC00', to: 'Party B' }];
    expect(pseudonymiseText('\uAC00\u11A8', other)).toBe('\uAC00\u11A8');
  });

  it('treats a script written without spaces as a boundary, and matches inside one anywhere', () => {
    const latin = [{ from: 'Elena', to: 'Party A' }];
    expect(pseudonymiseText('Elena在 here', latin)).toBe('Party A在 here');
    expect(pseudonymiseText('Elenax', latin)).toBe('Elenax');
    const han = [{ from: '田中', to: 'Party A' }];
    expect(pseudonymiseText('田中さんと田中', han)).toBe('Party AさんとParty A');
    const cyrillic = [{ from: 'Иван', to: 'Party A' }];
    expect(pseudonymiseText('Иванов и Иван', cyrillic)).toBe('Иванов и Party A');
  });

  it('rewrites tools, the response schema, stop sequences and image captions; refuses what it cannot rewrite', () => {
    const req = {
      messages: [{ role: 'user' as const, content: [{ type: 'image' as const, mime: 'image/png' as const, bytes: new Uint8Array([1]), hash: 'h', size: 1, caption: 'Acme GmbH sign' }] }],
      responseFormat: { jsonSchemaHint: { properties: { party: { description: 'Acme GmbH', enum: ['Acme'] } }, required: ['party'] } },
      stop: ['Acme GmbH.'],
      tools: [{ name: 'notes.append', description: 'Write about Acme GmbH', parameters: { properties: { party: { description: 'Acme', type: 'string' } }, required: ['party'] } }],
    };
    const mapped = pseudonymiseRequest(req, PAIRS);
    expect((mapped.messages[0]?.content as readonly { caption?: string }[])[0]?.caption).toBe('Party A sign');
    expect(mapped.stop).toEqual(['Party A.']);
    expect(mapped.tools?.[0]?.description).toBe('Write about Party A');
    expect(JSON.stringify(mapped.tools?.[0]?.parameters)).toContain('Party B');
    const schema = JSON.stringify(mapped.responseFormat);
    expect(schema).toContain('Party A');
    expect(schema).toContain('Party B');
    expect(schema).not.toContain('Acme');
    // A tool name or opaque recorded provider reasoning cannot be rewritten: refused, never sent.
    expect(() => pseudonymiseRequest({ ...userMessage('x'), tools: [{ name: 'mcp__Acme__read', description: 'd', parameters: {} }] }, PAIRS)).toThrow(EgressDeniedError);
    expect(() => pseudonymiseRequest({ messages: [{ role: 'assistant', content: '', reasoning: [{ text: 'x', raw: { payload: 'Acme GmbH' } }] }] }, PAIRS)).toThrow(EgressDeniedError);
  });

  it('refuses a schema object whose key set would change or collide, so no property is dropped', () => {
    const pairs = [{ from: 'Elena', to: 'Party' }];
    const probe = {
      properties: { Elena: { type: 'string' }, elena: { type: 'number' }, Party: { type: 'boolean' } },
      required: ['Party', 'Party', 'Party'],
    };
    expect(() => pseudonymiseRequest({ ...userMessage('x'), responseFormat: { jsonSchemaHint: probe } }, pairs)).toThrow(EgressDeniedError);
    expect(() => pseudonymiseRequest({ ...userMessage('x'), tools: [{ name: 'notes.append', description: 'd', parameters: probe }] }, pairs)).toThrow(EgressDeniedError);
  });

  it('rewrites and restores tool-call arguments as escaped JSON, and refuses unparseable arguments', () => {
    const west = [{ from: 'Acme "West"', to: 'Party A' }];
    const quoted = { messages: [{ role: 'assistant' as const, content: '', toolCalls: [{ id: 'c1', name: 'note', argumentsJson: JSON.stringify({ note: 'Acme "West" said' }) }] }] };
    const out = pseudonymiseRequest(quoted, west);
    expect(JSON.parse(out.messages[0]?.toolCalls?.[0]?.argumentsJson ?? '')).toEqual({ note: 'Party A said' });
    expect(out.messages[0]?.toolCalls?.[0]?.argumentsJson ?? '').not.toContain('Acme');
    // A pseudonym with a backslash stays valid, escaped JSON.
    const slash = [{ from: 'Elena', to: 'A\\B' }];
    const escaped = pseudonymiseRequest({ messages: [{ role: 'assistant' as const, content: '', toolCalls: [{ id: 'c1', name: 'note', argumentsJson: '{"note":"Elena said"}' }] }] }, slash);
    const slashText = escaped.messages[0]?.toolCalls?.[0]?.argumentsJson ?? '';
    expect(() => JSON.parse(slashText)).not.toThrow();
    expect(JSON.parse(slashText)).toEqual({ note: 'A\\B said' });
    // Restoring a pseudonym with quotes matches the parsed string, not the escaped wire text.
    const restored = createRestoreStream([{ from: 'Elena', to: 'Party "B"' }]).step({
      finishReason: 'tool_calls',
      toolCalls: [{ id: 'c1', name: 'note', argumentsJson: JSON.stringify({ note: 'Party "B" said' }) }],
    });
    expect(JSON.parse(restored.toolCalls?.[0]?.argumentsJson ?? '')).toEqual({ note: 'Elena said' });
    expect(() => pseudonymiseRequest({ messages: [{ role: 'assistant' as const, content: '', toolCalls: [{ id: 'c1', name: 'note', argumentsJson: '{not json' }] }] }, west)).toThrow(EgressDeniedError);
  });

  it('catches a protected name with underscores in tool names, history calls and JSON or schema keys', () => {
    const pairs = [{ from: 'Acme_Corp', to: 'Party A' }];
    expect(() => pseudonymiseRequest({ ...userMessage('x'), tools: [{ name: 'mcp__Acme_Corp__read', description: 'd', parameters: {} }] }, pairs)).toThrow(EgressDeniedError);
    const schema = JSON.parse('{"properties":{"mcp__Acme_Corp":{"type":"string"}}}') as object;
    expect(() => pseudonymiseRequest({ ...userMessage('x'), tools: [{ name: 'notes.append', description: 'd', parameters: schema }] }, pairs)).toThrow(EgressDeniedError);
    expect(() => pseudonymiseRequest({ messages: [{ role: 'assistant' as const, content: '', toolCalls: [{ id: 'c1', name: 'mcp__Acme_Corp__read', argumentsJson: '{}' }] }] }, pairs)).toThrow(EgressDeniedError);
    expect(() => pseudonymiseRequest({ messages: [{ role: 'assistant' as const, content: '', toolCalls: [{ id: 'c1', name: 'note', argumentsJson: '{"Acme_Corp":"x"}' }] }] }, pairs)).toThrow(EgressDeniedError);
    expect(pseudonymiseText('Acme_Corp signed', pairs)).toBe('Party A signed');
  });

  it('preserves numeric literals and untouched text when rewriting and restoring tool-call arguments', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const raw = '{"id":9007199254740993,"ratio":1.0,"exp":1e3,"flag":true,"nil":null,"note":"Elena"}';
    const out = pseudonymiseRequest({ messages: [{ role: 'assistant' as const, content: '', toolCalls: [{ id: 'c1', name: 'note', argumentsJson: raw }] }] }, pairs);
    const text = out.messages[0]?.toolCalls?.[0]?.argumentsJson ?? '';
    expect(text).toContain('"id":9007199254740993');
    expect(text).toContain('"ratio":1.0');
    expect(text).toContain('"exp":1e3');
    expect(text).toContain('"note":"Party A"');
    const untouched = '{"id":9007199254740993,"ratio":1.0,"note":"nothing to redact"}';
    const same = pseudonymiseRequest({ messages: [{ role: 'assistant' as const, content: '', toolCalls: [{ id: 'c1', name: 'note', argumentsJson: untouched }] }] }, pairs);
    expect(same.messages[0]?.toolCalls?.[0]?.argumentsJson).toBe(untouched);
    const restored = createRestoreStream(pairs).step({ finishReason: 'tool_calls', toolCalls: [{ id: 'c1', name: 'note', argumentsJson: '{"id":9007199254740993,"ratio":1.0,"note":"Party A"}' }] });
    const back = restored.toolCalls?.[0]?.argumentsJson ?? '';
    expect(back).toContain('"id":9007199254740993');
    expect(back).toContain('"ratio":1.0');
    expect(back).toContain('"note":"Elena"');
  });

  it('rewrites decoded string values in serialized tool results and handles an appended envelope as prose', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const result = JSON.stringify({ ok: true, data: { text: 'First line\nElena arrived' } });
    expect(result).toContain('\\nElena');
    const out = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: result }] }, pairs);
    const content = out.messages[0]?.content as string;
    expect(content).not.toContain('Elena');
    expect(JSON.parse(content)).toEqual({ ok: true, data: { text: 'First line\nParty A arrived' } });
    const header = JSON.stringify({ ok: true, data: { content: 'in the untrusted block below' } });
    const envelope = `${header}\n<untrusted source="mcp" id="X">\nElena arrived\n</untrusted>`;
    const withEnvelope = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: envelope }] }, pairs);
    const wire = withEnvelope.messages[0]?.content as string;
    expect(wire).not.toContain('Elena');
    expect(wire).toContain('Party A arrived');
    expect(JSON.parse(wire.slice(0, wire.indexOf('\n')))).toEqual({ ok: true, data: { content: 'in the untrusted block below' } });
    const prose = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: 'First line\nElena arrived' }] }, pairs);
    expect(prose.messages[0]?.content).toBe('First line\nParty A arrived');
    // F17: a pretty-printed JSON result and a result carried as content parts are decoded the same way.
    const pretty = JSON.stringify({ ok: true, data: { text: 'First line\nElena arrived' } }, null, 2);
    expect(pretty).toContain('\\nElena');
    const prettyOut = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: pretty }] }, pairs);
    expect(prettyOut.messages[0]?.content).not.toContain('Elena');
    expect(JSON.parse(prettyOut.messages[0]?.content as string)).toEqual({ ok: true, data: { text: 'First line\nParty A arrived' } });
    const parts = [{ type: 'text' as const, text: JSON.stringify({ ok: true, data: { text: 'First line\nElena arrived' } }) }];
    const partsOut = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: parts }] }, pairs);
    const partText = (partsOut.messages[0]?.content as readonly { text?: string }[])[0]?.text ?? '';
    expect(partText).not.toContain('Elena');
    expect(JSON.parse(partText)).toEqual({ ok: true, data: { text: 'First line\nParty A arrived' } });
  });

  it('rewrites decoded tool results carried as JSON lines in a JSON-mode user message (F20)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const one = { tool: 'scene.read', ok: true, data: { text: 'First line\nElena arrived' } };
    const content = 'Tool results:\n' + JSON.stringify(one) + '\n' + JSON.stringify({ tool: 'note.list', ok: false, error: 'Elena was not found' });
    const out = pseudonymiseRequest({ messages: [{ role: 'user' as const, content }] }, pairs);
    const wire = out.messages[0]?.content as string;
    expect(wire).not.toContain('Elena');
    const [header, first, second] = wire.split('\n');
    expect(header).toBe('Tool results:');
    expect(JSON.parse(first ?? '')).toEqual({ tool: 'scene.read', ok: true, data: { text: 'First line\nParty A arrived' } });
    expect(JSON.parse(second ?? '')).toEqual({ tool: 'note.list', ok: false, error: 'Party A was not found' });
    // The JSON wire's assistant reply is a JSON document too: its decoded strings are rewritten on replay.
    const reply = JSON.stringify({ reply: 'Elena wrote this\nsecond line' });
    expect(reply).toContain('\\nsecond');
    const assistant = pseudonymiseRequest({ messages: [{ role: 'assistant' as const, content: reply }] }, pairs);
    expect(assistant.messages[0]?.content).not.toContain('Elena');
    expect(JSON.parse(assistant.messages[0]?.content as string)).toEqual({ reply: 'Party A wrote this\nsecond line' });
  });

  it('decodes serialized MCP content inside a result envelope (F21)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const resultHeader = JSON.stringify({ tool: 'mcp__srv__read', ok: true, data: { untrusted: true, isError: false, content: 'in the untrusted block below' } });
    const inner = JSON.stringify([{ type: 'text', text: 'First line\nElena arrived' }]);
    expect(inner).toContain('\\nElena');
    const envelope = resultHeader + '\n<<untrusted source="mcp-result:srv › read" id="ABC">>\n' + inner + '\n<</untrusted id="ABC">>';
    for (const message of [
      { role: 'tool' as const, toolCallId: 'c1', content: envelope },
      { role: 'user' as const, content: 'Tool results:\n' + envelope },
    ]) {
      const out = pseudonymiseRequest({ messages: [message] }, pairs);
      const wire = out.messages[0]?.content as string;
      expect(wire).not.toContain('Elena');
      const lines = wire.split('\n');
      const open = lines.findIndex((line) => line.startsWith('<<untrusted '));
      expect(JSON.parse(lines[open + 1] ?? '')).toEqual([{ type: 'text', text: 'First line\nParty A arrived' }]);
    }
  });

  it('refuses a protected match that cannot be cut at cluster boundaries, without naming the party (F22)', () => {
    const pairs = [{ from: 'N', to: 'Party A' }];
    let error: unknown;
    try {
      pseudonymiseText('ŉ arrived', pairs);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(EgressDeniedError);
    const message = String((error as Error).message);
    expect(message).not.toContain('Party A');
    expect(message).not.toContain('ŉ');
    expect(message).not.toMatch(/\bN\b/);
    // Reverse restoration is not guarded: the provider's own text is not refused.
    expect(restoreText('ŉ arrived', [{ from: 'Elena', to: 'N' }])).toBe('ŉ arrived');
  });

  it('refuses an envelope whose source label carries a party name, without naming it (F25)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const header = JSON.stringify({ ok: true, data: { content: 'in the untrusted block below' } });
    const unsafe = header + '\n<<untrusted source="mcp-result:Elena/read" id="ABC">>\nElena arrived\n<</untrusted id="ABC">>';
    let error: unknown;
    try {
      pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: unsafe }] }, pairs);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(EgressDeniedError);
    const message = String((error as Error).message);
    expect(message).not.toContain('Elena');
    expect(message).not.toContain('mcp-result');
    // An underscore-joined name in the label (a connector, tool, hook or file identifier) is caught too.
    const joined = [{ from: 'Elena_Tool', to: 'Party A' }];
    const toolResult = 'Tool results:\n' + header + '\n<<untrusted source="mcp-description:Elena_Tool/read" id="ABC">>\nElena_Tool arrived\n<</untrusted id="ABC">>';
    expect(() => pseudonymiseRequest({ messages: [{ role: 'user' as const, content: toolResult }] }, joined)).toThrow(EgressDeniedError);
    // A label with no party name passes unchanged, and the content is still rewritten.
    const safe = header + '\n<<untrusted source="mcp-result:Other/read" id="ABC">>\nFirst line\nElena arrived\n<</untrusted id="ABC">>';
    const out = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: safe }] }, pairs);
    const wire = out.messages[0]?.content as string;
    expect(wire).toContain('<<untrusted source="mcp-result:Other/read" id="ABC">>');
    expect(wire).not.toContain('Elena');
    expect(wire).toContain('Party A arrived');
  });

  it('decodes a pretty-printed tool result followed by an appended envelope or note (F26)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const pretty = JSON.stringify({ ok: true, data: { text: 'First line\nElena arrived' } }, null, 2);
    expect(pretty).toContain('\\nElena');
    // The same pretty-printed result without a suffix is protected...
    const plain = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: pretty }] }, pairs);
    expect(plain.messages[0]?.content).not.toContain('Elena');
    // ...and stays protected with an appended envelope carrying serialized MCP content.
    const inner = JSON.stringify([{ type: 'text', text: 'Second line\nElena arrived' }]);
    const envelope = pretty + '\n<<untrusted source="mcp-result:Other/read" id="ABC">>\n' + inner + '\n<</untrusted id="ABC">>';
    const out = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: envelope }] }, pairs);
    const wire = out.messages[0]?.content as string;
    expect(wire).not.toContain('Elena');
    const splitAt = wire.indexOf('\n<<untrusted ');
    expect(splitAt).toBeGreaterThan(0);
    expect(JSON.parse(wire.slice(0, splitAt))).toEqual({ ok: true, data: { text: 'First line\nParty A arrived' } });
    const envLines = wire.split('\n');
    const openAt = envLines.findIndex((line) => line.startsWith('<<untrusted '));
    expect(JSON.parse(envLines[openAt + 1] ?? '')).toEqual([{ type: 'text', text: 'Second line\nParty A arrived' }]);
    // An appended hook note after a pretty-printed result is rewritten as prose.
    const withNote = pretty + '\nHook “check” reported:\nElena arrived';
    const noteOut = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: withNote }] }, pairs);
    expect(noteOut.messages[0]?.content).not.toContain('Elena');
    expect(noteOut.messages[0]?.content).toContain('Hook “check” reported:\nParty A arrived');
  });

  it('applies the message’s JSON-aware mapping to cache parts (F27)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const result = JSON.stringify({ ok: true, data: { text: 'First line\nElena arrived' } });
    const tool = pseudonymiseRequest({
      messages: [{ role: 'tool' as const, toolCallId: 'c1', content: result, parts: [{ text: result, cacheBoundary: true }] }],
    }, pairs);
    const toolPart = tool.messages[0]?.parts?.[0]?.text ?? '';
    expect(toolPart).not.toContain('Elena');
    expect(JSON.parse(toolPart)).toEqual({ ok: true, data: { text: 'First line\nParty A arrived' } });
    const userContent = 'Tool results:\n' + JSON.stringify({ tool: 'scene.read', ok: true, data: { text: 'First line\nElena arrived' } });
    const user = pseudonymiseRequest({
      messages: [{ role: 'user' as const, content: userContent, parts: [{ text: userContent, cacheBoundary: true }] }],
    }, pairs);
    const userPart = user.messages[0]?.parts?.[0]?.text ?? '';
    expect(userPart).not.toContain('Elena');
    expect(userPart).toContain('Party A arrived');
    // An assistant message's JSON reply part is decoded too, so an escaped newline does not hide the name.
    const assistantContent = JSON.stringify({ reply: 'Elena wrote this\nsecond line' });
    const assistant = pseudonymiseRequest({
      messages: [{ role: 'assistant' as const, content: assistantContent, parts: [{ text: assistantContent, cacheBoundary: true }] }],
    }, pairs);
    expect(assistant.messages[0]?.parts?.[0]?.text ?? '').not.toContain('Elena');
  });

  it('maps marked cache parts through the same JSON-aware path as the content on every role, and in the adapter payload (F27)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    // The JSON object line keeps a name after an escaped newline: the `n` of `\n` would hide it from whole-word prose matching.
    const json = JSON.stringify({ ok: true, data: { text: 'First line\nElena arrived' } });
    expect(json).toContain('\\nElena');
    for (const role of ['user', 'assistant', 'system'] as const) {
      const line = 'First line\nElena arrived\n' + json;
      const mapped = pseudonymiseRequest({ messages: [{ role, content: line, parts: [{ text: line, cacheBoundary: true }] }] }, pairs);
      expect(mapped.messages[0]?.content).not.toContain('Elena');
      expect(mapped.messages[0]?.content).toContain('Party A arrived');
      expect(mapped.messages[0]?.parts?.[0]?.text ?? '').not.toContain('Elena');
      expect(mapped.messages[0]?.parts?.[0]?.cacheBoundary).toBe(true);
      expect(JSON.parse((mapped.messages[0]?.parts?.[0]?.text ?? '').split('\n').at(-1) ?? '')).toEqual({ ok: true, data: { text: 'First line\nParty A arrived' } });
    }
    const tool = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: json, parts: [{ text: json, cacheBoundary: true }] }] }, pairs);
    expect(tool.messages[0]?.parts?.[0]?.text ?? '').not.toContain('Elena');
    expect(tool.messages[0]?.parts?.[0]?.cacheBoundary).toBe(true);
    // The Anthropic payload with explicit caching sends the marked user message as parts; the wire part is redacted too.
    const spec = resolveRoute({ preset: 'anthropic', baseUrl: 'https://x.example/v1' }, 'claude-sonnet-5-5');
    const ctx: AdapterContext = { baseUrl: 'https://x.example/v1', model: 'claude-sonnet-5-5', quirks: spec.quirks, caps: spec.caps };
    const longContext = 'Context line.\n'.repeat(200) + json;
    const req = pseudonymiseRequest({ messages: [{ role: 'user', content: longContext, parts: [{ text: longContext, cacheBoundary: true }] }] }, pairs);
    const cache = cacheSettingsFor({ mode: 'auto' }, ctx.caps, 'profile-1', req);
    expect(cache).toBeDefined();
    const payload = JSON.stringify(anthropicMessagesAdapter.buildBody({ ...bodyInput(req, ctx), ...(cache === undefined ? {} : { cache }) }));
    expect(payload).not.toContain('Elena');
    expect(payload).toContain('Party A arrived');
    expect(payload).toContain('cache_control');
  });

  it('refuses an envelope whose JSON-shaped body cannot be parsed, instead of matching it as prose (F29)', () => {
    const pairs = [{ from: 'Acme "West"', to: 'Party A' }];
    const inner = JSON.stringify([{ type: 'text', text: 'First line\nAcme "West" arrived' }]);
    // A hidden character revealed by spotlight's neutralise becomes \u{E200B} inside the serialized array, breaking the escape.
    const neutralised = inner.replace('First line', 'First line\u200B').replace('\u200B', '\\u{E200B}');
    expect(neutralised).not.toBe(inner);
    for (const source of ['mcp:srv/read', 'project:notes.md']) {
      const envelope = `<<untrusted source="${source}" id="ABC">>\n${neutralised}\n<</untrusted id="ABC">>`;
      let error: unknown;
      try {
        pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: envelope }] }, pairs);
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(EgressDeniedError);
      expect(String((error as Error).message)).not.toContain('Acme');
      expect(String((error as Error).message)).not.toContain('West');
    }
    // Envelope prose that merely opens with a bracket stays prose and is rewritten, not refused.
    const prose = `<<untrusted source="mcp:Other/read" id="ABC">>\n[draft] Acme "West" arrived\n<</untrusted id="ABC">>`;
    const mapped = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: prose }] }, pairs).messages[0]?.content as string;
    expect(mapped).toContain('Party A arrived');
  });

  it('decodes envelope arrays that start with true, false or null before the malformed-JSON check (F32)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    for (const [head, first] of [['true', true], ['false', false], ['null', null]] as const) {
      const inner = JSON.stringify([first, 'First line\nElena arrived']);
      expect(inner.startsWith(`[${head}`)).toBe(true);
      const envelope = `<<untrusted source="mcp:srv/read" id="ABC">>\n${inner}\n<</untrusted id="ABC">>`;
      const out = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: envelope }] }, pairs).messages[0]?.content as string;
      expect(out).not.toContain('Elena');
      const lines = out.split('\n');
      const open = lines.findIndex((line) => line.startsWith('<<untrusted '));
      expect(JSON.parse(lines[open + 1] ?? '')).toEqual([first, 'First line\nParty A arrived']);
    }
    // A malformed neutralised array that starts with true is refused, not matched as prose.
    const brokenInner = JSON.stringify([true, 'First line\nElena "West" arrived']).replace('First line', 'First line\u200B').replace('\u200B', '\\u{E200B}');
    expect(brokenInner.startsWith('[true')).toBe(true);
    const broken = `<<untrusted source="mcp:srv/read" id="ABC">>\n${brokenInner}\n<</untrusted id="ABC">>`;
    expect(() => pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: broken }] }, [{ from: 'Elena "West"', to: 'Party A' }])).toThrow(EgressDeniedError);
  });

  it('validates the complete envelope marker grammar and matching ids, and checks both markers before copying them (F30)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const header = JSON.stringify({ ok: true, data: { content: 'in the untrusted block below' } });
    const refuse = (content: string): string => {
      try {
        pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content }] }, pairs);
        return '';
      } catch (error) {
        expect(error).toBeInstanceOf(EgressDeniedError);
        return String((error as Error).message);
      }
    };
    // A recognized envelope whose closing marker id carries a party name is refused, not copied.
    const closeMessage = refuse(header + '\n<<untrusted source="mcp-result:Other/read" id="Elena">>\nElena arrived\n<</untrusted id="Elena">>');
    expect(closeMessage).not.toBe('');
    expect(closeMessage).not.toContain('Elena');
    // An extra field makes the opening marker malformed: it is prose, so names in the marker and content are redacted.
    const extra = header + '\n<<untrusted source="mcp-result:Other/read" id="ABC" note="Elena">>\nElena arrived\n<</untrusted id="ABC">>';
    const extraOut = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: extra }] }, pairs).messages[0]?.content as string;
    expect(extraOut).not.toContain('Elena');
    expect(extraOut).toContain('Party A arrived');
    // Ids that do not match are not an envelope: the lines are prose and names in the marker or content are redacted.
    const mismatched = header + '\n<<untrusted source="mcp-result:Other/read" id="ABC">>\nElena arrived\n<</untrusted id="XYZ">>';
    const mismatchedOut = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: mismatched }] }, pairs).messages[0]?.content as string;
    expect(mismatchedOut).not.toContain('Elena');
    expect(mismatchedOut).toContain('Party A arrived');
    // Only the closing marker with the matching id ends the envelope; a different-id close before it stays content.
    const nested = header + '\n<<untrusted source="mcp-result:Other/read" id="ABC">>\n<</untrusted id="XYZ">\nElena arrived\n<</untrusted id="ABC">>';
    const nestedOut = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: nested }] }, pairs).messages[0]?.content as string;
    expect(nestedOut).not.toContain('Elena');
    expect(nestedOut).toContain('Party A arrived');
    expect(nestedOut).toContain('<</untrusted id="ABC">>');
    // An unmatched opening line is prose and does not hide a later matching envelope.
    const unmatched = header + '\n<<untrusted source="mcp-result:Other/read" id="NOPE">>\nElena once\n<<untrusted source="mcp-result:Other/read" id="ABC">>\nElena arrived\n<</untrusted id="ABC">>';
    const unmatchedOut = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: unmatched }] }, pairs).messages[0]?.content as string;
    expect(unmatchedOut).not.toContain('Elena');
    expect(unmatchedOut).toContain('<</untrusted id="ABC">>');
  });

  it('splits a loaded-tool descriptor into description and schema before classifying JSON (F34)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const schema = JSON.stringify({ type: 'object', properties: { q: { type: 'string', description: 'Elena runs' } } });
    for (const description of ['{"example": "Elena"} and more', JSON.stringify({ example: 'Elena' })]) {
      const envelope = `<<untrusted source="mcp-description:Story/read" id="ABC">>\n${description}\nparams: ${schema}\n<</untrusted id="ABC">>`;
      const out = pseudonymiseRequest({ messages: [{ role: 'user' as const, content: envelope }] }, pairs).messages[0]?.content as string;
      expect(out).not.toContain('Elena');
      const lines = out.split('\n');
      const paramsAt = lines.findIndex((line) => line.startsWith('params: '));
      expect(JSON.parse((lines[paramsAt] ?? '').slice('params: '.length))).toEqual({ type: 'object', properties: { q: { type: 'string', description: 'Party A runs' } } });
    }
    // A descriptor whose final params line is JSON-shaped but malformed stays fail-closed.
    const malformed = `<<untrusted source="mcp-description:Story/read" id="ABC">>\nDescribe it.\nparams: {"type":"object","properties":{"q":{"description":"Elena \\"West\\""}}\n<</untrusted id="ABC">>`;
    expect(() => pseudonymiseRequest({ messages: [{ role: 'user' as const, content: malformed }] }, [{ from: 'Elena "West"', to: 'Party A' }])).toThrow(EgressDeniedError);
  });

  it('decodes complete JSON lines after prose inside a string MCP result envelope, without nested markers (F36)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const jsonLine = JSON.stringify({ tool: 'scene.read', ok: true, data: { text: 'First line\nElena arrived' } });
    expect(jsonLine).toContain('\\nElena');
    const inner = 'Found the passage:\n<<untrusted source="hook:Elena" id="XYZ">>\n' + jsonLine;
    const envelope = `<<untrusted source="mcp:Other/read" id="ABC">>\n${inner}\n<</untrusted id="ABC">>`;
    const out = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: envelope }] }, pairs).messages[0]?.content as string;
    expect(out).not.toContain('Elena');
    expect(out).toContain('Found the passage:');
    const lines = out.split('\n');
    const open = lines.findIndex((line) => line.startsWith('<<untrusted source="mcp:Other/read"'));
    const jsonOut = lines.findIndex((line) => line.startsWith('{"tool":"scene.read"'));
    expect(jsonOut).toBeGreaterThan(open);
    expect(JSON.parse(lines[jsonOut] ?? '')).toEqual({ tool: 'scene.read', ok: true, data: { text: 'First line\nParty A arrived' } });
    // The inner marker line is prose, not a nested envelope: its label is redacted rather than parsed.
    expect(lines[open + 2]).toContain('hook:Party A');
  });

  it('keeps numbered citations, plain quoted annotations, inch marks and Markdown links on the prose path (F37, F39, F41)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    for (const line of ['[1] Elena arrived', '[1, 2] Elena arrived', '[1](https://example.test) Elena arrived', '[text](https://example.test) Elena arrived', '[1, 2] Smith said "Elena" argued', '["quoted label"](https://example.test) Elena arrived', '[the "Elena" chapter](https://example.test) arrived', '[Note: "Elena" is here]', '[12" screen for Elena]', '[the 12" Elena screen](https://example.test)']) {
      const envelope = `<<untrusted source="mcp:Other/read" id="ABC">>\n${line}\n<</untrusted id="ABC">>`;
      const out = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: envelope }] }, pairs).messages[0]?.content as string;
      expect(out).toContain('Party A');
      expect(out).toContain(line.slice(0, line.indexOf('Elena')));
      expect(out).not.toContain('Elena');
    }
  });

  it('refuses a malformed nested-array envelope whose later string hides a protected name (F38)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    // The trailing comma keeps the array from parsing; the nested numeric array comes before the string.
    const brokenInner = `[[1], ${JSON.stringify('First line\nElena arrived')},]`;
    expect(brokenInner).toContain('\\nElena');
    expect(() => JSON.parse(brokenInner)).toThrow();
    const envelope = `<<untrusted source="mcp:srv/read" id="ABC">>\n${brokenInner}\n<</untrusted id="ABC">>`;
    expect(() => pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: envelope }] }, pairs)).toThrow(EgressDeniedError);
  });

  it('decodes or refuses escaped JSON-shaped Markdown labels and malformed arrays with a trailing paren (F40, F41)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    // A complete Markdown link whose label is a valid JSON string holding an escaped name is decoded in place.
    const label = JSON.stringify('First line\nElena arrived');
    expect(label).toContain('\\nElena');
    const valid = `<<untrusted source="mcp:Other/read" id="ABC">>\n[${label}](https://example.test)\n<</untrusted id="ABC">>`;
    const out = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: valid }] }, pairs).messages[0]?.content as string;
    expect(out).not.toContain('Elena');
    const line = out.split('\n').find((candidate) => candidate.startsWith('[')) ?? '';
    const suffixAt = line.lastIndexOf('(https://example.test)');
    expect(suffixAt).toBeGreaterThan(0);
    expect(line.endsWith(']')).toBe(false);
    expect(JSON.parse(line.slice(1, suffixAt - 1))).toBe('First line\nParty A arrived');
    expect(line.slice(suffixAt)).toBe('(https://example.test)');
    // A malformed JSON-shaped array with JSON string escapes stays refused with a trailing `(` or `(url)` too.
    const brokenInner = `[[1], ${JSON.stringify('First line\nElena arrived')},]`;
    for (const suffix of ['(', '(url)']) {
      const envelope = `<<untrusted source="mcp:srv/read" id="ABC">>\n${brokenInner}${suffix}\n<</untrusted id="ABC">>`;
      let error: unknown;
      try {
        pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: envelope }] }, pairs);
      } catch (thrown) {
        error = thrown;
      }
      expect(error, suffix).toBeInstanceOf(EgressDeniedError);
      expect(String((error as Error).message)).not.toContain('Elena');
    }
  });

  it('parses the full bracketed JSON array of an escaped Markdown label, whatever its first token (F42)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    for (const [head, first] of [['1', 1], ['true', true], ['false', false], ['null', null]] as const) {
      const array = `[${head}, ${JSON.stringify('First line\nElena arrived')}]`;
      expect(() => JSON.parse(array)).not.toThrow();
      const envelope = `<<untrusted source="mcp:Other/read" id="ABC">>\n${array}(https://example.test)\n<</untrusted id="ABC">>`;
      const out = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: envelope }] }, pairs).messages[0]?.content as string;
      expect(out).not.toContain('Elena');
      const line = out.split('\n').find((candidate) => candidate.startsWith('[')) ?? '';
      const suffixAt = line.lastIndexOf('(https://example.test)');
      expect(suffixAt).toBeGreaterThan(0);
      expect(JSON.parse(line.slice(0, suffixAt))).toEqual([first, 'First line\nParty A arrived']);
      expect(line.slice(suffixAt)).toBe('(https://example.test)');
      // A trailing comma keeps the array malformed; with an escaped string inside it is refused, not prose.
      const broken = `[${head}, ${JSON.stringify('First line\nElena arrived')},](url)`;
      const brokenEnvelope = `<<untrusted source="mcp:Other/read" id="ABC">>\n${broken}\n<</untrusted id="ABC">>`;
      expect(() => pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: brokenEnvelope }] }, pairs), head).toThrow(EgressDeniedError);
    }
  });

  it('maps a params schema after an ordinary or escaped-label Markdown link prefix (F43)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const schema = JSON.stringify({ type: 'object', properties: { q: { type: 'string', description: 'First line\nElena arrived' } } });
    const expectedSchema = { type: 'object', properties: { q: { type: 'string', description: 'First line\nParty A arrived' } } };
    const plain = `[Elena](https://example.test) params: ${schema}`;
    const plainEnvelope = `<<untrusted source="mcp:Other/read" id="ABC">>\n${plain}\n<</untrusted id="ABC">>`;
    const plainOut = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: plainEnvelope }] }, pairs).messages[0]?.content as string;
    expect(plainOut).not.toContain('Elena');
    const plainLine = plainOut.split('\n').find((line) => line.startsWith('[')) ?? '';
    expect(plainLine.startsWith('[Party A](https://example.test) params: ')).toBe(true);
    expect(JSON.parse(plainLine.slice(plainLine.indexOf('params: ') + 'params: '.length))).toEqual(expectedSchema);
    const label = JSON.stringify('First line\nElena arrived');
    const escaped = `[${label}](https://example.test) params: ${schema}`;
    const escapedEnvelope = `<<untrusted source="mcp:Other/read" id="ABC">>\n${escaped}\n<</untrusted id="ABC">>`;
    const escapedOut = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: escapedEnvelope }] }, pairs).messages[0]?.content as string;
    expect(escapedOut).not.toContain('Elena');
    const escapedLine = escapedOut.split('\n').find((line) => line.startsWith('[')) ?? '';
    const suffixAt = escapedLine.lastIndexOf('(https://example.test) params: ');
    expect(suffixAt).toBeGreaterThan(0);
    expect(JSON.parse(escapedLine.slice(0, suffixAt))).toEqual(['First line\nParty A arrived']);
    expect(JSON.parse(escapedLine.slice(suffixAt + '(https://example.test) params: '.length))).toEqual(expectedSchema);
  });

  it('accepts a citation followed by an independently valid JSON line, and refuses an unfinished container (F44)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const jsonLine = JSON.stringify({ tool: 'scene.read', ok: true, data: { text: 'First line\nElena arrived' } });
    const inner = `[1] Smith 2020\n${jsonLine}`;
    const envelope = `<<untrusted source="mcp:Other/read" id="ABC">>\n${inner}\n<</untrusted id="ABC">>`;
    const out = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: envelope }] }, pairs).messages[0]?.content as string;
    expect(out).not.toContain('Elena');
    expect(out).toContain('[1] Smith 2020');
    const jsonOut = out.split('\n').find((line) => line.startsWith('{"tool":"scene.read"')) ?? '';
    expect(JSON.parse(jsonOut)).toEqual({ tool: 'scene.read', ok: true, data: { text: 'First line\nParty A arrived' } });
    // A malformed multiline container holding JSON string escapes stays refused.
    const malformedMultiline = `[\n${JSON.stringify('First line\nElena arrived')},\n]`;
    expect(() => JSON.parse(malformedMultiline)).toThrow();
    const unfinishedEnvelope = `<<untrusted source="mcp:srv/read" id="ABC">>\n${malformedMultiline}\n<</untrusted id="ABC">>`;
    expect(() => pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: unfinishedEnvelope }] }, pairs)).toThrow(EgressDeniedError);
  });

  it('ignores quoted closing delimiters when scanning a multiline JSON container (F45)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const malformed = `["]",\n${JSON.stringify('First line\nElena arrived')},\n]`;
    expect(malformed.split('\n')[0]).toBe('["]",');
    expect(() => JSON.parse(malformed)).toThrow();
    const envelope = `<<untrusted source="mcp:srv/read" id="ABC">>\n${malformed}\n<</untrusted id="ABC">>`;
    expect(() => pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: envelope }] }, pairs)).toThrow(EgressDeniedError);
  });

  it('decodes pretty-printed multiline JSON following a citation, and refuses malformed escaped spans (F46)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const pretty = JSON.stringify({ text: 'First line\nElena arrived' }, null, 2);
    const inner = `[1] Smith 2020\n${pretty}`;
    const envelope = `<<untrusted source="mcp:Other/read" id="ABC">>\n${inner}\n<</untrusted id="ABC">>`;
    const out = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: envelope }] }, pairs).messages[0]?.content as string;
    expect(out).not.toContain('Elena');
    expect(out).toContain('[1] Smith 2020');
    const outLines = out.split('\n');
    const start = outLines.findIndex((line) => line === '{');
    expect(start).toBeGreaterThan(0);
    const end = outLines.findIndex((line, index) => index > start && line === '}');
    expect(end).toBeGreaterThan(start);
    expect(JSON.parse(outLines.slice(start, end + 1).join('\n'))).toEqual({ text: 'First line\nParty A arrived' });
    // A malformed pretty-printed span holding a JSON string escape stays refused.
    const malformed = `[1] Smith 2020\n{\n  "text": ${JSON.stringify('First line\nElena arrived')},\n}`;
    expect(() => JSON.parse(malformed)).toThrow();
    const malformedEnvelope = `<<untrusted source="mcp:Other/read" id="ABC">>\n${malformed}\n<</untrusted id="ABC">>`;
    expect(() => pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: malformedEnvelope }] }, pairs)).toThrow(EgressDeniedError);
  });

  it('ignores params markers inside a Markdown label when locating the schema (F47)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const schema = JSON.stringify({ description: 'First line\nElena arrived' });
    const line = `[params: documentation](https://example.test) params: ${schema}`;
    const envelope = `<<untrusted source="mcp:Other/read" id="ABC">>\n${line}\n<</untrusted id="ABC">>`;
    const out = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: envelope }] }, pairs).messages[0]?.content as string;
    expect(out).not.toContain('Elena');
    const outLine = out.split('\n').find((candidate) => candidate.startsWith('[')) ?? '';
    expect(outLine.startsWith('[params: documentation](https://example.test) params: ')).toBe(true);
    const markerAt = outLine.lastIndexOf('params: ');
    expect(markerAt).toBeGreaterThan(outLine.indexOf('documentation'));
    expect(JSON.parse(outLine.slice(markerAt + 'params: '.length))).toEqual({ description: 'First line\nParty A arrived' });
  });

  it('decodes multiline JSON whose opener shares the citation line, for objects and arrays (F48)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    for (const [open, close, json, expected] of [
      ['{', '}', `{\n  "text": ${JSON.stringify('First line\nElena arrived')}\n}`, { text: 'First line\nParty A arrived' }],
      ['[', ']', `[\n  ${JSON.stringify('First line\nElena arrived')}\n]`, ['First line\nParty A arrived']],
    ] as const) {
      const inner = `[1] Smith 2020 ${json}`;
      expect(inner.split('\n')[0]).toBe(`[1] Smith 2020 ${open}`);
      const envelope = `<<untrusted source="mcp:Other/read" id="ABC">>\n${inner}\n<</untrusted id="ABC">>`;
      const out = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: envelope }] }, pairs).messages[0]?.content as string;
      expect(out).not.toContain('Elena');
      expect(out).toContain('[1] Smith 2020 ');
      const jsonStart = out.indexOf(open, out.indexOf('Smith 2020') + 'Smith 2020'.length);
      const jsonEnd = out.lastIndexOf(close);
      expect(jsonStart).toBeGreaterThan(0);
      expect(JSON.parse(out.slice(jsonStart, jsonEnd + 1))).toEqual(expected);
      // The same opener with a malformed escaped container is refused.
      const malformed = `[1] Smith 2020 ${json.replace(`\n${close}`, `,\n${close}`)}`;
      expect(() => JSON.parse(malformed.slice(malformed.indexOf(open)))).toThrow();
      const badEnvelope = `<<untrusted source="mcp:Other/read" id="ABC">>\n${malformed}\n<</untrusted id="ABC">>`;
      expect(() => pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: badEnvelope }] }, pairs)).toThrow(EgressDeniedError);
    }
  });

  it('keeps a prose quote from hiding a following JSON object (F51)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const object = JSON.stringify({ text: 'First line\nElena arrived' });
    expect(object).toContain('\\nElena');
    const content = `She wrote "draft ${object}`;
    const out = pseudonymiseRequest({ messages: [{ role: 'user' as const, content }] }, pairs).messages[0]?.content as string;
    expect(out).not.toContain('Elena');
    expect(out.startsWith('She wrote "draft ')).toBe(true);
    const jsonStart = out.indexOf('{');
    expect(jsonStart).toBeGreaterThan(0);
    expect(JSON.parse(out.slice(jsonStart))).toEqual({ text: 'First line\nParty A arrived' });
  });

  it('prefers a complete JSON array at the cursor over a competing Markdown link prefix (F52)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const array = `[${JSON.stringify('a](b)')}, ${JSON.stringify('First line\nElena arrived')}]`;
    expect(array).toContain('](b)');
    expect(array).toContain('\\nElena');
    for (const content of [array, `${array}(https://example.test)`]) {
      const out = pseudonymiseRequest({ messages: [{ role: 'user' as const, content }] }, pairs).messages[0]?.content as string;
      expect(out).not.toContain('Elena');
      const jsonEnd = out.lastIndexOf(']') + 1;
      expect(JSON.parse(out.slice(0, jsonEnd))).toEqual(['a](b)', 'First line\nParty A arrived']);
      expect(out.slice(jsonEnd)).toBe(content.slice(content.lastIndexOf(']') + 1));
    }
    // A Markdown link whose label is not a JSON array still takes the link path, before a decodable array.
    const link = `[draft](https://example.test) ${array}`;
    const out = pseudonymiseRequest({ messages: [{ role: 'user' as const, content: link }] }, pairs).messages[0]?.content as string;
    expect(out).not.toContain('Elena');
    expect(out.startsWith('[draft](https://example.test) [')).toBe(true);
    const jsonStart = out.indexOf('[', out.indexOf('example.test') + 1);
    expect(JSON.parse(out.slice(jsonStart))).toEqual(['a](b)', 'First line\nParty A arrived']);
  });

  it('refuses truncated escaped objects or arrays after ordinary prose (F53)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const value = JSON.stringify('First line\nElena arrived');
    expect(value).toContain('\\nElena');
    const wrappedTail = JSON.stringify('second\nElena arrived');
    const hardWrapped = `Tool returned: {"text": "First line\n${wrappedTail.slice(1)}`;
    expect(hardWrapped).not.toContain('}');
    for (const fragment of [`Tool returned: {"text": ${value}`, `Tool returned: [${value}`, hardWrapped, `She wrote "draft ${hardWrapped}`]) {
      for (const message of [
        { role: 'tool' as const, toolCallId: 'c1', content: fragment },
        { role: 'user' as const, content: fragment },
      ]) {
        let error: unknown;
        try {
          pseudonymiseRequest({ messages: [message] }, pairs);
        } catch (thrown) {
          error = thrown;
        }
        expect(error).toBeInstanceOf(EgressDeniedError);
        expect(String((error as Error).message)).not.toContain('Elena');
      }
    }
  });

  it('refuses escaped names in non-candidate brackets while keeping unescaped quoted prose (F55)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const value = JSON.stringify('First line\nElena arrived');
    for (const line of [`[Note: ${value}]`, `[see ${value}]`, `He said "draft [Note: ${value}]`, `He said "draft [see ${value}]`]) {
      for (const message of [
        { role: 'user' as const, content: line },
        { role: 'tool' as const, toolCallId: 'c1', content: line },
      ]) {
        let error: unknown;
        try {
          pseudonymiseRequest({ messages: [message] }, pairs);
        } catch (thrown) {
          error = thrown;
        }
        expect(error).toBeInstanceOf(EgressDeniedError);
        expect(String((error as Error).message)).not.toContain('Elena');
      }
    }
    const prose = pseudonymiseRequest({ messages: [{ role: 'user' as const, content: '[Note: "Elena" is here]' }] }, pairs).messages[0]?.content as string;
    expect(prose).toBe('[Note: "Party A" is here]');
  });

  it('does not let a Markdown link swallow escaped names in its destination (F56, F57)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const labelText = JSON.stringify('First line\nElena arrived');
    const destinationText = JSON.stringify('x\nElena y');
    for (const line of [`[a]([${destinationText}])`, `[a](url ${labelText})`, `[${labelText}](url ${destinationText})`, `[He said "draft](url ${labelText})`]) {
      let error: unknown;
      try {
        pseudonymiseRequest({ messages: [{ role: 'user' as const, content: line }] }, pairs);
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(EgressDeniedError);
      expect(String((error as Error).message)).not.toContain('Elena');
    }
    const safe = pseudonymiseRequest({ messages: [{ role: 'user' as const, content: '[a](https://example.test) Elena arrived' }] }, pairs).messages[0]?.content as string;
    expect(safe).toBe('[a](https://example.test) Party A arrived');
  });

  it('checks Markdown titles after balanced parentheses in URLs (F58)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const title = JSON.stringify('First line\nElena arrived');
    const label = JSON.stringify('First line\nElena arrived');
    const refused = [
      `[a](https://example.test/Foo_(bar) ${title})`,
      `[a](https://example.test/Foo_(bar) '${title.slice(1, -1)}')`,
      `[${label}](https://example.test/Foo_(bar) ${JSON.stringify('x\nElena y')})`,
    ];
    for (const line of refused) {
      let error: unknown;
      try {
        pseudonymiseRequest({ messages: [{ role: 'user' as const, content: line }] }, pairs);
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(EgressDeniedError);
      expect(String((error as Error).message)).not.toContain('Elena');
    }
    const safeLabel = `[${label}](https://example.test/Foo_(bar) "title")`;
    const safeLabelOut = pseudonymiseRequest({ messages: [{ role: 'user' as const, content: safeLabel }] }, pairs).messages[0]?.content as string;
    expect(safeLabelOut).not.toContain('Elena');
    expect(safeLabelOut).toContain('Party A arrived');
    expect(safeLabelOut.endsWith('](https://example.test/Foo_(bar) "title")')).toBe(true);
    const safeLink = '[a](https://example.test/Foo_(bar) "title") Elena arrived';
    const safeLinkOut = pseudonymiseRequest({ messages: [{ role: 'user' as const, content: safeLink }] }, pairs).messages[0]?.content as string;
    expect(safeLinkOut).toBe('[a](https://example.test/Foo_(bar) "title") Party A arrived');
  });

  it('keeps overlapping destinations after JSON labels linear without rescanning their contents (F59)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const nested = `${'[]('.repeat(50_000)}${')'.repeat(50_000)}`;
    const out = pseudonymiseRequest({ messages: [{ role: 'user' as const, content: nested }] }, pairs).messages[0]?.content as string;
    expect(out).toBe(nested);
  });

  it('keeps unfinished titles and angle-bracketed URLs from hiding later escaped titles (F60, F61)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const title = JSON.stringify('First line\nElena arrived');
    const refused = [
      `[one](https://one.test "unfinished [two](https://two.test ${title})`,
      `[one](https://one.test "unfinished) [two](https://two.test ${title})`,
      `[a](<https://example.test/a_(b> ${title})`,
      `[a](<https://example.test/a)b> ${title})`,
    ];
    for (const line of refused) {
      let error: unknown;
      try {
        pseudonymiseRequest({ messages: [{ role: 'user' as const, content: line }] }, pairs);
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(EgressDeniedError);
      expect(String((error as Error).message)).not.toContain('Elena');
    }
    const safe = '[a](<https://example.test/a_(b)> "title") Elena arrived';
    const safeOut = pseudonymiseRequest({ messages: [{ role: 'user' as const, content: safe }] }, pairs).messages[0]?.content as string;
    expect(safeOut).toBe('[a](<https://example.test/a_(b)> "title") Party A arrived');
  });

  it('requires a complete angle destination before skipping across later links (F62)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const title = JSON.stringify('First line\nElena arrived');
    const lines = [
      `[a](<https://one.test [two](https://two.test ${title}) 2 > 1`,
      `[a](<https://one.test ${title} no close [two](https://two.test ${title})`,
    ];
    for (const line of lines) {
      let error: unknown;
      try {
        pseudonymiseRequest({ messages: [{ role: 'user' as const, content: line }] }, pairs);
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(EgressDeniedError);
      expect(String((error as Error).message)).not.toContain('Elena');
    }
  });

  it('keeps parenthesized Markdown titles inside the escape check (F63)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const escaped = JSON.stringify('First line\nElena arrived').slice(1, -1);
    const lines = [
      `[a](<https://example.test/Foo)> (${escaped}))`,
      `[a](https://example.test/Foo_(bar) (${escaped}))`,
    ];
    for (const line of lines) {
      let error: unknown;
      try {
        pseudonymiseRequest({ messages: [{ role: 'user' as const, content: line }] }, pairs);
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(EgressDeniedError);
      expect(String((error as Error).message)).not.toContain('Elena');
    }
    const safe = '[a](<https://example.test/Foo)> (title)) Elena arrived';
    const safeOut = pseudonymiseRequest({ messages: [{ role: 'user' as const, content: safe }] }, pairs).messages[0]?.content as string;
    expect(safeOut).toBe('[a](<https://example.test/Foo)> (title)) Party A arrived');
  });

  it('does not pair an unfinished angle destination with a later link closure (F64)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const title = JSON.stringify('First line\nElena arrived');
    const lines = [
      `{"a":"[one](<unfinished"} [two](<https://two.test> ${title})`,
      `{"a":"[one](<unfinished"} [one](<unfinished [two](<https://two.test> ${title})`,
      `{"a":"[one](<unfinished"} [two](https://two.test ${title}>)`,
      `[a](<https://example.test/a](b> ${title})`,
      `[a](<x)[b](y)> ${title})`,
    ];
    for (const line of lines) {
      let error: unknown;
      try {
        pseudonymiseRequest({ messages: [{ role: 'user' as const, content: line }] }, pairs);
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(EgressDeniedError);
      expect(String((error as Error).message)).not.toContain('Elena');
    }
  });

  it('limits angle-destination refusals to Markdown links (F67)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const backslash = String.fromCharCode(92);
    const prose = `Elena saved the draft (see <C:${backslash}temp>)`;
    const out = pseudonymiseRequest({ messages: [{ role: 'user' as const, content: prose }] }, pairs).messages[0]?.content as string;
    expect(out).toBe(`Party A saved the draft (see <C:${backslash}temp>)`);
  });

  it('checks angle destinations after multiline JSON array labels (F68)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const title = JSON.stringify('First line\nElena arrived');
    const lines = [
      `[\n  1,\n  2\n](<https://example.test/a_(b> ${title})`,
      `[\n  "row"\n]( <https://example.test/a)b> ${title})`,
    ];
    for (const line of lines) {
      let error: unknown;
      try {
        pseudonymiseRequest({ messages: [{ role: 'user' as const, content: line }] }, pairs);
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(EgressDeniedError);
      expect(String((error as Error).message)).not.toContain('Elena');
    }
  });

  it('bounds parse work for deeply nested invalid JSON candidates while adjacent valid objects still decode (F54)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const nested = `${'['.repeat(5000)}x${']'.repeat(5000)}`;
    let error: unknown;
    try {
      pseudonymiseRequest({ messages: [{ role: 'user' as const, content: nested }] }, pairs);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(EgressDeniedError);
    const validNested = JSON.stringify({ a: { b: { c: 'First line\nElena arrived' } } });
    const out = pseudonymiseRequest({ messages: [{ role: 'user' as const, content: `note ${validNested}` }] }, pairs).messages[0]?.content as string;
    expect(out).not.toContain('Elena');
    expect(JSON.parse(out.slice(out.indexOf('{')))).toEqual({ a: { b: { c: 'First line\nParty A arrived' } } });
    const adjacent = '{}'.repeat(2000);
    const adjacentOut = pseudonymiseRequest({ messages: [{ role: 'user' as const, content: `${validNested} ${adjacent}` }] }, pairs).messages[0]?.content as string;
    expect(adjacentOut).not.toContain('Elena');
    expect(adjacentOut.endsWith(adjacent)).toBe(true);
  });

  it('handles many unmatched brackets on separate lines and one line, and many adjacent JSON objects without quadratic work or deep recursion (F49, F50)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const brackets = '[\n'.repeat(20_000);
    const bracketsEnvelope = `<<untrusted source="mcp:Other/read" id="ABC">>\n${brackets}\n<</untrusted id="ABC">>`;
    const bracketsOut = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: bracketsEnvelope }] }, pairs).messages[0]?.content as string;
    expect(bracketsOut).toContain(brackets);
    const flatBrackets = '['.repeat(20_000);
    const flatEnvelope = `<<untrusted source="mcp:Other/read" id="ABC">>\n${flatBrackets}\n<</untrusted id="ABC">>`;
    const flatOut = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: flatEnvelope }] }, pairs).messages[0]?.content as string;
    expect(flatOut).toContain(flatBrackets);
    const objects = '{}'.repeat(20_000);
    const objectsEnvelope = `<<untrusted source="mcp:Other/read" id="ABC">>\n${objects}\n<</untrusted id="ABC">>`;
    const objectsOut = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content: objectsEnvelope }] }, pairs).messages[0]?.content as string;
    expect(objectsOut).toContain(objects);
  });

  it('splits a very long pretty-printed JSON array off an appended envelope in one pass (F31)', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const bigObject = { ok: true, items: Array.from({ length: 4000 }, (_, i) => ({ i, text: 'row' })) };
    const big = JSON.stringify(bigObject, null, 2);
    const content = big + '\n<<untrusted source="mcp:Other/read" id="ABC">>\nElena arrived\n<</untrusted id="ABC">>';
    const out = pseudonymiseRequest({ messages: [{ role: 'tool' as const, toolCallId: 'c1', content }] }, pairs).messages[0]?.content as string;
    expect(out).not.toContain('Elena');
    expect(out).toContain('Party A arrived');
    const splitAt = out.indexOf('\n<<untrusted ');
    expect(splitAt).toBeGreaterThan(0);
    expect(JSON.parse(out.slice(0, splitAt))).toEqual(bigObject);
  });

  it('refuses a substitution that forms another protected name with adjacent text', () => {
    const pairs = [{ from: 'Jane', to: 'Alice' }, { from: 'Alice Smith', to: 'Party B' }];
    let error: unknown;
    try {
      pseudonymiseRequest({ messages: [{ role: 'user' as const, content: 'Jane Smith arrived' }] }, pairs);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(EgressDeniedError);
    const message = String((error as Error).message);
    expect(message).not.toContain('Jane');
    expect(message).not.toContain('Alice');
    expect(message).not.toContain('Smith');
    expect(pseudonymiseRequest({ messages: [{ role: 'user' as const, content: 'Alice Smith arrived' }] }, pairs).messages[0]?.content).toBe('Party B arrived');
    expect(pseudonymiseRequest({ messages: [{ role: 'user' as const, content: 'Jane Brown arrived' }] }, pairs).messages[0]?.content).toBe('Alice Brown arrived');
  });

  it('refuses joined reasoning blocks that would reassemble a protected name, and redacts a single block on the wire', () => {
    expect(() => pseudonymiseRequest({ messages: [{ role: 'assistant' as const, content: '', reasoning: [{ text: 'Ac' }, { text: 'me GmbH' }] }] }, PAIRS)).toThrow(EgressDeniedError);
    const safe = pseudonymiseRequest({ messages: [{ role: 'assistant' as const, content: '', reasoning: [{ text: 'Acme GmbH thinks' }] }] }, PAIRS);
    const contentField = wireMessages(safe, { replayStyle: 'content-field' });
    expect(contentField[0]?.reasoning_content).toBe('Party A thinks');
    expect(JSON.stringify(contentField)).not.toContain('Acme');
    const thinkTags = wireMessages(safe, { replayStyle: 'think-tags' });
    expect(thinkTags[0]?.content).toBe('<think>Party A thinks</think>');
    expect(JSON.stringify(thinkTags)).not.toContain('Acme');
  });

  it('preserves JSON and schema members literally named __proto__ during rewriting and restoring', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    const args = '{"__proto__":{"name":"Elena"},"list":["Elena"]}';
    const out = pseudonymiseRequest({ messages: [{ role: 'assistant' as const, content: '', toolCalls: [{ id: 'c1', name: 'note', argumentsJson: args }] }] }, pairs);
    const parsed = JSON.parse(out.messages[0]?.toolCalls?.[0]?.argumentsJson ?? '') as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(parsed, '__proto__')).toBe(true);
    expect(parsed['__proto__']).toEqual({ name: 'Party A' });
    expect(parsed['list']).toEqual(['Party A']);
    const schema = JSON.parse('{"properties":{"__proto__":{"description":"Elena"}},"required":["__proto__"]}') as object;
    const mapped = pseudonymiseRequest({ ...userMessage('x'), tools: [{ name: 'notes.append', description: 'd', parameters: schema }] }, pairs);
    const schemaText = JSON.stringify(mapped.tools?.[0]?.parameters);
    expect(schemaText).toContain('__proto__');
    expect(schemaText).toContain('Party A');
    const restored = createRestoreStream(pairs).step({ finishReason: 'tool_calls', toolCalls: [{ id: 'c1', name: 'note', argumentsJson: '{"__proto__":"Party A"}' }] });
    const back = JSON.parse(restored.toolCalls?.[0]?.argumentsJson ?? '') as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(back, '__proto__')).toBe(true);
    expect(back['__proto__']).toBe('Elena');
  });

  it('refuses recorded tool-call arguments that repeat a JSON member instead of forwarding them unchecked', () => {
    const pairs = [{ from: 'Elena', to: 'Party A' }];
    for (const argumentsJson of ['{"name":"Elena","name":"other"}', '{"outer":{"name":"Elena","name":"other"},"list":[{"x":"Elena","x":"other"}]}']) {
      let error: unknown;
      try {
        pseudonymiseRequest({ messages: [{ role: 'assistant' as const, content: '', toolCalls: [{ id: 'c1', name: 'note', argumentsJson }] }] }, pairs);
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(EgressDeniedError);
      expect(String((error as Error).message)).not.toContain('Elena');
      expect(String((error as Error).message)).not.toContain('other');
    }
  });

  it('refuses a history tool call whose name carries a party name, even when that tool is not in this request', () => {
    const req = { messages: [{ role: 'assistant' as const, content: '', toolCalls: [{ id: 'c1', name: 'mcp__Acme__read', argumentsJson: '{}' }] }] };
    expect(() => pseudonymiseRequest(req, PAIRS)).toThrow(EgressDeniedError);
  });

  it('names no party in a refusal, so the stored refusal cannot carry a real name into a later request', () => {
    const pairs = [{ from: 'Elena', to: 'Party' }];
    const schemaError = (() => {
      try {
        pseudonymiseRequest({ ...userMessage('x'), tools: [{ name: 'notes.append', description: 'd', parameters: { properties: { Elena: { type: 'string' } } } }] }, pairs);
        return undefined;
      } catch (error) {
        return error;
      }
    })();
    expect(schemaError).toBeInstanceOf(EgressDeniedError);
    expect(String((schemaError as Error).message)).not.toContain('Elena');
    expect(String((schemaError as Error).message)).not.toContain('notes.append');

    const historyError = (() => {
      try {
        pseudonymiseRequest({ messages: [{ role: 'assistant' as const, content: '', toolCalls: [{ id: 'c1', name: 'mcp__Acme__read', argumentsJson: '{}' }] }] }, PAIRS);
        return undefined;
      } catch (error) {
        return error;
      }
    })();
    expect(historyError).toBeInstanceOf(EgressDeniedError);
    expect(String((historyError as Error).message)).not.toContain('Acme');
    expect(String((historyError as Error).message)).not.toContain('mcp__');
  });

  it('restores a pseudonym split across streaming chunks, and flushes a held tail at the terminal chunk', () => {
    const stream = createRestoreStream(PAIRS);
    const chunks: ChatChunk[] = [
      { delta: 'Counsel for Party ' },
      { delta: 'A writes. Party' },
      { delta: ' B replies.' },
      { finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1 } },
    ];
    const out = chunks.flatMap((chunk) => [stream.step(chunk)]);
    expect(out.map((chunk) => chunk.delta ?? '').join('')).toBe('Counsel for Acme GmbH writes. Acme replies.');
    expect(out.at(-1)?.finishReason).toBe('stop');
    expect(stream.end()).toBeUndefined();
  });

  it('restores tool-call arguments and reasoning text on the terminal chunk', () => {
    const stream = createRestoreStream(PAIRS);
    const out = stream.step({
      finishReason: 'tool_calls',
      toolCalls: [{ id: 'c1', name: 'note', argumentsJson: '{"party":"Party A"}' }],
      reasoning: [{ text: 'Party B objects' }],
    });
    expect(out.toolCalls?.[0]?.argumentsJson).toBe('{"party":"Acme GmbH"}');
    expect(out.reasoning?.[0]?.text).toBe('Acme objects');
  });

  it('keeps the left word boundary of a carried tail so a streamed reply agrees with whole-text restoration', () => {
    const pairs = [{ from: 'Elena', to: 'X' }];
    const text = 'AX' + ' '.repeat(19);
    const stream = createRestoreStream(pairs);
    const parts: string[] = [];
    for (const chunk of [{ delta: 'AX' }, { delta: ' '.repeat(19) }, { finishReason: 'stop' as const }]) {
      const out = stream.step(chunk);
      if (out.delta !== undefined) parts.push(out.delta);
    }
    const tail = stream.end();
    if (tail?.delta !== undefined) parts.push(tail.delta);
    expect(parts.join('')).toBe(text);
    expect(parts.join('')).toBe(restoreText(text, pairs));
  });

  it('takes the left word context from the provider’s source text, not from the restored text', () => {
    const pairs = [{ from: 'Elena', to: 'X.' }];
    const text = 'X.X.' + ' '.repeat(22);
    const stream = createRestoreStream(pairs);
    let out = '';
    for (const chunk of [{ delta: text }, { finishReason: 'stop' as const }]) {
      const step = stream.step(chunk);
      if (step.delta !== undefined) out += step.delta;
    }
    const tail = stream.end();
    if (tail?.delta !== undefined) out += tail.delta;
    expect(out).toBe('ElenaElena' + ' '.repeat(22));
    expect(out).toBe(restoreText(text, pairs));
  });

  it('agrees with whole-text restoration at every split of a reply', () => {
    const pairs = [{ from: 'Elena', to: 'X' }, { from: 'Acme GmbH', to: 'Party A' }, { from: 'Acme.', to: 'X.' }];
    const samples = ['AX' + ' '.repeat(25), 'X Party A X', 'AXParty AY Party A.', 'Party A meets Party AX', 'X.X.' + ' '.repeat(22), 'X. Party A X. X.']; 
    for (const sample of samples) {
      const expected = restoreText(sample, pairs);
      for (let cut = 0; cut <= sample.length; cut += 1) {
        const stream = createRestoreStream(pairs);
        let out = '';
        const firstOut = stream.step({ delta: sample.slice(0, cut) });
        if (firstOut.delta !== undefined) out += firstOut.delta;
        const secondOut = stream.step({ delta: sample.slice(cut), finishReason: 'stop' });
        if (secondOut.delta !== undefined) out += secondOut.delta;
        const tail = stream.end();
        if (tail?.delta !== undefined) out += tail.delta;
        expect(out, `cut ${cut} of ${JSON.stringify(sample)}`).toBe(expected);
      }
    }
  });

  it('passes unmatched streaming text through byte-for-byte, including decomposed characters', () => {
    const stream = createRestoreStream([{ from: 'Acme', to: 'Party A' }]);
    const decomposed = 'Cafe\u0301 au lait';
    const parts: string[] = [];
    for (const chunk of [{ delta: 'Cafe\u0301 ' }, { delta: 'au lait' }, { finishReason: 'stop' as const }]) {
      const out = stream.step(chunk);
      if (out.delta !== undefined) parts.push(out.delta);
    }
    const tail = stream.end();
    if (tail?.delta !== undefined) parts.push(tail.delta);
    expect(parts.join('')).toBe(decomposed);
    expect(parts.join('')).not.toBe(decomposed.normalize('NFC'));
  });

  it('restores a structured reply inside its JSON string values, so escaping stays valid (F23)', () => {
    const quoted = [{ from: 'Acme "West"', to: 'Party A' }];
    const raw = JSON.stringify({ reply: 'Party A said' });
    const stream = createRestoreStream(quoted, { structured: true });
    const out: string[] = [];
    for (const chunk of [{ delta: raw.slice(0, 12) }, { delta: raw.slice(12), finishReason: 'stop' as const }]) {
      const step = stream.step(chunk);
      if (step.delta !== undefined) out.push(step.delta);
    }
    const tail = stream.end();
    if (tail?.delta !== undefined) out.push(tail.delta);
    const text = out.join('');
    expect(() => JSON.parse(text)).not.toThrow();
    expect(JSON.parse(text)).toEqual({ reply: 'Acme "West" said' });
    // A pseudonym holding a quote reaches the wire escaped; it is matched from the decoded JSON string.
    const escaped = [{ from: 'Elena', to: 'Party "B"' }];
    const wire = JSON.stringify({ reply: 'Party "B" said' });
    const second = createRestoreStream(escaped, { structured: true });
    let restored = '';
    for (const chunk of [{ delta: wire.slice(0, 14) }, { delta: wire.slice(14), finishReason: 'stop' as const }]) {
      restored += second.step(chunk).delta ?? '';
    }
    restored += second.end()?.delta ?? '';
    expect(JSON.parse(restored)).toEqual({ reply: 'Elena said' });
  });

  it('restores a fenced structured reply inside its fence, keeping the JSON valid (F28)', () => {
    const pairs = [{ from: 'Acme "West"', to: 'Party A' }];
    const body = JSON.stringify({ reply: 'Party A said' });
    const ticks = String.fromCharCode(96, 96, 96);
    const fenced = ticks + 'json\n' + body + '\n' + ticks;
    const stream = createRestoreStream(pairs, { structured: true });
    const out: string[] = [];
    for (const chunk of [{ delta: fenced.slice(0, 15) }, { delta: fenced.slice(15), finishReason: 'stop' as const }]) {
      const step = stream.step(chunk);
      if (step.delta !== undefined) out.push(step.delta);
    }
    const tail = stream.end();
    if (tail?.delta !== undefined) out.push(tail.delta);
    const text = out.join('');
    expect(text.startsWith(ticks + 'json\n')).toBe(true);
    expect(text.endsWith('\n' + ticks)).toBe(true);
    const inner = text.slice((ticks + 'json\n').length, -(('\n' + ticks).length));
    expect(JSON.parse(inner)).toEqual({ reply: 'Acme "West" said' });
    // A bare fence without a language tag works the same way.
    const bare = ticks + '\n' + body + '\n' + ticks;
    const second = createRestoreStream(pairs, { structured: true });
    const bareOut = second.step({ delta: bare, finishReason: 'stop' });
    const bareText = (bareOut.delta ?? '') + (second.end()?.delta ?? '');
    expect(JSON.parse(bareText.slice((ticks + '\n').length, -(('\n' + ticks).length)))).toEqual({ reply: 'Acme "West" said' });
  });
});

describe('the gateway under confidentiality mode', () => {
  const addLocal = (h: ReturnType<typeof harness>, preset: string) =>
    h.profiles.create({ name: 'Local ' + preset, kind: 'endpoint', preset, defaultModel: 'llama3.2' });

  it('refuses a cloud call under localOnly before the key is revealed or any request is sent', async () => {
    const h = harness({ net: new ScriptedFetch().push(() => sseResponse([finish('stop'), '[DONE]'])) });
    const cloud = await addEndpoint(h, { name: 'Cloud' });
    const policy: ConfidentialityPolicy = { localOnly: true, pseudonyms: [] };
    h.gateway.setConfidentiality(() => policy);

    const { error } = await collect(h.gateway.complete({ ...userMessage('secret'), profileId: cloud.id }));
    expect(error).toBeInstanceOf(EgressDeniedError);
    expect((error as Error).message).toContain('Confidentiality mode is on');
    expect(h.net.calls).toHaveLength(0);
    await expect(h.gateway.listModels(cloud.id)).rejects.toBeInstanceOf(EgressDeniedError);
    expect(h.net.calls).toHaveLength(0);
  });

  it('lets a local server call go through under localOnly', async () => {
    const h = harness({ net: new ScriptedFetch().push(() => sseResponse([delta('hi'), finish('stop'), '[DONE]'])) });
    await addEndpoint(h, { name: 'Cloud' });
    const local = await addLocal(h, 'ollama');
    h.gateway.setConfidentiality(() => ({ localOnly: true, pseudonyms: [] }));

    const { chunks, error } = await collect(h.gateway.complete({ ...userMessage('x'), profileId: local.id }));
    expect(error).toBeUndefined();
    expect(chunks.map((c) => c.delta ?? '').join('')).toBe('hi');
    expect(h.net.calls[0]?.url).toBe('http://127.0.0.1:11434/v1/chat/completions');
  });

  it('pseudonymises a cloud request and restores the reply, while the trace and request log see pseudonyms only', async () => {
    const events: unknown[] = [];
    const h = harness({
      net: new ScriptedFetch().push(() => sseResponse([delta('Counsel for Party '), delta('A writes.'), finish('stop'), '[DONE]'])),
      observe: (event) => events.push(event),
    });
    const cloud = await addEndpoint(h, { name: 'Cloud' });
    h.gateway.setConfidentiality(() => ({ localOnly: false, pseudonyms: PAIRS }));

    const { chunks, error } = await collect(h.gateway.complete({ ...userMessage('Acme GmbH signed. Acme pays.'), profileId: cloud.id }));
    expect(error).toBeUndefined();
    expect(chunks.map((c) => c.delta ?? '').join('')).toBe('Counsel for Acme GmbH writes.');
    const body = JSON.stringify(h.net.bodyOf(0));
    expect(body).toContain('Party A signed. Party B pays.');
    expect(body).not.toContain('Acme');
    // The provider never receives the real names, and the log holds neither the names nor the map.
    expect(JSON.stringify(h.gateway.requestLog.entries())).not.toContain('Acme');
    expect(JSON.stringify(h.gateway.requestLog.entries())).not.toContain('Party A');
    // The trace sits inside the boundary: pseudonymised request and the provider's own reply.
    const trace = JSON.stringify(events);
    expect(trace).toContain('Party A');
    expect(trace).not.toContain('Acme');
  });

  it('restores a structured reply inside its JSON strings through the gateway (F23)', async () => {
    const reply = JSON.stringify({ reply: 'Party A said' });
    const h = harness({ net: new ScriptedFetch().push(() => sseResponse([delta(reply.slice(0, 12)), delta(reply.slice(12)), finish('stop'), '[DONE]'])) });
    const cloud = await addEndpoint(h, { name: 'Cloud' });
    h.gateway.setConfidentiality(() => ({ localOnly: false, pseudonyms: [{ from: 'Acme "West"', to: 'Party A' }] }));
    const { chunks, error } = await collect(h.gateway.complete({ ...userMessage('write'), responseFormat: { jsonSchemaHint: { type: 'object' } }, profileId: cloud.id }));
    expect(error).toBeUndefined();
    const text = chunks.map((c) => c.delta ?? '').join('');
    expect(() => JSON.parse(text)).not.toThrow();
    expect(JSON.parse(text)).toEqual({ reply: 'Acme "West" said' });
  });

  it('refuses a cloud call whose request carries a name in a tool name or opaque reasoning, with no request sent', async () => {
    const h = harness({ net: new ScriptedFetch().push(() => sseResponse([finish('stop'), '[DONE]'])) });
    const cloud = await addEndpoint(h, { name: 'Cloud' });
    h.gateway.setConfidentiality(() => ({ localOnly: false, pseudonyms: PAIRS }));
    const tool = { name: 'mcp__Acme__read', description: 'read', parameters: {} };
    const { error } = await collect(h.gateway.complete({ ...userMessage('x'), tools: [tool], profileId: cloud.id }));
    expect(error).toBeInstanceOf(EgressDeniedError);
    expect(String((error as Error).message)).toContain('Confidentiality mode');
    expect(h.net.calls).toHaveLength(0);
  });

  it('refuses a cloud call when the merged party map conflicts under the matching fold, without naming a party', async () => {
    const h = harness({ net: new ScriptedFetch().push(() => sseResponse([finish('stop'), '[DONE]'])) });
    const cloud = await addEndpoint(h, { name: 'Cloud' });
    const refusal = 'Confidentiality mode cannot send to a cloud provider: the project’s party map has two entries that become the same name or pseudonym after case folding, so a reply could be restored to the wrong party. Make each name and each pseudonym distinct in Settings › Hooks.';
    h.gateway.setConfidentiality(() => ({ localOnly: false, pseudonyms: [{ from: 'Elena', to: 'Party A' }], refusal }));
    const { error } = await collect(h.gateway.complete({ ...userMessage('x'), profileId: cloud.id }));
    expect(error).toBeInstanceOf(EgressDeniedError);
    expect(String((error as Error).message)).toBe(refusal);
    expect(String((error as Error).message)).not.toContain('Elena');
    expect(h.net.calls).toHaveLength(0);
    await expect(h.gateway.listModels(cloud.id)).rejects.toBeInstanceOf(EgressDeniedError);
    expect(h.net.calls).toHaveLength(0);
  });

  it('leaves a local call untouched under a pseudonym map, since no cloud sees it', async () => {
    const h = harness({ net: new ScriptedFetch().push(() => sseResponse([delta('Party A'), finish('stop'), '[DONE]'])) });
    await addEndpoint(h, { name: 'Cloud' });
    const local = await addLocal(h, 'lmstudio');
    h.gateway.setConfidentiality(() => ({ localOnly: false, pseudonyms: PAIRS }));

    const { chunks } = await collect(h.gateway.complete({ ...userMessage('Acme GmbH signs'), profileId: local.id }));
    expect(JSON.stringify(h.net.bodyOf(0))).toContain('Acme GmbH signs');
    expect(chunks.map((c) => c.delta ?? '').join('')).toBe('Party A');
  });
});
