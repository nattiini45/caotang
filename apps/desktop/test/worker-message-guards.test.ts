import { describe, expect, it } from 'vitest';
import { isDeriveRequest, requestId } from '../src/desktop-account/kdf-request.js';
import { isTextSearchRequest } from '../src/app/text-search-protocol.js';

describe('the unlock worker accepts only a derive request', () => {
  const request = { id: 1, descriptor: { id: 'argon2id' }, passphrase: new Uint8Array([1]), salt: new Uint8Array(16) };

  it('accepts the request the unlock sends, after a structured clone', () => {
    expect(isDeriveRequest(structuredClone(request))).toBe(true);
  });

  it.each([
    ['null', null],
    ['a string', 'derive'],
    ['no id', { ...request, id: undefined }],
    ['a fractional id', { ...request, id: 1.5 }],
    ['a text passphrase', { ...request, passphrase: 'secret' }],
    ['a plain-array salt', { ...request, salt: [0, 1] }],
    ['no descriptor', { ...request, descriptor: null }],
  ])('refuses %s', (_, data) => {
    expect(isDeriveRequest(data)).toBe(false);
  });

  it('names the id of a malformed request so the worker can answer it with a failure', () => {
    expect(requestId({ id: 7, salt: 'x' })).toBe(7);
    expect(requestId({ id: '7' })).toBeUndefined();
    expect(requestId(undefined)).toBeUndefined();
  });
});

describe('the passage search worker accepts only a search request', () => {
  const request = { id: 3, state: { manifest: { project: { language: 'en' }, tree: [] }, documents: new Map() }, params: { query: 'storm' }, withheld: new Set<string>() };

  it('accepts the request the search port sends, after a structured clone', () => {
    expect(isTextSearchRequest(structuredClone(request))).toBe(true);
    expect(isTextSearchRequest({ ...request, withheld: undefined })).toBe(true);
  });

  it.each([
    ['null', null],
    ['no id', { ...request, id: undefined }],
    ['no params', { ...request, params: null }],
    ['no state', { ...request, state: undefined }],
    ['documents as a plain object', { ...request, state: { ...request.state, documents: {} } }],
    ['withheld as an array', { ...request, withheld: ['a'] }],
  ])('refuses %s', (_, data) => {
    expect(isTextSearchRequest(data)).toBe(false);
  });
});
