// i18n: package-refs

/**
 * Provider profiles — [provider-gateway.md §2](docs/architecture/provider-gateway.md).
 *
 * Owns profile CRUD, stable ids, the exactly-one-active invariant, and the validation
 * the spec assigns the gateway ("`settings` owns the UI, gateway owns validation").
 *
 * **The key boundary.** A profile record never holds a key. `create` and `update` seal
 * the key into the `KeyStore` and keep only `hasKey`. Everything this store returns is a
 * `ProfileView`, a copy with no key on it. That is the property the key-leak tests
 * check, and it holds by construction: there is no field to leak.
 *
 * **The invariant.** Once any profile exists, exactly one is active. Every mutation that
 * could break that (create, activate, remove) restores it in the same synchronous step
 * that changes the map, so no reader can observe a state with none or two active.
 *
 * **Persistence.** Profiles are held in memory. The non-secret part is small and belongs
 * to app settings, which persists it; the secret part is already in IndexedDB via the
 * key store. That split is deliberate: the thing that must survive a reload safely is the
 * thing that is sealed.
 */

/**
 * The output cap a request is sent with when its profile sets none: provider-gateway §2's default. It is
 * the number the transport sends and the number the caller's limits report, so the two cannot disagree.
 */
export const DEFAULT_MAX_OUTPUT_TOKENS = 4_096;

import { MOCK_BASE_URL, normalizeBaseUrl, normalizeLocalBaseUrl, originOf } from './base-url.js';
import { ProfileError, providerRefs } from './errors.js';
import { invalidField } from './field-error.js';
import { defaultRandomBytes, hasControl, isRecord } from './guards.js';
import type { KeyPayload, KeyStore } from './keys/key-store.js';
import { presetFor, type PresetDef } from './presets/index.js';
import { providerVerificationMachine } from './verification.js';
import type { NewProfile, ProfileKind, ProfilePatch, ProfileVerification, ProfileView, RequestParams, ResponseFormatProbe, ThinkingLevel } from './types.js';

export interface ProfileStore {
  create(input: NewProfile): Promise<ProfileView>;
  update(id: string, patch: ProfilePatch): Promise<ProfileView>;
  remove(id: string): Promise<void>;
  get(id: string): ProfileView | undefined;
  /** Creation order, oldest first. */
  list(): ProfileView[];
  active(): ProfileView | undefined;
  /** Makes `id` the only active profile. Throws `not-found` for an unknown id. */
  activate(id: string): ProfileView;
  /**
   * Caches the §5 probe result on the profile. Ignored for an unknown id, because a
   * probe can finish after its profile was removed, and that is not an error.
   */
  recordProbe(id: string, probe: ResponseFormatProbe, attempt?: number): void;
  recordVerification(id: string, verification: ProfileVerification): void;
}

/** What changed for one profile's key: where that key may be sent, and the payload now sealed for it. */
export interface KeyChange {
  readonly origin: string;
  readonly payload: KeyPayload;
}

/**
 * Told after a profile's key payload is written or removed, so a host that keeps a copy of the writer's keys somewhere
 * else — the account vault of a hosted instance — can follow what changed here. It is a notification, not a transaction:
 * the key is already stored when it runs, so it must not throw, and its own work cannot undo the save. It carries the
 * endpoint origin because the copy elsewhere is sealed against it, and only this store knows where a profile points.
 */
export interface KeyMirror {
  changed(profileId: string, change: KeyChange | null): void;
}

export interface ProfileStoreOptions {
  keys: KeyStore;
  /** injected so tests can pin ids; defaults to `crypto.getRandomValues` */
  randomBytes?: (n: number) => Uint8Array<ArrayBuffer>;
  /** A host following this device's provider keys elsewhere. */
  mirror?: KeyMirror;
}

/** The mock's model id, and the one a mock profile reports when no model is given. */
export const MOCK_DEFAULT_MODEL = 'mock/echo-1';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** `prv_` plus ten Crockford base32 characters: the id family `@caotang/ids` uses, with a provider prefix. */
export const PROFILE_ID_PATTERN = /^prv_[0-9A-HJKMNP-TV-Z]{10}$/;

/** 256 is a multiple of 32, so `byte % 32` is unbiased over the alphabet. */
export function mintProfileId(randomBytes: (n: number) => Uint8Array<ArrayBuffer> = defaultRandomBytes): string {
  let body = '';
  for (const byte of randomBytes(10)) body += CROCKFORD.charAt(byte % 32);
  return `prv_${body}`;
}

/** A profile record is a view's fields and no more: keys and custom header values are sealed in the vault. */
type StoredProfile = ProfileView;

/** The fields a save validates and stores. `kind` is fixed at create and never updated. */
interface CheckedFields {
  name: string;
  baseUrl: string;
  defaultModel: string;
  pickedModels?: readonly string[];
  fields?: Record<string, string>;
  customHeaders?: Record<string, string>;
  temperature?: number;
  maxOutputTokens?: number;
  params?: RequestParams;
  pricePer1k?: { prompt: number; completion: number };
}

interface RawFields {
  name?: string;
  preset?: string;
  baseUrl?: string;
  defaultModel?: string;
  pickedModels?: readonly string[] | null;
  fields?: Readonly<Record<string, string>>;
  customHeaders?: Readonly<Record<string, string>> | null;
  temperature?: number;
  maxOutputTokens?: number;
  params?: RequestParams;
  pricePer1k?: { prompt: number; completion: number };
}

/** RFC 9110 token — what a request header name may be. */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const MAX_CUSTOM_HEADERS = 16;
const MAX_HEADER_VALUE = 1_024;

const FIELDS_OBJECT = { id: 'gateway.invalid.fieldsObject', message: 'Enter provider fields as a name-to-value object.' };
const PICKED_MODELS_READ = { id: 'gateway.invalid.pickedModelsRead', message: 'The models for this provider could not be read.' };
const PRICES_ZERO = { id: 'gateway.invalid.pricesZero', message: 'Prices must be zero or more.' };
const PARAMS_READ = { id: 'gateway.invalid.paramsRead', message: 'The request parameters could not be read.' };
const API_KEY_REENTER = { id: 'gateway.invalid.apiKeyReenter', message: 'Enter the API key again for the new endpoint.' };
const HEADERS_REENTER = { id: 'gateway.invalid.headersReenter', message: 'Enter the extra headers again for the new endpoint.' };

function trimString(raw: string, field: string): string {
  if (typeof raw !== 'string') throw invalidField(field, { id: 'gateway.invalid.textValue', message: 'Enter a text value for this field.' });
  return raw.trim();
}

function notFound(id: string): ProfileError {
  return new ProfileError('not-found', `No provider profile has the id ${id}.`, { messageRef: providerRefs.notFound(id) });
}

/** Whether a payload carries at least one custom header. */
function holdsHeaders(payload: KeyPayload | undefined): boolean {
  return payload?.customHeaders !== undefined && Object.keys(payload.customHeaders).length > 0;
}

/**
 * A generic profile's extra headers. Names must be header names and values printable —
 * a newline would let a header smuggle another header. `null` clears the set.
 * Only the generic preset takes them: a named preset's route is fixed, and headers
 * beyond its quirks are not part of what it documents.
 */
function checkHeaders(kind: ProfileKind, preset: PresetDef | undefined, raw: Readonly<Record<string, string>> | null | undefined): Record<string, string> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) throw invalidField('customHeaders', { id: 'gateway.invalid.customHeadersObject', message: 'Enter custom headers as a name-to-value object.' });
  if (kind === 'mock' || (preset !== undefined && preset.id !== 'generic')) {
    throw invalidField('customHeaders', { id: 'gateway.invalid.customHeadersGeneric', message: 'Custom headers are only available on a generic OpenAI-compatible endpoint.' });
  }
  const entries = Object.entries(raw);
  if (entries.length > MAX_CUSTOM_HEADERS) {
    throw invalidField('customHeaders', { id: 'gateway.invalid.customHeadersMax', message: 'At most {max} custom headers can be set.', values: { max: MAX_CUSTOM_HEADERS } });
  }
  const headers: Record<string, string> = {};
  for (const [rawName, rawValue] of entries) {
    const name = rawName.trim().toLowerCase();
    if (!HEADER_NAME.test(name)) throw invalidField('customHeaders', { id: 'gateway.invalid.headerName', message: '"{name}" is not a valid header name.', values: { name: rawName } });
    const value = trimString(rawValue, 'customHeaders');
    if (value === '') throw invalidField('customHeaders', { id: 'gateway.invalid.headerEmpty', message: 'The {name} header is empty.', values: { name } });
    if (value.length > MAX_HEADER_VALUE || hasControl(value)) {
      throw invalidField('customHeaders', { id: 'gateway.invalid.headerChars', message: 'The {name} header contains characters a request header cannot carry.', values: { name } });
    }
    headers[name] = value;
  }
  return headers;
}

/** The most models one connection may hold. A provider list is long; a saved connection is not a catalogue. */
const MAX_PICKED_MODELS = 200;

/**
 * The models picked under one connection (provider-gateway §2, "One connection, many models"): the default first, then the rest
 * in the order given, each a model id, duplicates dropped. `null` or absent means the connection holds only its default, and a
 * single model stores no list at all. A mock profile holds exactly its one model, because its answer does not depend on a model.
 */
function checkPickedModels(kind: ProfileKind, raw: readonly string[] | null | undefined, defaultModel: string): readonly string[] | undefined {
  if (kind === 'mock' || raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw invalidField('pickedModels', PICKED_MODELS_READ);
  const kept: string[] = [defaultModel];
  const seen = new Set(kept);
  for (const entry of raw) {
    if (typeof entry !== 'string') throw invalidField('pickedModels', PICKED_MODELS_READ);
    const id = entry.trim();
    if (id === '' || seen.has(id)) continue;
    seen.add(id);
    kept.push(id);
  }
  if (kept.length > MAX_PICKED_MODELS) {
    throw invalidField('pickedModels', { id: 'gateway.invalid.pickedModelsMax', message: 'A provider can hold at most {max} models.', values: { max: MAX_PICKED_MODELS } });
  }
  return kept.length === 1 ? undefined : kept;
}

/** The address and model a save resolves to, by kind: the mock's are fixed, an endpoint's come from the save or its preset. */
function checkTarget(kind: ProfileKind, raw: RawFields): { baseUrl: string; defaultModel: string; preset?: PresetDef; fields?: Record<string, string> } {
  if (kind === 'mock') {
    const given = trimString(raw.baseUrl ?? '', 'baseUrl');
    if (given !== '' && given !== MOCK_BASE_URL) {
      throw invalidField('baseUrl', { id: 'gateway.invalid.mockBaseUrl', message: 'A mock profile uses {baseUrl} as its base URL.', values: { baseUrl: MOCK_BASE_URL } });
    }
    return { baseUrl: MOCK_BASE_URL, defaultModel: trimString(raw.defaultModel ?? '', 'defaultModel') || MOCK_DEFAULT_MODEL };
  }
  if (raw.preset !== undefined && raw.preset !== null && typeof raw.preset !== 'string') {
    throw invalidField('preset', { id: 'gateway.invalid.presetRequired', message: 'Choose one of the provider presets.' });
  }
  const preset = presetFor(raw.preset ?? 'generic');
  if (preset === undefined) {
    throw invalidField('preset', { id: 'gateway.invalid.presetUnknown', message: '"{preset}" is not one of the provider presets.', values: { preset: raw.preset ?? '' } });
  }
  // The extra fields a preset declares; unknown keys in `fields` are ignored.
  if (raw.fields !== undefined && raw.fields !== null && !isRecord(raw.fields)) throw invalidField('fields', FIELDS_OBJECT);
  let fields: Record<string, string> | undefined;
  if (preset.fields !== undefined || raw.fields !== undefined) {
    fields = {};
    for (const field of preset.fields ?? []) {
      const value = trimString(raw.fields?.[field.key] ?? field.defaultValue ?? '', `fields.${field.key}`);
      if (field.required && value === '') {
        throw invalidField(`fields.${field.key}`, { id: 'gateway.invalid.fieldRequired', message: 'Enter the {label} for this provider.', values: { label: field.label.toLowerCase() } });
      }
      if (value !== '') fields[field.key] = value;
    }
    if (Object.keys(fields).length === 0) fields = undefined;
  }
  // The base URL: the save's own when given, else the preset's (templated from fields).
  const candidate = (trimString(raw.baseUrl ?? '', 'baseUrl') !== '' ? raw.baseUrl : (preset.baseUrlFor?.(fields ?? {}) ?? preset.baseUrl)) ?? '';
  // A local model preset may use http to this computer; every other endpoint is https only.
  const baseUrl = preset.local === undefined ? normalizeBaseUrl(candidate) : normalizeLocalBaseUrl(candidate);
  const defaultModel = trimString(raw.defaultModel ?? '', 'defaultModel') || preset.defaultModel;
  if (defaultModel === '') {
    throw invalidField('defaultModel', { id: 'gateway.invalid.modelName', message: 'Enter the model name, for example openai/gpt-4.1-mini.' });
  }
  return { baseUrl, defaultModel, preset, ...(fields === undefined ? {} : { fields }) };
}

function checkFields(kind: ProfileKind, raw: RawFields): CheckedFields {
  const name = trimString(raw.name ?? '', 'name');
  if (name === '') throw invalidField('name', { id: 'gateway.invalid.nameRequired', message: 'Give the profile a name.' });
  if (name.length > 80) throw invalidField('name', { id: 'gateway.invalid.nameTooLong', message: 'The profile name is longer than 80 characters.' });

  const { baseUrl, defaultModel, preset, fields } = checkTarget(kind, raw);
  const checked: CheckedFields = { name, baseUrl, defaultModel };
  const picked = checkPickedModels(kind, raw.pickedModels, defaultModel);
  if (picked !== undefined) checked.pickedModels = picked;
  if (fields !== undefined) checked.fields = fields;
  const headers = checkHeaders(kind, preset, raw.customHeaders);
  if (headers !== undefined) checked.customHeaders = headers;

  if (raw.temperature !== undefined) {
    if (!Number.isFinite(raw.temperature) || raw.temperature < 0 || raw.temperature > 2) {
      throw invalidField('temperature', { id: 'gateway.invalid.temperature', message: 'Temperature must be a number from 0 to 2.' });
    }
    checked.temperature = raw.temperature;
  }
  if (raw.maxOutputTokens !== undefined) {
    if (!Number.isInteger(raw.maxOutputTokens) || raw.maxOutputTokens < 1) {
      throw invalidField('maxOutputTokens', { id: 'gateway.invalid.maxOutputTokens', message: 'The output limit must be a whole number of tokens, at least 1.' });
    }
    checked.maxOutputTokens = raw.maxOutputTokens;
  }
  if (raw.pricePer1k !== undefined) {
    if (!isRecord(raw.pricePer1k)) throw invalidField('pricePer1k', PRICES_ZERO);
    const { prompt, completion } = raw.pricePer1k;
    if (![prompt, completion].every((n) => Number.isFinite(n) && n >= 0)) throw invalidField('pricePer1k', PRICES_ZERO);
    checked.pricePer1k = { prompt, completion };
  }
  if (raw.params !== undefined) {
    const params = checkParams(raw.params);
    if (params !== undefined) checked.params = params;
  }
  return checked;
}

const THINKING_LEVELS: ReadonlySet<string> = new Set(['off', 'low', 'medium', 'high', 'xhigh', 'max']);
/** A wire value or a field name: a short identifier, never free text that could reshape a body. */
const WIRE_WORD = /^[A-Za-z0-9_.-]{1,40}$/;
const MAX_DENIED = 24;

/**
 * A profile's request parameters, checked (provider-gateway §2, "Request parameters"): the container itself is an object —
 * an array is refused rather than read as "nothing set" and silently clearing stored rules — booleans stay booleans, effort
 * keys are thinking levels and their values short wire words, denied fields are field names. An object with nothing set is
 * no override.
 */
function checkParams(raw: RequestParams): RequestParams | undefined {
  if (!isRecord(raw)) throw invalidField('params', PARAMS_READ);
  const out: { -readonly [K in keyof RequestParams]: RequestParams[K] } = {};
  if (raw.temperature !== undefined) {
    if (typeof raw.temperature !== 'boolean') throw invalidField('params', { id: 'gateway.invalid.temperatureToggle', message: 'Sending a temperature is either on or off.' });
    out.temperature = raw.temperature;
  }
  if (raw.toolStrict !== undefined) {
    if (typeof raw.toolStrict !== 'boolean') throw invalidField('params', { id: 'gateway.invalid.toolStrictToggle', message: 'Strict tool schemas are either on or off.' });
    out.toolStrict = raw.toolStrict;
  }
  if (raw.effort !== undefined) {
    // SDK input the types cannot see: anything that is not a level-to-value object is refused, never thrown on.
    if (!isRecord(raw.effort)) throw invalidField('params', PARAMS_READ);
    const effort: Partial<Record<ThinkingLevel, string>> = {};
    for (const [level, value] of Object.entries(raw.effort)) {
      if (value === undefined) continue;
      if (typeof value !== 'string') throw invalidField('params', PARAMS_READ);
      if (value.trim() === '') continue;
      if (!THINKING_LEVELS.has(level) || !WIRE_WORD.test(value.trim())) {
        throw invalidField('params', { id: 'gateway.invalid.thinkingValue', message: '"{value}" is not a thinking value a request can carry.', values: { value } });
      }
      effort[level as ThinkingLevel] = value.trim();
    }
    out.effort = effort;
  }
  if (raw.deny !== undefined) {
    if (!Array.isArray(raw.deny) || raw.deny.some((field) => typeof field !== 'string')) throw invalidField('params', PARAMS_READ);
    const deny = [...new Set(raw.deny.map((field) => field.trim()).filter((field) => field !== ''))];
    if (deny.length > MAX_DENIED) throw invalidField('params', { id: 'gateway.invalid.denyMax', message: 'At most {max} fields can be left out.', values: { max: MAX_DENIED } });
    const bad = deny.find((field) => !WIRE_WORD.test(field));
    if (bad !== undefined) throw invalidField('params', { id: 'gateway.invalid.denyField', message: '"{name}" is not a request field name.', values: { name: bad } });
    if (deny.length > 0) out.deny = deny;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

/**
 * Validates a key for an `endpoint` profile. Whitespace is refused because a key
 * pasted with a line break makes every request fail with a confusing 401.
 */
function checkKey(raw: string, keyOptional: boolean): string {
  const key = trimString(raw, 'apiKey');
  if (/\s/.test(key)) throw invalidField('apiKey', { id: 'gateway.invalid.apiKeySpace', message: 'The API key contains a space or a line break. Paste it again.' });
  requireKeyFor(key !== '', keyOptional);
  return key;
}

/**
 * An endpoint needs a key unless its preset documents keyless calls (`keyOptional`,
 * per the registry: OpenCode's free models, a hand-rolled generic endpoint, a server on this
 * computer). There is no other exemption.
 */
function requireKeyFor(hasKey: boolean, keyOptional: boolean): void {
  if (!hasKey && !keyOptional) throw invalidField('apiKey', { id: 'gateway.invalid.apiKeyRequired', message: 'Enter the API key for this endpoint.' });
}

/** A view's fields, in the order a view lists them. */
const VIEW_FIELDS: readonly (keyof ProfileView)[] = [
  'id', 'name', 'kind', 'preset', 'fields', 'baseUrl', 'defaultModel', 'isActive', 'hasKey',
  'pickedModels', 'temperature', 'maxOutputTokens', 'params', 'pricePer1k', 'responseFormat', 'verification',
];

/** A deep copy a caller cannot mutate the record through. */
function toView(rec: StoredProfile): ProfileView {
  const view: Partial<Record<keyof ProfileView, unknown>> = {};
  for (const key of VIEW_FIELDS) if (rec[key] !== undefined) view[key] = structuredClone(rec[key]);
  return view as ProfileView;
}

/** The record fields a save may leave unset, which an update must then remove rather than keep. */
const CLEARABLE: readonly (keyof CheckedFields & keyof StoredProfile)[] = ['pricePer1k', 'temperature', 'params', 'fields', 'pickedModels'];

export function createProfileStore(options: ProfileStoreOptions): ProfileStore {
  const { keys, mirror } = options;
  const randomBytes = options.randomBytes ?? defaultRandomBytes;
  const records = new Map<string, StoredProfile>();
  // `null` says the key went away, so a host can drop its copy. The origin is read off the record the write just made,
  // which is why every report below runs after that write rather than beside it.
  const report = (record: StoredProfile, payload: KeyPayload | null): void => {
    mirror?.changed(record.id, payload === null ? null : { origin: originOf(record.baseUrl), payload });
  };

  const requireRecord = (id: string): StoredProfile => {
    const rec = records.get(id);
    if (rec === undefined) throw notFound(id);
    return rec;
  };

  const freshId = (): string => {
    let id = mintProfileId(randomBytes);
    while (records.has(id)) id = mintProfileId(randomBytes);
    return id;
  };

  /**
   * Re-seals an endpoint's secrets for an update, or checks that the ones it keeps may stay. A secret belongs to the origin it
   * was entered for: keeping it across an origin change would send it where the writer has not entered it, so such a save is
   * refused before anything is written, for the key and the custom headers alike. Answers what the save did to the payload.
   */
  const resealFor = async (rec: StoredProfile, patch: ProfilePatch, fields: CheckedFields, keyOptional: boolean): Promise<{ hasKey: boolean; written?: KeyPayload; removed?: true } | undefined> => {
    const { id } = rec;
    const originMoved = originOf(fields.baseUrl) !== originOf(rec.baseUrl);
    if (patch.apiKey === undefined && patch.customHeaders === undefined) {
      if (originMoved && rec.hasKey) throw invalidField('apiKey', API_KEY_REENTER);
      if (originMoved && holdsHeaders(await keys.revealPayload(id))) throw invalidField('customHeaders', HEADERS_REENTER);
      requireKeyFor(rec.hasKey, keyOptional);
      return undefined;
    }
    // The payload holds key and headers together, so either edit opens it once and re-seals both — a key change cannot
    // drop the headers, and a header change cannot drop the key.
    const existing = await keys.revealPayload(id);
    const key = patch.apiKey !== undefined ? checkKey(patch.apiKey, keyOptional) : (existing?.apiKey ?? '');
    const headers = patch.customHeaders === null ? undefined : patch.customHeaders !== undefined ? fields.customHeaders : existing?.customHeaders;
    if (originMoved && patch.apiKey === undefined && (existing?.apiKey ?? '') !== '') throw invalidField('apiKey', API_KEY_REENTER);
    if (originMoved && patch.customHeaders === undefined && holdsHeaders(existing)) throw invalidField('customHeaders', HEADERS_REENTER);
    if (key === '' && (headers === undefined || Object.keys(headers).length === 0)) {
      await keys.remove(id);
      return { hasKey: false, removed: true };
    }
    const written: KeyPayload = { apiKey: key, ...(headers === undefined ? {} : { customHeaders: headers }) };
    const origin = originOf(fields.baseUrl);
    // The key the writer entered again is for the endpoint they just named, so it takes the new address with it. A
    // key that stays where it was is only ever stored for the address it already belongs to (#864).
    if (originMoved && patch.apiKey !== undefined) await keys.putPayloadForNewOrigin(id, written, origin);
    else await keys.putPayload(id, written, origin);
    return { hasKey: key !== '', written };
  };

  return {
    async create(input) {
      // The retired kind name still arrives in data written before presets; it is the endpoint kind.
      const kind: ProfileKind = (input.kind as string) === 'openai-compatible' ? 'endpoint' : input.kind;
      const { customHeaders, ...stored } = checkFields(kind, input);
      const preset = kind === 'endpoint' ? presetFor(input.preset ?? 'generic') : undefined;
      const key = kind === 'endpoint' ? checkKey(input.apiKey ?? '', preset?.keyOptional === true) : '';
      const id = freshId();
      // The key is sealed before the record exists, so a failed seal leaves no profile
      // that claims a key it does not have. Custom headers ride inside the same payload —
      // they are secrets, and the vault is where secrets live.
      const payload: KeyPayload | null =
        key !== '' || customHeaders !== undefined ? { apiKey: key, ...(customHeaders === undefined ? {} : { customHeaders }) } : null;
      // The key is stored for the address it was entered for, and the host records that pairing (#864).
      if (payload !== null) await keys.putPayload(id, payload, originOf(stored.baseUrl));

      // Re-read the active state after the await: another create may have landed meanwhile.
      const activate = input.isActive === true || ![...records.values()].some((r) => r.isActive);
      if (activate) for (const r of records.values()) r.isActive = false;
      const created: StoredProfile = { id, kind, ...(preset === undefined ? {} : { preset: preset.id }), ...stored, isActive: activate, hasKey: key !== '' };
      records.set(id, created);
      if (payload !== null) report(created, payload);
      return toView(created);
    },

    async update(id, patch) {
      const rec = requireRecord(id);
      const preset = rec.kind === 'endpoint' ? presetFor(rec.preset ?? 'generic') : undefined;
      if (rec.kind === 'endpoint' && patch.fields !== undefined && patch.fields !== null && !isRecord(patch.fields)) throw invalidField('fields', FIELDS_OBJECT);
      const fields = checkFields(rec.kind, {
        name: patch.name ?? rec.name,
        preset: rec.preset,
        // A fields patch on a templated preset rebuilds the base URL from the new fields.
        baseUrl: patch.baseUrl ?? (patch.fields !== undefined && preset?.baseUrlFor !== undefined ? '' : rec.baseUrl),
        defaultModel: patch.defaultModel ?? rec.defaultModel,
        // The default is the head of whatever the save stores, so moving the default moves it in the list too.
        pickedModels: patch.pickedModels === undefined ? rec.pickedModels : patch.pickedModels,
        fields: patch.fields === undefined ? rec.fields : { ...(rec.fields ?? {}), ...patch.fields },
        // For each of these `null` clears and an absent field keeps what is saved (ProfilePatch).
        customHeaders: patch.customHeaders === null ? undefined : patch.customHeaders,
        temperature: patch.temperature === null ? undefined : (patch.temperature ?? rec.temperature),
        maxOutputTokens: patch.maxOutputTokens ?? rec.maxOutputTokens,
        params: patch.params === null ? undefined : (patch.params ?? rec.params),
        pricePer1k: patch.pricePer1k === null ? undefined : (patch.pricePer1k ?? rec.pricePer1k),
      });

      const sealed = rec.kind === 'endpoint' ? await resealFor(rec, patch, fields, preset?.keyOptional === true) : undefined;

      // A profile removed during the seal is not resurrected by the update.
      if (records.get(id) !== rec) throw notFound(id);

      const endpointChanged = fields.baseUrl !== rec.baseUrl || fields.defaultModel !== rec.defaultModel;
      const { customHeaders: _sealed, ...stored } = fields;
      Object.assign(rec, stored, { hasKey: sealed?.hasKey ?? rec.hasKey });
      // `Object.assign` cannot clear a key it was not given, so a cleared field is removed from the record here.
      for (const key of CLEARABLE) if (fields[key] === undefined) delete rec[key];
      // §5's probe is about one endpoint and one model with one key. Any of those
      // changing makes the cached answer a guess, so it goes.
      if (endpointChanged || sealed !== undefined) {
        delete rec.responseFormat;
        rec.verification = providerVerificationMachine.step(rec.verification ?? { kind: 'unknown' }, { type: 'invalidate' });
      }
      // After the record holds the new fields, so a host sealing against the origin is told the address that save chose.
      if (sealed?.written !== undefined) report(rec, sealed.written);
      else if (sealed?.removed === true) report(rec, null);
      return toView(rec);
    },

    async remove(id) {
      const rec = requireRecord(id);
      // A headers-only payload has no key, so `hasKey` alone would leave it behind.
      if (rec.kind === 'endpoint') await keys.remove(id);
      // Record removal and promotion happen in one synchronous step, so the invariant
      // never has a gap.
      records.delete(id);
      if (rec.isActive) {
        const next = records.values().next().value;
        if (next !== undefined) next.isActive = true;
      }
      if (rec.kind === 'endpoint') report(rec, null);
    },

    get(id) {
      const rec = records.get(id);
      return rec === undefined ? undefined : toView(rec);
    },

    list() {
      return [...records.values()].map(toView);
    },

    active() {
      for (const rec of records.values()) if (rec.isActive) return toView(rec);
      return undefined;
    },

    activate(id) {
      const target = requireRecord(id);
      for (const rec of records.values()) rec.isActive = rec === target;
      return toView(target);
    },

    recordProbe(id, probe, attempt) {
      const rec = records.get(id);
      if (attempt !== undefined && (rec?.verification?.kind !== 'checking' || rec.verification.attempt !== attempt)) return;
      if (rec !== undefined) rec.responseFormat = { supportsJsonObject: probe.supportsJsonObject, probedAt: probe.probedAt };
    },

    recordVerification(id, verification) {
      const rec = records.get(id);
      if (rec !== undefined) rec.verification = { ...verification };
    },
  };
}
