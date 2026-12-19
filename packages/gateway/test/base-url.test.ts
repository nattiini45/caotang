/**
 * Base URL validation and normalisation — provider-gateway.md §2. Every case here is a
 * shape a person can type into the settings form, so each one is a decision the form
 * relies on.
 */

import { describe, expect, it } from 'vitest';
import { isLocalBase } from '../src/base-url.js';
import { isLoopbackHost, isLoopbackLiteral } from '../src/loopback.js';
import { isLoopbackBase, normalizeBaseUrl, normalizeLocalBaseUrl, ProfileError } from '../src/index.js';

/** The `ProfileError` a normaliser refuses `input` with. */
function refusal(normalize: (input: string) => string, input: string): ProfileError {
  try {
    normalize(input);
  } catch (error) {
    if (error instanceof ProfileError) return error;
    throw error;
  }
  throw new Error(`expected ${JSON.stringify(input)} to be rejected`);
}

const rejects = (input: string): ProfileError => refusal(normalizeBaseUrl, input);
const localRejects = (input: string): ProfileError => refusal(normalizeLocalBaseUrl, input);

describe('normalizeBaseUrl — accepted shapes', () => {
  it.each([
    ['https://openrouter.ai/api/v1/', 'https://openrouter.ai/api/v1'],
    ['https://api.openai.com/v1', 'https://api.openai.com/v1'],
    ['  https://api.openai.com/v1//  ', 'https://api.openai.com/v1'],
    ['https://api.openai.com/', 'https://api.openai.com'],
    ['https://api.openai.com', 'https://api.openai.com'],
    ['https://API.OpenAI.com:443/v1', 'https://api.openai.com/v1'],
    // Google's documented OpenAI-compatible base carries a version but does not end in one.
    ['https://generativelanguage.googleapis.com/v1beta/openai/', 'https://generativelanguage.googleapis.com/v1beta/openai'],
  ])('normalises %s to %s', (input, expected) => {
    expect(normalizeBaseUrl(input)).toBe(expected);
  });
});

describe('normalizeBaseUrl — refused shapes', () => {
  it('refuses a full endpoint path, since the gateway appends the endpoint itself', () => {
    const error = rejects('https://api.openai.com/v1/chat/completions');
    expect(error.field).toBe('baseUrl');
    expect(error.message).toMatch(/full endpoint path/);
  });

  it.each([
    // the endpoint path the gateway appends itself
    'https://x.io/v1/models', 'https://x.io/v1/completions', 'https://x.io/v1/responses', 'https://x.io/v1/embeddings',
    // a public host whose name merely starts with 127., since only a 127.x.x.x address is loopback
    'http://127.evil.example/v1', 'http://127.0.0.1.evil.example/v1',
    // a query string or fragment, which would break the appended path
    'https://x.io/v1?api-version=2', 'https://x.io/v1#frag',
    // credentials embedded in the URL
    'https://user:pass@x.io/v1',
    // a scheme that is not https
    'ftp://x.io/v1', 'mock://caotang', 'file:///etc/passwd',
  ])('refuses %s', (input) => {
    expect(() => normalizeBaseUrl(input)).toThrow(ProfileError);
  });

  it('refuses a path that carries no version', () => {
    expect(rejects('https://api.example.com/api').message).toMatch(/pathless or carry a version/);
  });

  it.each(['http://example.com/v1', 'http://localhost:1234/v1', 'http://127.0.0.1:11434/v1/', 'http://[::1]:1234/v1', 'http://127.evil.example/v1'])(
    'refuses plain http in %s, loopback included: the generic kind stays HTTPS-only, and a local server goes through a local preset',
    (input) => {
      expect(rejects(input).message).toMatch(/https/);
    },
  );

  it('refuses an empty value and a value that is not a URL', () => {
    expect(() => normalizeBaseUrl('   ')).toThrow(/is empty/);
    expect(() => normalizeBaseUrl('not a url')).toThrow(/not a URL/);
  });
});

describe('isLoopbackBase', () => {
  it.each([
    // the user's own machine
    ['http://localhost:1234/v1', true],
    ['http://app.localhost:3000', true],
    ['http://127.0.0.1:11434/v1', true],
    ['https://api.openai.com/v1', false],
    ['not a url', false],
    // a public host whose name starts with 127., so a key saved there must be entered
    ['http://127.attacker.test', false],
    ['https://127.attacker.test/v1', false],
    ['http://127.0.0.1.attacker.test:11434/v1', false],
    // every address in 127.0.0.0/8, and the URL parser writes short forms out in full
    ['http://127.0.0.2:1234/v1', true],
    ['http://127.255.255.254:1234/v1', true],
    ['http://127.1:1234/v1', true],
  ])('reads %s as %s', (input, expected) => {
    expect(isLoopbackBase(input)).toBe(expected);
  });
});

describe('isLoopbackHost', () => {
  it.each([
    // four octets, each at most 255, after 127
    ['127.300.0.1', false],
    ['127.0.0', false],
    ['127.0.0.1', true],
    ['128.0.0.1', false],
    // the shared predicate the MCP client uses still takes the names
    ['app.localhost', true],
  ])('reads %s as %s', (host, expected) => {
    expect(isLoopbackHost(host)).toBe(expected);
  });
});

describe('normalizeLocalBaseUrl — a local model server, on this computer only', () => {
  it.each([
    ['http://127.0.0.1:11434/v1', 'http://127.0.0.1:11434/v1'],
    ['http://localhost:1234/v1/', 'http://localhost:1234/v1'],
    ['http://[::1]:8080/v1', 'http://[::1]:8080/v1'],
    ['  HTTP://LocalHost:8080/v1  ', 'http://localhost:8080/v1'],
    ['http://127.0.0.2:8080', 'http://127.0.0.2:8080'],
    ['http://127.255.255.254:1234/v1', 'http://127.255.255.254:1234/v1'],
    // The URL parser writes a short form out in full, so what is stored is the literal address.
    ['http://127.1:1234/v1', 'http://127.0.0.1:1234/v1'],
    // The same address in its IPv4-mapped IPv6 spelling: this computer, so a local model server here is a local base.
    ['http://[::ffff:127.0.0.1]:11434/v1', 'http://[::ffff:7f00:1]:11434/v1'],
    ['https://127.0.0.1:8443/v1', 'https://127.0.0.1:8443/v1'],
  ])('accepts %s as %s', (input, expected) => {
    expect(normalizeLocalBaseUrl(input)).toBe(expected);
  });

  it.each([
    ['a LAN address', 'http://192.168.1.20:11434/v1'],
    ['a 10.x address', 'http://10.0.0.5:1234/v1'],
    ['a .local name', 'http://box.local:11434/v1'],
    ['a .localhost name, which is a name and not a literal', 'http://app.localhost:11434/v1'],
    ['a look-alike with a 127. prefix', 'http://127.evil.example/v1'],
    ['a look-alike with a full dotted quad prefix', 'http://127.0.0.1.evil.example:11434/v1'],
    ['a public host over https', 'https://api.openai.com/v1'],
    ['an unspecified address', 'http://0.0.0.0:11434/v1'],
    ['a trailing-dot name', 'http://localhost.:11434/v1'],
  ])('refuses %s and says why', (_name, input) => {
    const error = localRejects(input);
    expect(error.field).toBe('baseUrl');
    expect(error.message).toMatch(/this computer/);
    expect(error.message).toMatch(/never sent unencrypted over a network/);
  });

  it('refuses an octet out of range, which the URL parser itself rejects', () => {
    expect(() => normalizeLocalBaseUrl('http://127.0.0.256:11434/v1')).toThrow(ProfileError);
  });

  it.each([
    // credentials in the URL, including a loopback-looking userinfo in front of another host
    ['http://127.0.0.1@evil.example/v1', /username or password/],
    ['http://user:pass@127.0.0.1:11434/v1', /username or password/],
    // a scheme that is neither http nor https
    ['ftp://127.0.0.1/v1', /http:[/][/] or https:[/][/]/],
    ['mock://caotang', /http:[/][/] or https:[/][/]/],
    ['file:///etc/passwd', /http:[/][/] or https:[/][/]/],
    ['ws://127.0.0.1:1234/v1', /http:[/][/] or https:[/][/]/],
    // the shape rules of the https normaliser: no query, no endpoint path, a version or nothing
    ['http://127.0.0.1:11434/v1?x=1', /query string/],
    ['http://127.0.0.1:11434/v1/chat/completions', /full endpoint path/],
    ['http://127.0.0.1:11434/api', /pathless or carry a version/],
  ])('refuses %s, saying %s', (input, message) => {
    expect(localRejects(input).message).toMatch(message);
  });

  it('keeps the empty and not-a-URL rules of the https normaliser', () => {
    expect(() => normalizeLocalBaseUrl('   ')).toThrow(/is empty/);
    expect(() => normalizeLocalBaseUrl('not a url')).toThrow(/not a URL/);
  });

  it('names a local example, not the hosted one', () => {
    expect(localRejects('not a url').message).toContain('http://127.0.0.1:11434/v1');
    expect(rejects('not a url').message).toContain('https://api.openai.com/v1');
  });

  it('leaves the https normaliser as it was: loopback http still fails there', () => {
    expect(() => normalizeBaseUrl('http://127.0.0.1:11434/v1')).toThrow(/https/);
  });
});

describe('isLoopbackLiteral and isLocalBase — literals only', () => {
  it.each([
    ...['localhost', 'LOCALHOST', '127.0.0.1', '127.10.20.30', '[::1]'].map((host) => [host, true] as const),
    ...['app.localhost', '127.evil.example', '127.0.0.256', '::1', '0.0.0.0', 'localhost.'].map((host) => [host, false] as const),
  ])('reads the literal %s as %s', (host, expected) => {
    expect(isLoopbackLiteral(host)).toBe(expected);
  });

  it.each([
    ['http://127.0.0.1:11434/v1', true],
    ['http://app.localhost:11434/v1', false],
    ['https://api.openai.com/v1', false],
    ['not a url', false],
  ])('reads the base %s by its parsed host as %s', (input, expected) => {
    expect(isLocalBase(input)).toBe(expected);
  });
});
