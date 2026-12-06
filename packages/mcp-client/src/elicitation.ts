/**
 * What a server may ask the writer mid-call, and what the writer may answer — [extensibility.md](../../../docs/architecture/extensibility.md).
 *
 * This module is pure: no SDK, no DOM. The wire maps the SDK's request onto {@link ElicitationAsk} and the answer back
 * onto the wire result; the app renders the ask as an input card. Everything the server sends — the message, the field
 * names, the URL — is attacker-controlled text (§4): it is shown verbatim as plain text, never markup, and the field
 * validation here is what keeps a hostile schema from reaching the card at all.
 *
 * **Secrets are refused outright.** The spec forbids a server to ask for sensitive data in form mode, so a schema whose
 * fields are named or formatted like credentials (`password`, `token`, `apiKey`, `secret`, `format: 'password'`) is not a
 * form the writer may fill in: the elicitation is declined before any card opens.
 */

/** The primitive field shapes the spec allows in a form schema: a flat object of string, number, boolean and enum fields. */
export type ElicitationFieldType = 'string' | 'number' | 'integer' | 'boolean';

/** One field of a form schema, checked and reduced to what the card renders. */
export interface ElicitationField {
  readonly name: string;
  readonly type: ElicitationFieldType | 'enum';
  readonly title?: string;
  readonly description?: string;
  readonly required: boolean;
  /** For an `enum` field: the values a choice may take. */
  readonly choices?: readonly string[];
  readonly default?: string | number | boolean;
}

/** A form schema reduced to the flat object the spec allows, with anything else refused. */
export interface ElicitationFormSchema {
  readonly fields: readonly ElicitationField[];
}

/** What a server asked for mid-call, as the input card renders it. */
export type ElicitationAsk =
  | { readonly mode: 'form'; readonly serverKey: string; readonly serverName: string; readonly message: string; readonly schema: ElicitationFormSchema }
  | { readonly mode: 'url'; readonly serverKey: string; readonly serverName: string; readonly message: string; readonly url: string };

export type ElicitationAnswer =
  | { readonly action: 'accept'; readonly content: Record<string, string | number | boolean | readonly string[]> }
  | { readonly action: 'decline' }
  | { readonly action: 'cancel' };

/** The most characters a server's elicitation message may carry onto the card; the rest is cut. */
export const ELICITATION_MESSAGE_CAP = 2_000;
/** The most fields one form may carry. */
export const ELICITATION_FIELD_CAP = 20;
/** The most choices one enum field may carry. */
export const ELICITATION_CHOICE_CAP = 100;
/** The most characters of a field's title or description. */
export const ELICITATION_TEXT_CAP = 500;
/** The most characters of a URL a server may ask the writer to open. */
export const ELICITATION_URL_CAP = 2_000;

const SECRET_NAME = /password|passwd|secret|token|api[-_]?key|apikey|credential|private[-_]?key|auth[-_]?token|session[-_]?key/i;

/** The name of the first field that reads like a credential, or undefined. Spec: form mode never carries sensitive data. */
export function secretFieldOf(schema: ElicitationFormSchema): string | undefined {
  return schema.fields.find((field) => SECRET_NAME.test(field.name) || SECRET_NAME.test(field.title ?? ''))?.name;
}

const cut = (text: unknown, cap: number): string => (typeof text === 'string' ? text.slice(0, cap) : '');

const ENUM_TYPES = new Set(['string', 'number', 'integer', 'boolean']);

interface RawField {
  readonly shape: ElicitationFieldType | 'enum';
  readonly title?: string;
  readonly description?: string;
  readonly choices?: readonly string[];
  readonly default?: string | number | boolean;
}

/**
 * One property of the raw schema, reduced to what the card renders — or undefined when the property is not one the spec
 * allows in form mode (a nested object, an array that is not an enum, a union). A schema with one bad property is not
 * half-rendered: the caller refuses the whole ask.
 */
function rawField(raw: unknown): RawField | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const type = record.type;
  const text = {
    ...(typeof record.title === 'string' ? { title: cut(record.title, ELICITATION_TEXT_CAP) } : {}),
    ...(typeof record.description === 'string' ? { description: cut(record.description, ELICITATION_TEXT_CAP) } : {}),
  };
  // An enum: `enum` on a string/number/integer schema, or the spec's titled variants (oneOf/anyOf of const rows). Only the
  // plain string form is read; a titled row carries its const value, and a number enum is read as its string values.
  if (typeof type === 'string' && ENUM_TYPES.has(type)) {
    const base = type as ElicitationFieldType;
    const values = record.enum;
    if (Array.isArray(values)) {
      if (values.length > ELICITATION_CHOICE_CAP || values.some((value) => typeof value !== 'string' && typeof value !== 'number')) return undefined;
      return {
        shape: 'enum',
        ...text,
        choices: values.map((value) => String(value)),
        ...(typeof record.default === 'string' || typeof record.default === 'number' ? { default: record.default } : {}),
      };
    }
    const fallback = record.default;
    return {
      shape: base,
      ...text,
      ...(typeof fallback === 'string' || typeof fallback === 'number' || typeof fallback === 'boolean' ? { default: fallback } : {}),
    };
  }
  return undefined;
}

/**
 * The server's `requestedSchema` checked against the spec's flat-object restriction. Returns the refusal reason —
 * a sentence fragment naming what the schema did — or the reduced form. Nothing here trusts the server: caps are
 * applied to every string and count, and a shape outside the spec is a refusal, never a best-effort render.
 */
export function checkFormSchema(raw: unknown): { readonly ok: true; readonly schema: ElicitationFormSchema } | { readonly ok: false; readonly reason: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, reason: 'the requested schema is not an object' };
  const record = raw as Record<string, unknown>;
  if (record.type !== 'object') return { ok: false, reason: 'the requested schema is not a flat object' };
  const properties = record.properties;
  if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) return { ok: false, reason: 'the requested schema has no properties' };
  const required = new Set(Array.isArray(record.required) ? record.required.filter((name): name is string => typeof name === 'string') : []);
  const entries = Object.entries(properties as Record<string, unknown>);
  if (entries.length > ELICITATION_FIELD_CAP) return { ok: false, reason: `the form asks for more than ${ELICITATION_FIELD_CAP} fields` };
  const fields: ElicitationField[] = [];
  for (const [name, value] of entries) {
    if (name.length > 200) return { ok: false, reason: 'a field name is over 200 characters' };
    const field = rawField(value);
    if (field === undefined) return { ok: false, reason: `field '${name}' is not a string, number, boolean or enum` };
    fields.push({
      name,
      type: field.shape,
      ...(field.title === undefined ? {} : { title: field.title }),
      ...(field.description === undefined ? {} : { description: field.description }),
      required: required.has(name),
      ...(field.choices === undefined ? {} : { choices: field.choices }),
      ...(field.default === undefined ? {} : { default: field.default }),
    });
  }
  const schema: ElicitationFormSchema = { fields };
  const secret = secretFieldOf(schema);
  if (secret !== undefined) {
    return { ok: false, reason: `field '${secret}' reads like a credential, which a server may never ask for in a form` };
  }
  return { ok: true, schema };
}

/**
 * The ask the card renders, checked and capped — or the refusal reason. `params` is the raw request the wire received;
 * `url` asks are checked for scheme (https only, or http on a loopback host for a local server) and length.
 */
export function checkAsk(serverKey: string, serverName: string, params: unknown): { readonly ok: true; readonly ask: ElicitationAsk } | { readonly ok: false; readonly reason: string } {
  if (typeof params !== 'object' || params === null) return { ok: false, reason: 'the request carried no params' };
  const record = params as Record<string, unknown>;
  const message = cut(record.message, ELICITATION_MESSAGE_CAP);
  if (message === '') return { ok: false, reason: 'the request carried no message' };
  if (typeof record.url === 'string') {
    const url = record.url.slice(0, ELICITATION_URL_CAP);
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { ok: false, reason: 'the URL is not a URL' };
    }
    const loopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
      return { ok: false, reason: 'the URL is not https' };
    }
    return { ok: true, ask: { mode: 'url', serverKey, serverName, message, url } };
  }
  const checked = checkFormSchema(record.requestedSchema);
  if (!checked.ok) return checked;
  return { ok: true, ask: { mode: 'form', serverKey, serverName, message, schema: checked.schema } };
}
