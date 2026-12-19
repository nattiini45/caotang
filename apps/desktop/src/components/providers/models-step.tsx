/**
 * The models step of a provider setup (ProviderSetup.tsx): the key was accepted, and the writer picks the models the new profile
 * offers. The first picked model is where a new conversation starts; a failure to save is shown beside the picker.
 */
import { isolate } from '@caotang/i18n';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import type { RefObject, ReactNode } from 'react';
import { Button } from '@ui-sdk/react/button';

import type { SetupDiscovery } from '../../app/provider-setup.js';
import type { SetupFailureText } from '../../app/provider-setup-model.js';
import { ModelList } from '../ProviderFormParts.js';

/* lingui-set comment="Interpolated values: model, name, provider, total" */

export function ModelsStep({
  discovery,
  picked,
  onPick,
  step,
  error,
  heading,
  onFinish,
  onBack,
  onClose,
}: {
  discovery: SetupDiscovery;
  picked: readonly string[];
  onPick: (models: readonly string[]) => void;
  step: 'models' | 'saving';
  error: SetupFailureText | null;
  heading: RefObject<HTMLHeadingElement | null>;
  onFinish: () => Promise<void>;
  onBack: () => void;
  onClose: () => void;
}): ReactNode {
  const acceptedBy = isolate(discovery.preset.name);
  const pickedCount = picked.length;
  return (
    <section className="provider-setup profile-form is-wide" aria-labelledby="provider-setup-title">
      <h4 id="provider-setup-title" ref={heading} tabIndex={-1}>
        <Trans>Choose the models</Trans>
      </h4>
      <p className="provider-accepted" role="status">
        {step === 'saving' ? <Trans>Setting up…</Trans> : <Trans>{acceptedBy} accepted the key.</Trans>}
      </p>
      {discovery.source === 'table' ? (
        <p className="field-help"><Trans>This provider documents no model list, so these are the models Caotang knows for it.</Trans></p>
      ) : null}
      <p className="field-help">
        <Trans>Pick every model you want to use with this key. They all share it, and each one appears in the chat window’s picker. The first one you pick is where a new conversation starts.</Trans>
      </p>
      <ModelList models={discovery.models} value={picked} disabled={step === 'saving'} label={t`Models you can use with ${{ provider: discovery.preset.name }}`} onChange={onPick} />
      {error === null ? null : <p className="form-message is-error" role="alert">{error.text}</p>}
      <div className="profile-form-actions">
        <Button className="button is-primary" disabled={step === 'saving' || picked.length === 0} onClick={() => void onFinish()}>
          {picked.length <= 1
            ? <Trans>Use this model</Trans>
            : <Trans>Use these {pickedCount} models</Trans>}
        </Button>
        <Button className="button is-quiet" disabled={step === 'saving'} onClick={onBack}><Trans>Use a different key</Trans></Button>
        <Button className="button is-quiet" disabled={step === 'saving'} onClick={onClose}><Trans>Cancel</Trans></Button>
      </div>
    </section>
  );
}
