/**
 * The page's side of the host's wire rules, the native twins and the Android plugins must agree (docs/architecture/mobile.md
 * §4). The web app cannot import `mobile/src` — it would make the browser build depend on the Android package — so the two
 * sides hold the same numbers apart, and this is the guard that fails when one of them moves. The Android plugins are read
 * as text — Vitest never runs Java — so their declared limits, the words of their guards and the order of those guards are
 * pinned too; what the plugins do at run time is proved on an emulator (§9).
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  INLINE_BODY_LIMIT,
  INLINE_FILE_LIMIT,
  STAGE_CHUNK_BYTES,
  STAGE_CHUNK_ENCODED_LIMIT,
  chunksOf,
  fromBase64,
  toBase64,
} from '../../apps/desktop/src/mobile/rules.js';
import {
  ACCOUNT_ORIGIN_LIMIT,
  INLINE_BODY_LIMIT as TWIN_BODY_LIMIT,
  SESSION_TOKEN_LIMIT,
  STAGE_CHUNK_BYTES as TWIN_CHUNK,
} from '../src/account-http.js';
import { EXTERNAL_LINK_LIMIT } from '../src/external-link.js';
import { FILE_OUT_NAME_LIMIT, INLINE_FILE_ENCODED_LIMIT, INLINE_FILE_LIMIT as TWIN_FILE_LIMIT } from '../src/file-out.js';

const JAVA_DIR = new URL('../android/app/src/main/java/app/caotang/mobile/', import.meta.url);

function javaSource(name: string): string {
  return readFileSync(new URL(name, JAVA_DIR), 'utf8');
}

/**
 * The same source with every comment and every string or character literal blanked, so a scan cannot read a constant out of
 * a comment or count a brace inside a sentence. The length and every index are the original's.
 */
function javaCode(source: string): string {
  const out = source.split('');
  const blank = (from: number, to: number): void => {
    for (let at = from; at < to && at < out.length; at += 1) if (out[at] !== '\n') out[at] = ' ';
  };
  for (let at = 0; at < source.length; at += 1) {
    const two = source.slice(at, at + 2);
    if (two === '//') {
      const end = source.indexOf('\n', at);
      const stop = end === -1 ? source.length : end;
      blank(at, stop);
      at = stop - 1;
    } else if (two === '/*') {
      const end = source.indexOf('*/', at + 2);
      const stop = end === -1 ? source.length : end + 2;
      blank(at, stop);
      at = stop - 1;
    } else if (source[at] === '"' || source[at] === "'") {
      const quote = source[at];
      let end = at + 1;
      while (end < source.length) {
        if (source[end] === '\\') {
          end += 2;
          continue;
        }
        if (source[end] === quote || source[end] === '\n') break;
        end += 1;
      }
      blank(at + 1, end);
      at = end;
    }
  }
  return out.join('');
}

/**
 * The `static final int` / `long` declarations of a Java source, constant name to expression text. The first declaration
 * wins and a second one in the same source is an error, so a nested class cannot mask the constant this file reads.
 */
function javaIntDeclarations(source: string): Map<string, string> {
  const declarations = new Map<string, string>();
  for (const match of javaCode(source).matchAll(/static\s+final\s+(?:int|long)\s+([A-Z][A-Z0-9_]*)\s*=\s*([^;]+);/g)) {
    const name = match[1];
    const expression = match[2];
    if (name === undefined || expression === undefined) continue;
    if (declarations.has(name)) throw new Error(`two declarations of ${name} in one Java source`);
    declarations.set(name, expression.trim());
  }
  return declarations;
}

/** Evaluates the integer arithmetic of a Java constant declaration: literals, names, + - * / and parentheses. */
function evaluateJavaConstant(expression: string, known: ReadonlyMap<string, number>): number {
  const tokens = expression.match(/[A-Za-z][A-Za-z0-9_]*|\d[\d_]*[Ll]?|[+\-*/()]/g);
  if (tokens === null) throw new Error(`cannot read Java expression: ${expression}`);
  let at = 0;
  const factor = (): number => {
    const token = tokens[at++];
    if (token === undefined) throw new Error(`unexpected end of Java expression: ${expression}`);
    if (token === '(') {
      const value = sum();
      if (tokens[at++] !== ')') throw new Error(`unbalanced parentheses in Java expression: ${expression}`);
      return value;
    }
    if (token === '-') return -factor();
    if (/^\d/.test(token)) return Number(token.replace(/_/g, '').replace(/[Ll]$/, ''));
    const value = known.get(token);
    if (value === undefined) throw new Error(`unknown constant ${token} in Java expression: ${expression}`);
    return value;
  };
  const product = (): number => {
    let value = factor();
    while (tokens[at] === '*' || tokens[at] === '/') {
      const operator = tokens[at++];
      const right = factor();
      value = operator === '*' ? value * right : Math.trunc(value / right);
    }
    return value;
  };
  const sum = (): number => {
    let value = product();
    while (tokens[at] === '+' || tokens[at] === '-') {
      const operator = tokens[at++];
      const right = product();
      value = operator === '+' ? value + right : value - right;
    }
    return value;
  };
  const value = sum();
  if (at !== tokens.length) throw new Error(`trailing tokens in Java expression: ${expression}`);
  return value;
}

/** Every `static final int` / `long` constant of a Java source, evaluated in declaration order. */
function javaConstants(source: string): Map<string, number> {
  const values = new Map<string, number>();
  for (const [name, expression] of javaIntDeclarations(source)) values.set(name, evaluateJavaConstant(expression, values));
  return values;
}

/** How many braces are open at an index of a method body: 1 is a statement of the method itself. */
function javaDepthAt(body: string, index: number): number {
  const code = javaCode(body);
  let depth = 0;
  for (let at = 0; at < index && at < code.length; at += 1) {
    if (code[at] === '{') depth += 1;
    else if (code[at] === '}') depth -= 1;
  }
  return depth;
}

/** The body of a Java method, braces matched, so a guard can be checked inside the one method that holds it. */
function javaMethodBody(source: string, signature: string): string {
  const code = javaCode(source);
  const start = code.indexOf(signature);
  if (start === -1) throw new Error(`no Java method: ${signature}`);
  const open = code.indexOf('{', start);
  let depth = 0;
  for (let at = open; at < code.length; at += 1) {
    if (code[at] === '{') depth += 1;
    else if (code[at] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, at + 1);
    }
  }
  throw new Error(`unterminated Java method: ${signature}`);
}

/** The `{ … }` block that follows a statement's opening words, braces matched, so one branch can be read on its own. */
function javaBlockAfter(body: string, marker: string): string {
  const code = javaCode(body);
  const start = code.indexOf(marker);
  if (start === -1) throw new Error(`no Java statement: ${marker}`);
  const open = code.indexOf('{', start + marker.length);
  if (open === -1) throw new Error(`no block after: ${marker}`);
  let depth = 0;
  for (let at = open; at < code.length; at += 1) {
    if (code[at] === '{') depth += 1;
    else if (code[at] === '}') {
      depth -= 1;
      if (depth === 0) return body.slice(open, at + 1);
    }
  }
  throw new Error(`unterminated block after: ${marker}`);
}

/** Every `if (…)` of a method body: the condition's own words, where it starts, and how deep in braces it sits. */
function javaIfGuards(body: string): { readonly condition: string; readonly index: number; readonly depth: number }[] {
  const code = javaCode(body);
  const guards: { condition: string; index: number; depth: number }[] = [];
  for (let at = code.indexOf('if ('); at !== -1; at = code.indexOf('if (', at + 1)) {
    // A word character before `if` means it is the tail of a longer name, not a statement.
    const before = at === 0 ? ' ' : (code[at - 1] ?? ' ');
    if (/[A-Za-z0-9_$]/.test(before)) continue;
    let close = at + 4;
    let parens = 1;
    for (; close < code.length && parens > 0; close += 1) {
      if (code[close] === '(') parens += 1;
      else if (code[close] === ')') parens -= 1;
    }
    guards.push({ condition: body.slice(at + 4, close - 1).trim(), index: at, depth: javaDepthAt(body, at) });
  }
  return guards;
}

/** The guards of a body whose condition is a constant, which is how a rule is switched off while its text stays. */
function deadBranches(body: string): string[] {
  return javaIfGuards(body).filter((guard) => /^(?:!\s*)?(?:true|false)$/.test(guard.condition)).map((guard) => guard.condition);
}

function countOf(body: string, needle: string): number {
  return body.split(needle).length - 1;
}

const accountHttpJava = javaSource('AccountHttpPlugin.java');
const externalLinkJava = javaSource('ExternalLinkPlugin.java');
const fileOutJava = javaSource('FileOutPlugin.java');

describe('the page\'s wire rules and the native twins', () => {
  it('carry the same inline limits and the same chunk size', () => {
    expect(INLINE_BODY_LIMIT).toBe(TWIN_BODY_LIMIT);
    expect(STAGE_CHUNK_BYTES).toBe(TWIN_CHUNK);
    expect(INLINE_FILE_LIMIT).toBe(TWIN_FILE_LIMIT);
  });

  it('carry the same limits as the Android plugins', () => {
    const account = javaConstants(accountHttpJava);
    expect(account.get('INLINE_BODY_LIMIT')).toBe(TWIN_BODY_LIMIT);
    expect(account.get('INLINE_BODY_ENCODED_LIMIT')).toBe(Math.floor((TWIN_BODY_LIMIT * 4) / 3) + 8);
    expect(account.get('ACCOUNT_ORIGIN_LIMIT')).toBe(ACCOUNT_ORIGIN_LIMIT);
    expect(account.get('SESSION_TOKEN_LIMIT')).toBe(SESSION_TOKEN_LIMIT);
    expect(ACCOUNT_ORIGIN_LIMIT).toBe(2048);
    expect(SESSION_TOKEN_LIMIT).toBe(4096);

    const file = javaConstants(fileOutJava);
    expect(file.get('NAME_LIMIT')).toBe(FILE_OUT_NAME_LIMIT);
    expect(FILE_OUT_NAME_LIMIT).toBe(120);
    expect(file.get('INLINE_FILE_LIMIT')).toBe(TWIN_FILE_LIMIT);
    expect(file.get('INLINE_FILE_BASE64_LIMIT')).toBe(INLINE_FILE_ENCODED_LIMIT);
    expect(file.get('STAGE_CHUNK_BYTES')).toBe(STAGE_CHUNK_BYTES);
    expect(file.get('STAGE_CHUNK_BASE64_LIMIT')).toBe(STAGE_CHUNK_ENCODED_LIMIT);

    const link = javaConstants(externalLinkJava);
    expect(link.get('EXTERNAL_LINK_LIMIT')).toBe(EXTERNAL_LINK_LIMIT);
    expect(EXTERNAL_LINK_LIMIT).toBe(2048);
  });

  it('declare the Java inline-file encoded limit as the twin\'s formula, and guard on it before decoding in save and share', () => {
    expect(javaIntDeclarations(fileOutJava).get('INLINE_FILE_BASE64_LIMIT')).toBe('(INLINE_FILE_LIMIT * 4) / 3 + 8');
    expect(INLINE_FILE_ENCODED_LIMIT).toBe(Math.floor((TWIN_FILE_LIMIT * 4) / 3) + 8);
    expect(javaConstants(fileOutJava).get('INLINE_FILE_BASE64_LIMIT')).toBe(INLINE_FILE_ENCODED_LIMIT);
    for (const method of ['save', 'share']) {
      const body = javaMethodBody(fileOutJava, `public void ${method}(PluginCall call)`);
      const guards = javaIfGuards(body).filter((guard) => guard.condition.includes('INLINE_FILE_BASE64_LIMIT'));
      expect(guards, `${method}: one encoded-length guard`).toHaveLength(1);
      // The condition is the rule itself, so a negated guard, a different limit or a comparison that is not this one fails here.
      expect(guards[0]?.condition, `${method}: the guard's own condition`).toBe('(long) encoded.length() > INLINE_FILE_BASE64_LIMIT');
      const declared = body.indexOf('String encoded = call.getString("bytes")');
      const decode = body.indexOf('Base64.decode(encoded, Base64.DEFAULT)');
      expect(declared, `${method}: the bytes are read`).toBeGreaterThan(-1);
      expect(decode, `${method}: Base64.decode`).toBeGreaterThan(-1);
      expect(guards[0]?.index, `${method}: guard comes before decoding`).toBeLessThan(decode);
      // Beside the declaration it guards, not inside a branch of its own, and no branch of this method is switched off.
      expect(guards[0]?.depth, `${method}: the guard sits with the bytes it measures`).toBe(javaDepthAt(body, declared));
      expect(deadBranches(body), `${method}: no dead branch`).toEqual([]);
    }
  });

  it('declare the Java staged-chunk encoded limit as the twin\'s formula, and guard on it before decoding in stage', () => {
    expect(javaIntDeclarations(fileOutJava).get('STAGE_CHUNK_BASE64_LIMIT')).toBe('(STAGE_CHUNK_BYTES * 4) / 3 + 8');
    expect(STAGE_CHUNK_ENCODED_LIMIT).toBe(Math.floor((STAGE_CHUNK_BYTES * 4) / 3) + 8);
    expect(javaConstants(fileOutJava).get('STAGE_CHUNK_BYTES')).toBe(STAGE_CHUNK_BYTES);
    expect(STAGE_CHUNK_BYTES).toBe(1_048_576);
    expect(javaConstants(fileOutJava).get('STAGE_CHUNK_BASE64_LIMIT')).toBe(STAGE_CHUNK_ENCODED_LIMIT);
    const body = javaMethodBody(fileOutJava, 'public void stage(PluginCall call)');
    const guards = javaIfGuards(body).filter((guard) => guard.condition.includes('STAGE_CHUNK_BASE64_LIMIT'));
    expect(guards, 'one encoded-length guard').toHaveLength(1);
    // The condition is the rule itself, so a negated guard, a different limit or a comparison that is not this one fails here.
    expect(guards[0]?.condition, "the guard's own condition").toBe('(long) chunk.length() > STAGE_CHUNK_BASE64_LIMIT');
    const declared = body.indexOf('String chunk = call.getString("chunk")');
    const decode = body.indexOf('Base64.decode(chunk, Base64.DEFAULT)');
    expect(declared, 'the chunk is read').toBeGreaterThan(-1);
    expect(decode, 'Base64.decode').toBeGreaterThan(-1);
    expect(guards[0]?.index, 'guard comes before decoding').toBeLessThan(decode);
    expect(guards[0]?.depth, 'the guard sits with the chunk it measures').toBe(javaDepthAt(body, declared));
    expect(deadBranches(body), 'no dead branch').toEqual([]);
  });

  it('guard on the inline body length before decoding it, in the request that carries it', () => {
    expect(javaIntDeclarations(accountHttpJava).get('INLINE_BODY_ENCODED_LIMIT')).toBe('(INLINE_BODY_LIMIT * 4) / 3 + 8');
    const body = javaMethodBody(accountHttpJava, 'public void request(PluginCall call)');
    const guards = javaIfGuards(body).filter((guard) => guard.condition.includes('INLINE_BODY_ENCODED_LIMIT'));
    expect(guards, 'one encoded-length guard').toHaveLength(1);
    expect(guards[0]?.condition, "the guard's own condition").toBe('(long) text.length() > INLINE_BODY_ENCODED_LIMIT');
    const decode = body.indexOf('Base64.decode(text, Base64.DEFAULT)');
    expect(decode, 'Base64.decode').toBeGreaterThan(-1);
    expect(guards[0]?.index, 'guard comes before decoding').toBeLessThan(decode);
    expect(deadBranches(body), 'no dead branch').toEqual([]);
  });

  it('refuse an address by the rules the twin refuses it with, before a browser is handed the address', () => {
    const body = javaMethodBody(externalLinkJava, 'static String checkExternalUrl(String input)');
    const limit = javaIfGuards(body).filter((guard) => guard.condition.includes('EXTERNAL_LINK_LIMIT'));
    expect(limit, 'one length guard').toHaveLength(1);
    expect(limit[0]?.condition, "the length guard's own condition").toBe('input == null || input.length() > EXTERNAL_LINK_LIMIT');
    // The authority rules the twin applies before it parses, and the two the Java URL reader adds.
    expect(body).toContain("authority.indexOf('@') >= 0 || authority.indexOf('\\\\') >= 0");
    expect(body).toContain('if (url.getUserInfo() != null) return null;');
    expect(body).toContain('if (port < -1 || port > 65535) return null;');
    const answered = body.indexOf('return url.toExternalForm()');
    expect(answered, 'the address is answered').toBeGreaterThan(-1);
    for (const rule of ['url.getUserInfo() != null', 'port < -1 || port > 65535']) {
      expect(body.indexOf(rule), rule).toBeGreaterThan(-1);
      expect(body.indexOf(rule), `${rule} is applied before the address is answered`).toBeLessThan(answered);
    }
    expect(deadBranches(body), 'no dead branch').toEqual([]);
  });

  it('keep a staged body a live call owns, and remove what a refused stage leaves behind', () => {
    // FileOut: a stage id that is already claimed (a pending save, a share copy in flight or another call) is refused
    // without touching its bytes, the claim is taken before any refusal can delete them, and each refusal of a stage
    // this call owns removes what earlier chunks wrote. The count is pinned so a new refusal has to remove its bytes too.
    const fileOutStage = javaMethodBody(fileOutJava, 'public void stage(PluginCall call)');
    const fileOutClaimed = javaBlockAfter(fileOutStage, 'if (!claim(id, owner))');
    expect(fileOutClaimed).toContain('call.reject("unavailable")');
    expect(fileOutClaimed, 'the claimed-id refusal must not delete bytes the stage does not own').not.toContain('discard(');
    expect(fileOutStage.indexOf('claim(id, owner)'), 'the claim is taken before any refusal can delete').toBeLessThan(
      fileOutStage.indexOf('discard(file)'),
    );
    expect(countOf(fileOutStage, 'discard(file)'), 'FileOut stage refusals that remove their bytes').toBe(8);

    // A save of a staged id is refused when the id is claimed, without deleting the claim's bytes, and a pending save's
    // own stage is claimed against every other call.
    const fileOutSave = javaMethodBody(fileOutJava, 'public void save(PluginCall call)');
    const fileOutSaveClaimed = javaBlockAfter(fileOutSave, 'if (claimedIds.containsKey(id))');
    expect(fileOutSaveClaimed).toContain('call.reject("unavailable")');
    expect(fileOutSaveClaimed, 'the claimed-id refusal must not delete the open save\'s stage').not.toContain('discard(');

    // AccountHttp: a live request owns its stage, and the same four refusals remove what earlier chunks wrote.
    const accountStage = javaMethodBody(accountHttpJava, 'public void stage(PluginCall call)');
    expect(accountStage).toContain('calls.containsKey(id)');
    expect(countOf(accountStage, 'refuse(call, file,'), 'AccountHttp stage refusals that remove their bytes').toBe(4);

    // A second request with a live call's id is refused without touching the body that call is sending.
    const accountRequest = javaMethodBody(accountHttpJava, 'public void request(PluginCall call)');
    const duplicate = javaBlockAfter(accountRequest, 'if (calls.containsKey(id))');
    expect(duplicate).toContain('call.reject("invalid-request")');
    expect(duplicate, 'the duplicate-id refusal must not delete the live call\'s staged body').not.toContain('refuse(');
  });

  it('let a destroyed instance admit no save, and let a pending save remove only its own files', () => {
    // FileOut: a save still running on a destroyed instance takes no slot and writes nothing, so it can neither take
    // the place of a recreated activity's save nor remove its files. The refusal comes first in the admission lock.
    const fileOutSave = javaMethodBody(fileOutJava, 'public void save(PluginCall call)');
    const destroyed = javaBlockAfter(fileOutSave, 'if (destroyed)');
    expect(destroyed).toContain('call.reject("unavailable")');
    expect(destroyed, 'the refusal removes the stage body this call claimed and nothing else').toContain('discard(stagedFile)');
    expect(fileOutSave.indexOf('if (destroyed)'), 'the refusal comes before the slot is assigned').toBeLessThan(
      fileOutSave.indexOf('pendingSave = pending'),
    );
    // Every save owns one pending directory of its own, named when it is admitted, and is registered to this instance.
    expect(fileOutSave).toContain('new File(pendingDir(), UUID.randomUUID().toString())');
    expect(fileOutSave).toContain('ACTIVE_PENDING.put(pending.generation, this)');
    // A pending counts as launched only once the picker was really started, so a destroy keeps what a result still needs.
    expect(fileOutSave).toContain('pending.launched = true;');
    expect(fileOutSave.indexOf('pending.launched = true;'), 'launched is set after the picker was started').toBeGreaterThan(
      fileOutSave.indexOf('startActivityForResult(call, intent, "saveResult")'),
    );

    // Nothing is written for a pending that is no longer this instance's, before or after the bytes are written.
    const persist = javaMethodBody(fileOutJava, 'private boolean persistPending(SavePending pending)');
    expect(persist.match(/if \(destroyed \|\| pendingSave != pending\) return false;/g), 'the guard is checked twice').toHaveLength(2);

    // Finishing a pending removes that directory and never the one another save writes into.
    const finish = javaMethodBody(fileOutJava, 'private void finishPending(SavePending pending)');
    expect(finish).toContain('deleteRecursively(pending.dir)');
    expect(finish, 'a finished pending never removes the directory another save writes into').not.toContain('pendingDir()');
    expect(finish, 'only the instance that registered a generation unregisters it').toContain('ACTIVE_PENDING.remove(pending.generation, this)');

    // A later launch reads the newest generation back and prunes the others, keeping what a live instance owns.
    expect(javaMethodBody(fileOutJava, 'public void load()')).toContain('prunePendingGenerations(restored)');
    expect(javaMethodBody(fileOutJava, 'private SavePending readPending()')).toContain('readGeneration(dir)');
    expect(javaMethodBody(fileOutJava, 'private void prunePendingGenerations(SavePending keep)')).toContain(
      'ACTIVE_PENDING.containsKey(entry.getName())',
    );

    // The destroy callback keeps a pending whose picker was started for the next instance, removes one whose picker
    // was never started, and always shuts the pool down.
    const destroy = javaMethodBody(fileOutJava, 'protected void handleOnDestroy()');
    expect(destroy).toContain('if (pending.launched) ACTIVE_PENDING.remove(pending.generation, this);');
    expect(destroy).toContain('else finishPending(pending);');
    expect(destroy).toContain('if (pool != null) pool.shutdown();');
  });

  it('chunk a payload the way the twins say a body is staged', () => {
    const bytes = new Uint8Array(TWIN_CHUNK + 1);
    const chunks = chunksOf(bytes);
    expect(chunks.map((chunk) => chunk.byteLength)).toEqual([TWIN_CHUNK, 1]);
    expect(chunksOf(bytes, TWIN_CHUNK)).toHaveLength(2);
  });

  it('read back exactly what they wrote', () => {
    const bytes = new Uint8Array(TWIN_CHUNK + 17).map((_, at) => (at * 31) % 256);
    const read = fromBase64(toBase64(bytes));
    // Every byte is compared, one at a time: a structural comparison of a megabyte takes seconds and times out under load.
    expect(read.length).toBe(bytes.length);
    let different = 0;
    for (let at = 0; at < bytes.length; at += 1) if (read[at] !== bytes[at]) different += 1;
    expect(different).toBe(0);
  });
});
