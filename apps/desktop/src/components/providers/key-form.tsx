/**
 * The key form of a provider setup (ProviderSetup.tsx): paste a key and Caotang recognises the provider from its format, or
 * take the Custom endpoint path. It renders the setup hook's state: the custom endpoint fields, the key field, the provider
 * chooser, a preset's own fields, any failure, the advanced overrides and the check/cancel actions.
 */
import { isolate } from '@caotang/i18n';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Button } from '@ui-sdk/react/button';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import { Field, FieldDescription, FieldError, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { Listbox, ListboxItem } from '@ui-sdk/react/listbox';
import { PasswordInput, PasswordInputControl, PasswordInputToggle } from '@ui-sdk/react/password-input';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from '@ui-sdk/react/segmented-control';
import { isLocalBase, presetFor, type PresetDef } from '@caotang/gateway';

import { openLink } from '../../app/open-external.js';
import { inMobileApp } from '../../mobile/host.js';
import { AdvancedOverrides } from '../ProviderFormParts.js';
import type { ProviderSetupView } from './use-provider-setup.js';
import { CUSTOM_KINDS, HOSTED } from './setup-config.js';

/* lingui-set comment="Interpolated values: model, name, provider, total" */

export function KeyForm({ setup, onClose }: { setup: ProviderSetupView; onClose: () => void }): ReactNode {
  useLingui();
  const {
    heading, keyField, custom, setCustom, apiKey, setApiKey, chosen, setChosen, picking, setPicking,
    fields, setFields, customKind, setCustomKind, address, setAddress, advanced, setAdvanced,
    typedModel, setTypedModel, error, native, ime, detection, preset, keyReady, needsFields,
    isLocal, canCheck, checking, invalidate, submitTypedModel, submit,
  } = setup;
  const candidates = detection.candidates.map((id) => presetFor(id)).filter((entry): entry is PresetDef => entry !== undefined);
  const rest = HOSTED.filter((entry) => !candidates.includes(entry));
  const showProviders = !custom && keyReady && (detection.preset === undefined || picking);
  const provider = preset === undefined ? undefined : isolate(preset.name);
  const detectedName = preset?.name ?? '';
  const docsUrl = preset?.docsUrl;
  // The refusal belongs to the link that was clicked: every control that moves the form on to another endpoint clears it,
  // and an answer that arrives after that move is not shown beside something it does not describe.
  const [linkRefused, setLinkRefused] = useState(false);
  const linkGeneration = useRef(0);
  const clearRefusal = (): void => {
    linkGeneration.current += 1;
    setLinkRefused(false);
  };
  /** In the Android app the documentation opens in the platform's browser; the WebView never navigates to it. */
  const followDocs = (event: MouseEvent<HTMLAnchorElement>, href: string): void => {
    if (!inMobileApp()) return;
    event.preventDefault();
    const generation = ++linkGeneration.current;
    void openLink(href).then((outcome) => {
      if (generation === linkGeneration.current) setLinkRefused(outcome === 'refused');
    });
  };

  return (
    <form className="provider-setup profile-form" aria-labelledby="provider-setup-title" onKeyDown={ime.noteKey} onSubmit={submit}>
      <h4 id="provider-setup-title" ref={heading} tabIndex={-1}>
        {custom ? <Trans>Custom endpoint</Trans> : <Trans>Add a provider</Trans>}
      </h4>

      {custom ? (
        <>
          <Field className="field">
            <FieldLabel><Trans>Endpoint type</Trans></FieldLabel>
            <SegmentedControl
              value={customKind}
              onValueChange={(kind) => {
                if (typeof kind !== 'string') return;
                const next = presetFor(kind);
                clearRefusal();
                setCustomKind(kind);
                setAddress(next?.local === undefined ? '' : next.baseUrl);
                invalidate();
              }}
            >
              <SegmentedControlIndicator />
              {CUSTOM_KINDS.map((id) => (
                <SegmentedControlItem key={id} value={id}>{id === 'generic' ? t`Custom URL` : (presetFor(id)?.name ?? id)}</SegmentedControlItem>
              ))}
            </SegmentedControl>
          </Field>
          <Field className="field">
            <FieldLabel>{isLocal ? <Trans>Server address (on this computer, ending in /v1)</Trans> : <Trans>Endpoint (the base URL, ending in /v1)</Trans>}</FieldLabel>
            <Input type="url" inputMode="url" autoComplete="off" spellCheck={false} placeholder={preset?.local === undefined ? 'https://openrouter.ai/api/v1' : preset.baseUrl} value={address} onValueChange={(value) => { setAddress(value); invalidate(); }} />
          </Field>
          {preset?.local === undefined ? null : (
            <>
              <p className="field-help">
                {preset.local.setup}{' '}
                {docsUrl === undefined ? null : (
                  <a href={docsUrl} target="_blank" rel="noopener noreferrer" onClick={(event) => followDocs(event, docsUrl)}>
                    {t`${{ product: preset.local.product }} documentation`}
                  </a>
                )}
              </p>
              {linkRefused ? <p className="form-message is-error" role="alert">{t`Caotang could not open that address.`}</p> : null}
              {native ? null : (
                <p className="field-help">
                  <Trans>
                    The first time, Chrome and Edge ask whether this site may connect to apps on your device. Choose Allow; if you decline,
                    requests are blocked until you allow them in the site settings. Safari is unverified.
                  </Trans>
                </p>
              )}
              {isLocalBase(address) ? <p className="field-help"><Trans>Your text stays on this computer.</Trans></p> : null}
            </>
          )}
        </>
      ) : null}

      <Field className="field" invalid={error?.aboutKey === true || undefined}>
        <FieldLabel>{custom ? <Trans>API key (optional — only if the endpoint needs one)</Trans> : <Trans>API key</Trans>}</FieldLabel>
        <PasswordInput
          value={apiKey}
          autoComplete="off"
          onValueChange={(value) => {
            setApiKey(value);
            setChosen(null);
            setPicking(false);
            invalidate();
          }}
        >
          <PasswordInputControl ref={keyField} placeholder={custom ? undefined : t`Paste your API key`} spellCheck={false} autoCapitalize="off" />
          <PasswordInputToggle aria-label={t`Show the key`}>{(state) => (state.visible ? <Trans>Hide</Trans> : <Trans>Show</Trans>)}</PasswordInputToggle>
        </PasswordInput>
        {custom || apiKey !== '' ? null : (
          <FieldDescription><Trans>Caotang recognises the provider from the key. The key is encrypted in this browser and never written into a project.</Trans></FieldDescription>
        )}
        {error?.aboutKey === true ? <FieldError match>{error.text}</FieldError> : null}
      </Field>

      {!custom && keyReady && detection.preset !== undefined && !picking && preset !== undefined ? (
        <p className="provider-detected" role="status">
          <span><Trans>Looks like a key from <bdi>{detectedName}</bdi>.</Trans></span>
          <Button className="button is-quiet" onClick={() => setPicking(true)}><Trans>Not right? Choose a provider</Trans></Button>
        </p>
      ) : null}

      {showProviders ? (
        <>
        <Field className="field">
          <FieldLabel><Trans>Which provider is this key from?</Trans></FieldLabel>
          <RadioGroup value={chosen ?? ''} onValueChange={(next) => { if (typeof next === 'string' && next !== '') { setChosen(next); invalidate(); } }}>
            {candidates.map((entry) => (
              <label data-slot="label" key={entry.id}>
                <Radio value={entry.id}><RadioIndicator /></Radio>
                {entry.name}
              </label>
            ))}
          </RadioGroup>
        </Field>
          <Collapsible className="more-providers">
            <CollapsibleTrigger className="button is-quiet"><Trans>More providers</Trans></CollapsibleTrigger>
            <CollapsiblePanel>
              <Listbox aria-label={t`More providers`} activation="manual" value={rest.some((entry) => entry.id === chosen) ? chosen : null} onValueChange={(next) => { if (typeof next === 'string') { setChosen(next); invalidate(); } }}>
                {rest.map((entry) => (
                  <ListboxItem key={entry.id} value={entry.id}>
                    {/* "Desktop app or hosted only" is a browser's answer; the desktop app makes the call itself, so it does not say it here. */}
                    {entry.cors === 'blocked' && !native ? t`${{ provider: entry.name }} — Desktop app or hosted only` : entry.name}
                  </ListboxItem>
                ))}
              </Listbox>
            </CollapsiblePanel>
          </Collapsible>
        </>
      ) : null}

      {needsFields && preset !== undefined && keyReady ? (
        <div className="preset-fields">
          {preset.fields?.map((field) =>
            field.options === undefined ? (
              <Field className="field" key={field.key}>
                <FieldLabel>{field.required === true ? field.label : t`${{ field: field.label }} (optional)`}</FieldLabel>
                <Input value={fields[field.key] ?? ''} autoComplete="off" spellCheck={false} onValueChange={(value) => { setFields({ ...fields, [field.key]: value }); invalidate(); }} />
              </Field>
            ) : (
              <Field className="field" key={field.key}>
                <FieldLabel>{field.label}</FieldLabel>
                <Listbox aria-label={field.label} activation="manual" value={fields[field.key] ?? field.defaultValue ?? null} onValueChange={(next) => { if (typeof next === 'string') { setFields({ ...fields, [field.key]: next }); invalidate(); } }}>
                  {field.options.map((option) => <ListboxItem key={option.value} value={option.value}>{option.label}</ListboxItem>)}
                </Listbox>
              </Field>
            ),
          )}
        </div>
      ) : null}

      {preset?.cors === 'blocked' && !native ? (
        <p className="field-help"><Trans>Desktop app or hosted only</Trans>{preset.corsNote === undefined ? null : ` — ${preset.corsNote}`}</p>
      ) : null}

      {checking ? (
        <p className="provider-checking" role="status">
          {provider === undefined ? <Trans>Checking the key…</Trans> : <Trans>Checking the key with {provider}…</Trans>}
        </p>
      ) : null}

      {error !== null && error.aboutKey !== true ? (
        <p className="form-message is-error" role="alert">
          {error.text}
          {error.detail === undefined ? null : <><br /><strong>{error.detail.label}</strong> <bdi>{error.detail.text}</bdi></>}
        </p>
      ) : null}

      {custom && error?.canTypeModel === true ? (
        <Field className="field">
          <FieldLabel><Trans>Model name the endpoint expects</Trans></FieldLabel>
          <Input value={typedModel} autoComplete="off" spellCheck={false} placeholder="openai/gpt-4.1-mini" onValueChange={setTypedModel} />
          <Button className="button" disabled={typedModel.trim() === '' || checking} onClick={() => void submitTypedModel()}><Trans>Use this model</Trans></Button>
        </Field>
      ) : null}

      {custom ? (
        <AdvancedOverrides
          draft={advanced}
          onChange={setAdvanced}
          preset={customKind}
          baseUrl={address}
          model={typedModel}
          providerName={preset?.name ?? ''}
          headers={customKind === 'generic'}
        />
      ) : null}

      <div className="profile-form-actions">
        <Button type="submit" className="button is-primary" disabled={checking || !canCheck}>
          {custom ? <Trans>Connect and list models</Trans> : <Trans>Check key</Trans>}
        </Button>
        <Button className="button is-quiet" disabled={checking} onClick={onClose}><Trans>Cancel</Trans></Button>
      </div>

      <p className="provider-secondary">
        {custom ? (
          <Button className="button is-quiet" disabled={checking} onClick={() => { clearRefusal(); setCustom(false); invalidate(); }}><Trans>Back to a key from a provider</Trans></Button>
        ) : (
          <Button className="button is-quiet" disabled={checking} onClick={() => { clearRefusal(); setCustom(true); setCustomKind('generic'); setAddress(''); invalidate(); }}><Trans>Custom endpoint</Trans></Button>
        )}
      </p>
    </form>
  );
}
