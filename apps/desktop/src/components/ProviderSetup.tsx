/**
 * Adding a provider: paste a key, see the models it can write with, press one (provider-gateway §2, "Adding a provider").
 * Everything else — the model's limits, how many requests run at once, prompt caching — is the gateway's to settle, so no field
 * asks for it. A custom OpenAI-compatible endpoint is the one secondary path, and it has the only "Advanced" disclosure.
 *
 * This file is the composition: `use-provider-setup.ts` owns the state and the probe and save steps, and the three views render
 * it — the key form (`providers/key-form.tsx`), the models step (`providers/models-step.tsx`) and the done step
 * (`providers/done-step.tsx`).
 */
/* lingui-set comment="Interpolated values: model, name, provider, total" */

import type { ReactNode } from 'react';

import { DoneStep } from './providers/done-step.js';
import { KeyForm } from './providers/key-form.js';
import { ModelsStep } from './providers/models-step.js';
import { useProviderSetup, type ProviderSetupProps } from './providers/use-provider-setup.js';
import './provider-setup.css';

export type { ProviderSetupProps } from './providers/use-provider-setup.js';

export function ProviderSetup(props: ProviderSetupProps): ReactNode {
  const setup = useProviderSetup(props);
  if (setup.step === 'done' && setup.done !== null) {
    return <DoneStep done={setup.done} heading={setup.heading} onClose={props.onClose} onReset={setup.reset} />;
  }
  if ((setup.step === 'models' || setup.step === 'saving') && setup.discovery !== null) {
    return (
      <ModelsStep
        discovery={setup.discovery}
        picked={setup.picked}
        onPick={setup.setPicked}
        step={setup.step}
        error={setup.error}
        heading={setup.heading}
        onFinish={setup.finish}
        onBack={setup.back}
        onClose={props.onClose}
      />
    );
  }
  return <KeyForm setup={setup} onClose={props.onClose} />;
}
