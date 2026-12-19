/**
 * The provider setup's state and actions (ProviderSetup.tsx). It owns the form and step state, the run token that makes a stale
 * probe or save harmless, the checks and saves themselves, and the readiness the steps read; the step views render it.
 */
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { t } from '@lingui/core/macro';
import { detectProvider, modelsOf, presetFor, type ProfileView } from '@caotang/gateway';

import { nativeEgressAvailable } from '../../app/native-egress.js';
import { priceFromInputs, type ProviderService } from '../../app/providers.js';
import { paramsFromDraft } from '../../app/request-params-form.js';
import { SetupError, type SetupDiscovery, type SetupFailure } from '../../app/provider-setup.js';
import { defaultPick, setupFailureText, type SetupFailureText } from '../../app/provider-setup-model.js';
import { BLANK_ADVANCED, type AdvancedDraft } from '../ProviderFormParts.js';
import { useComposingEnter } from '../shared.js';
import { CHECK_DELAY_MS, MIN_KEY_LENGTH, headersOf, type Step } from './setup-config.js';

/* lingui-set comment="Interpolated values: model, name, provider, total" */

export interface ProviderSetupProps {
  readonly providers: ProviderService;
  readonly onDone: (view: ProfileView, note?: string) => void;
  readonly onClose: () => void;
  /** False where the setup is inline in another surface: it must not steal that surface's focus when it loads. */
  readonly autoFocus?: boolean;
}

export function useProviderSetup({
  providers,
  onDone,
  onClose: _onClose,
  autoFocus = true,
}: ProviderSetupProps) {
  const [custom, setCustom] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [fields, setFields] = useState<Readonly<Record<string, string>>>({});
  const [customKind, setCustomKind] = useState('generic');
  const [address, setAddress] = useState('');
  const [advanced, setAdvanced] = useState<AdvancedDraft>(BLANK_ADVANCED);
  const [step, setStep] = useState<Step>('form');
  const [error, setError] = useState<SetupFailureText | null>(null);
  const [typedModel, setTypedModel] = useState('');
  const [discovery, setDiscovery] = useState<SetupDiscovery | null>(null);
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [done, setDone] = useState<{ readonly name: string; readonly models: readonly string[]; readonly note?: string } | null>(null);
  // Whether this app makes the call itself: a provider a browser cannot read is reachable here, so its browser warning is not.
  const native = nativeEgressAvailable();

  const ime = useComposingEnter();
  const run = useRef(0);
  const lastChecked = useRef('');
  const open = useRef<SetupDiscovery | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const keyField = useRef<HTMLInputElement>(null);

  // Read before the steps below return their own markup: the models step names the count of picked models.
  const pickedCount = picked.length;
  const detection = useMemo(() => detectProvider(apiKey), [apiKey]);
  const presetId = custom ? customKind : (chosen ?? detection.preset);
  const preset = presetId === undefined ? undefined : presetFor(presetId);
  const keyReady = apiKey.trim().length >= MIN_KEY_LENGTH;
  const needsFields = !custom && preset?.fields !== undefined;
  const fieldsOk = preset?.fields?.every((field) => field.required !== true || (fields[field.key] ?? '').trim() !== '') ?? true;
  const isLocal = preset?.local !== undefined;
  const canCheck = custom
    ? address.trim() !== '' && (isLocal || customKind === 'generic')
    : apiKey.trim() !== '' && preset !== undefined && fieldsOk;

  useEffect(() => {
    open.current = discovery;
  }, [discovery]);

  useEffect(() => () => {
    run.current += 1;
    if (open.current !== null) void providers.cancelSetup(open.current.draftId);
  }, [providers]);

  useEffect(() => {
    if (step === 'models' || step === 'done') heading.current?.focus();
    if (step === 'form' && autoFocus) keyField.current?.focus();
  }, [step, autoFocus]);

  /** Setup inputs changed: the run in flight belongs to the old inputs, so its draft is abandoned when it lands. */
  const invalidate = (): void => {
    run.current += 1;
    setError(null);
    setStep('form');
  };

  const check = async (): Promise<void> => {
    if (preset === undefined || !canCheck) return;
    const token = ++run.current;
    lastChecked.current = `${preset.id}\n${apiKey.trim()}`;
    setStep('checking');
    setError(null);
    try {
      const found = await providers.beginSetup({
        preset: preset.id,
        apiKey: apiKey.trim(),
        ...(custom ? { baseUrl: address.trim() } : {}),
        ...(Object.keys(fields).length === 0 ? {} : { fields }),
        ...(custom && customKind === 'generic' && headersOf(advanced) !== undefined ? { customHeaders: headersOf(advanced) } : {}),
      });
      if (token !== run.current) {
        void providers.cancelSetup(found.draftId);
        return;
      }
      setDiscovery(found);
      setPicked(defaultPick(found.models));
      setStep('models');
    } catch (failure) {
      if (token !== run.current) return;
      const failed: SetupFailure = failure instanceof SetupError ? failure.failure : { kind: 'probe', failure: { cause: 'unknown' } };
      setError(setupFailureText(preset.name, failed));
      setStep('form');
    }
  };

  useEffect(() => {
    if (custom || step !== 'form' || !keyReady || preset === undefined || needsFields) return;
    if (lastChecked.current === `${preset.id}\n${apiKey.trim()}`) return;
    const timer = setTimeout(() => void check(), CHECK_DELAY_MS);
    return () => clearTimeout(timer);
    // check reads the current state; the key, the provider and the step are what decide when to run it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey, presetId, custom, step, keyReady, needsFields]);

  const finish = async (): Promise<void> => {
    if (discovery === null || picked.length === 0) return;
    const price = custom ? priceFromInputs(advanced.promptPrice, advanced.completionPrice) : ({ ok: true } as const);
    const request = custom ? paramsFromDraft(advanced.params) : ({ ok: true } as const);
    if (!price.ok) return setError({ text: price.message, canTypeModel: false, aboutKey: false });
    if (!request.ok) return setError({ text: t`Temperature must be a number from 0 to 2.`, canTypeModel: false, aboutKey: false });
    setStep('saving');
    setError(null);
    try {
      const { view, note } = await providers.finishSetup(discovery.draftId, picked, {
        ...(price.price === undefined ? {} : { pricePer1k: price.price }),
        ...(request.params === undefined ? {} : { params: request.params }),
        ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
      });
      setDiscovery(null);
      setDone({ name: view.name, models: modelsOf(view), ...(note === undefined ? {} : { note }) });
      setStep('done');
      onDone(view, note);
    } catch (failure) {
      setError({ text: failure instanceof Error ? failure.message : String(failure), canTypeModel: false, aboutKey: false });
      setStep('models');
    }
  };

  const submitTypedModel = async (): Promise<void> => {
    if (preset === undefined || typedModel.trim() === '') return;
    const price = priceFromInputs(advanced.promptPrice, advanced.completionPrice);
    const request = paramsFromDraft(advanced.params);
    if (!price.ok) return setError({ text: price.message, canTypeModel: true, aboutKey: false });
    if (!request.ok) return setError({ text: t`Temperature must be a number from 0 to 2.`, canTypeModel: true, aboutKey: false });
    setStep('saving');
    try {
      const outcome = await providers.addProfile({
        name: providers.freeName(preset.name),
        kind: 'endpoint',
        preset: preset.id,
        baseUrl: address.trim(),
        apiKey: apiKey.trim(),
        defaultModel: typedModel.trim(),
        ...(headersOf(advanced) === undefined ? {} : { customHeaders: headersOf(advanced) }),
        ...(price.price === undefined ? {} : { pricePer1k: price.price }),
        ...(request.params === undefined ? {} : { params: request.params }),
        ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
      });
      const { note } = await providers.activate(outcome.view.id);
      setDone({ name: outcome.view.name, models: [outcome.view.defaultModel], ...(note === undefined ? {} : { note }) });
      setStep('done');
      onDone(providers.get(outcome.view.id) ?? outcome.view, note);
    } catch (failure) {
      setError({ text: failure instanceof Error ? failure.message : String(failure), canTypeModel: true, aboutKey: false });
      setStep('form');
    }
  };

  const back = (): void => {
    run.current += 1;
    if (discovery !== null) void providers.cancelSetup(discovery.draftId);
    setDiscovery(null);
    setError(null);
    setStep('form');
  };

  const reset = (): void => {
    setApiKey('');
    setChosen(null);
    setPicking(false);
    setFields({});
    setAdvanced(BLANK_ADVANCED);
    setTypedModel('');
    setAddress('');
    setCustomKind('generic');
    setCustom(false);
    setDone(null);
    setError(null);
    lastChecked.current = '';
    setStep('form');
  };

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (ime.takesSubmit()) return;
    if (step === 'form') void check();
  };

  return {
    heading, keyField,
    custom, setCustom, apiKey, setApiKey, chosen, setChosen, picking, setPicking, fields, setFields,
    customKind, setCustomKind, address, setAddress, advanced, setAdvanced, typedModel, setTypedModel,
    step, error, discovery, picked, setPicked, pickedCount, done, native, ime,
    detection, preset, keyReady, needsFields, isLocal, canCheck, checking: step === 'checking' || step === 'saving',
    invalidate, check, finish, submitTypedModel, back, reset, submit,
  };
}

/** The setup's view-model, as the form step renders it. */
export type ProviderSetupView = ReturnType<typeof useProviderSetup>;
