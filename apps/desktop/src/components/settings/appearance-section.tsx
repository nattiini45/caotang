/**
 * Owns the Settings Appearance section: the theme radios, the desktop tray choice, the Classic
 * and Modern interface radios with their fallback and retry, the Modern preferences and lazily
 * loaded wallpaper, and the interface language picker with its completion figures. Settings.tsx
 * renders it for its section; the wallpaper stays behind its own lazy import.
 */
/* lingui-set comment="Interpolated values: DEBOUNCE_MAX_MS, DEBOUNCE_MIN_MS, DEMO_PROFILE_NAME, checkpointCap, checkpointDays, completion, entryCount, error, field, keptCount, keptDocuments, max, min, model, note, number, problem, product, profile, prompt, provider, requestsTotal, role, size" */

import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { Checkbox } from '@ui-sdk/react/checkbox';

import { applyInterface, interfaceStatus, rememberInterface, subscribeInterface, type Interface } from '../../app/interface.js';
import { currentWindows, setWindows, subscribeWindows } from '../../app/windows-preference.js';
import { readModernPreferences, setModernPreference, type ModernPreferences } from '../../app/modern-preferences.js';
import { canSetCloseToTray } from '../../app/native-os.js';
import { openLink } from '../../app/open-external.js';
import { inMobileApp } from '../../mobile/host.js';
import { activeTheme, applyTheme, rememberTheme, type Theme } from '../../app/theme.js';
import type { AppServices } from '../../app/services.js';
import { developerLanguageExposure, languageRevision, subscribeLanguage, switchInterfaceLanguage } from '../../i18n/language.js';
import { sameLanguageSetting } from '../../i18n/catalogues.js';
import { useFormat } from '../../i18n/use-format.js';
import { readListedLanguages, recordListedLanguages } from '../../i18n/listed-languages.js';
import { activeTag } from '../../i18n/runtime.js';
import { guideHref } from '../../i18n/guide-links.js';
import { languageChoices, type InterfaceLanguageStats } from '../../i18n/picker.js';
import languageStats from 'virtual:caotang/i18n-stats';
import { FormMessage } from './form-message.js';

// Modern's wallpaper choice names the wallpaper assets, so it loads only while Modern is chosen (modern-interface.md §5.3).
const WallpaperSettings = lazy(() => import('../WallpaperSettings.js').then((module) => ({ default: module.WallpaperSettings })));

export function AppearanceSection({ services }: { readonly services: AppServices }): ReactNode {
  // A completion percentage follows the interface language while this section stays mounted.
  const format = useFormat();
  const [theme, setTheme] = useState<Theme>(() => activeTheme());
  const chooseTheme = (next: Theme): void => {
    applyTheme(next);
    rememberTheme(next);
    setTheme(next);
  };

  // The stored preference, the catalogue revision (a switch changes the native name of System), and the
  // status line a switch leaves behind. The radio inputs stay mounted across all three, so focus does not
  // move from the row the writer picked.
  const settings = useSyncExternalStore(services.settings.subscribe, services.settings.current);
  const [trayError, setTrayError] = useState<string | null>(null);
  const [trayChoice, setTrayChoice] = useState<boolean | null>(null);
  const trayWrite = useRef(0);
  const revision = useSyncExternalStore(subscribeLanguage, languageRevision);
  const [status, setStatus] = useState<
    | { readonly kind: 'idle' }
    | { readonly kind: 'loading' }
    | { readonly kind: 'notice'; readonly tone: 'info' | 'error'; readonly message: string }
  >({ kind: 'idle' });
  const choices = useMemo(
    () =>
      languageChoices({
        setting: settings.interfaceLanguage,
        navigatorLanguages: typeof navigator === 'undefined' ? [] : navigator.languages,
        stats: languageStats as InterfaceLanguageStats,
        exposeDeveloperLanguages: developerLanguageExposure(),
        previouslyListed: readListedLanguages(),
      }),
    [settings.interfaceLanguage, revision],
  );
  useEffect(() => {
    recordListedLanguages(choices.filter((choice) => !choice.pseudo && choice.setting !== 'system').map((choice) => choice.tag));
  }, [choices]);
  // A stored tag this build does not ship falls back to English at start-up; the System row then shows
  // the effective choice instead of leaving every row unticked.
  const selected = choices.some((choice) => sameLanguageSetting(choice.setting, settings.interfaceLanguage))
    ? settings.interfaceLanguage
    : 'system';

  const chooseLanguage = (setting: string): void => {
    setStatus({ kind: 'loading' });
    void switchInterfaceLanguage(setting, services.settings).then((result) => {
      // A superseded request must not overwrite the newer one's status line.
      if (result.status === 'superseded') return;
      if (result.status === 'switched') {
        setStatus({ kind: 'idle' });
        return;
      }
      setStatus({ kind: 'notice', tone: result.status === 'failed' ? 'error' : 'info', message: result.message });
    });
  };

  const shellStatus = useSyncExternalStore(subscribeInterface, interfaceStatus);
  const shellChoices = useRef<HTMLFieldSetElement>(null);
  const shell = shellStatus.chosen;
  const chooseShell = (next: Interface): void => {
    void applyInterface(next).catch(() => undefined);
    rememberInterface(next);
  };
  // Modern's two switches (modern-interface.md §9.4), shown while Modern is chosen; they apply to Modern only.
  const [modernPrefs, setModernPrefs] = useState<ModernPreferences>(() => readModernPreferences());
  const chooseModernPref = (name: keyof ModernPreferences, on: boolean): void => setModernPrefs(setModernPreference(name, on));
  const windows = useSyncExternalStore(subscribeWindows, currentWindows);
  const guideLink = guideHref(activeTag(), 'settings');
  /** The guide link's own answer, kept apart from the language switch's status and named by the address it belongs to. */
  const [guideRefusal, setGuideRefusal] = useState<{ readonly href: string; readonly refused: boolean } | null>(null);
  const guideGeneration = useRef(0);
  /** In the Android app the guide opens in the platform's browser; the WebView never navigates to it. */
  const openGuide = (event: MouseEvent<HTMLAnchorElement>, href: string): void => {
    if (!inMobileApp()) return;
    event.preventDefault();
    const generation = ++guideGeneration.current;
    // A retry starts clean, and the language switch's own status line is never replaced by a link's answer.
    setGuideRefusal(null);
    void openLink(href).then((outcome) => {
      if (generation === guideGeneration.current) setGuideRefusal({ href, refused: outcome === 'refused' });
    });
  };
  return (
    <section className="settings-section" aria-labelledby="settings-appearance">
      <h3 id="settings-appearance">
        <Trans>Appearance</Trans>
      </h3>
      <fieldset className="settings-radios">
        <legend>
          <Trans>Theme</Trans>
        </legend>
        <label className="check">
          <input type="radio" name="theme" checked={theme === 'light'} onChange={() => chooseTheme('light')} /> <Trans>Light</Trans>
        </label>
        <label className="check">
          <input type="radio" name="theme" checked={theme === 'dark'} onChange={() => chooseTheme('dark')} /> <Trans>Dark</Trans>
        </label>
      </fieldset>
      <p className="muted">
        <Trans>The choice is kept in this browser. Until you choose, the page follows the system.</Trans>
      </p>
      {canSetCloseToTray() ? (
        <fieldset className="settings-radios settings-tray">
          <legend><Trans>Desktop window</Trans></legend>
          <Checkbox className="settings-tray-choice" checked={trayChoice ?? settings.closeToTray} aria-describedby="close-to-tray-help"
            onCheckedChange={(value) => {
              const version = ++trayWrite.current;
              const closeToTray = value === true;
              setTrayChoice(closeToTray);
              setTrayError(null);
              void services.settings.update({ closeToTray }, { publishAfterSave: true }).then((error) => {
                if (version !== trayWrite.current) return;
                setTrayChoice(null);
                setTrayError(error);
              });
            }}
          >
            <span className="settings-tray-mark" aria-hidden="true" />
            <Trans>Keep Caotang in the system tray when I close the window</Trans>
          </Checkbox>
          <p className="muted" id="close-to-tray-help"><Trans>Closing the window quits Caotang unless you turn this on. If the system tray is available, scheduled tasks can still run there.</Trans></p>
          <FormMessage message={trayError === null ? null : { text: trayError, tone: 'error' }} />
        </fieldset>
      ) : null}
      <fieldset ref={shellChoices} className="settings-radios" data-state={shellStatus.kind} data-testid="interface-choice">
        <legend>{t`Interface`}</legend>
        <label className="check">
          <input type="radio" name="shell" checked={shell === 'classic'} onChange={() => chooseShell('classic')} /> <Trans>Classic</Trans>
        </label>
        <label className="check">
          <input type="radio" name="shell" checked={shell === 'modern'} onChange={() => chooseShell('modern')} />{' '}
          {t`Modern`}
        </label>
      </fieldset>
      {shellStatus.kind === 'loading' ? <p role="status">{t`Loading the interface…`}</p> : null}
      {shellStatus.kind === 'failed' ? (
        <div>
          <p className="form-message is-error" role="alert">
            {shell === 'modern'
              ? t`Modern could not load. The current interface is still in use. Try again or choose Classic.`
              : t`Classic could not finish loading. Try again.`}
          </p>
          <button type="button" className="button" onClick={() => {
            shellChoices.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
            chooseShell(shell);
          }}>{t`Try again`}</button>
        </div>
      ) : null}
      <p className="muted">
        {t`Classic is the interface Caotang has had so far. Modern shows the page and a few controls, and brings the rest in when you ask for it. New writers start in Modern; if you used Caotang before, it stays Classic until you choose. The choice is kept in this browser and applies at once.`}
      </p>
      {shell === 'modern' ? (
        <fieldset className="settings-radios" data-testid="modern-preferences">
          <legend>{t`Modern interface`}</legend>
          <label className="check">
            <input
              type="checkbox"
              checked={modernPrefs.reduceTransparency}
              onChange={(event) => chooseModernPref('reduceTransparency', event.currentTarget.checked)}
            />{' '}
            {t`Reduce transparency`}
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={modernPrefs.reduceMotion}
              onChange={(event) => chooseModernPref('reduceMotion', event.currentTarget.checked)}
            />{' '}
            {t`Reduce motion`}
          </label>
          <label className="check">
            <input type="checkbox" checked={windows} data-testid="modern-windows" onChange={(event) => setWindows(event.currentTarget.checked)} />{' '}
            {t`Windows`}
          </label>
          <p className="muted">
            {t`These apply to the Modern interface: glass becomes solid, and nothing slides or grows. Your system’s own settings for transparency and motion are always followed as well.`}
          </p>
          <p className="muted">
            {t`Windows puts the studio in windows with a taskbar. It needs a window at least 960 pixels wide.`}
          </p>
        </fieldset>
      ) : null}
      {shell === 'modern' ? <Suspense fallback={null}><WallpaperSettings /></Suspense> : null}

      <fieldset className="settings-radios" data-testid="interface-language">
        <legend>{t`Interface language`}</legend>
        {choices.map((choice) => (
          <label className="check" key={choice.setting}>
            <input
              type="radio"
              name="interface-language"
              value={choice.setting}
              checked={sameLanguageSetting(selected, choice.setting)}
              onChange={() => chooseLanguage(choice.setting)}
            />
            {choice.setting === 'system' ? (
              <>
                {t`Follow the system`} — {choice.nativeName}
              </>
            ) : (
              choice.nativeName
            )}
            {choice.completion === null ? null : (
              <span className="muted">
                {' '}
                {format.number(choice.completion / 100, { style: 'percent', maximumFractionDigits: 1 })}
              </span>
            )}
            {choice.preview ? <span className="muted">{` — ${t`Preview, partly English`}`}</span> : null}
            {choice.tag === 'de' ? <span className="muted">{` — ${t`Machine-assisted translation; not reviewed by a native speaker`}`}</span> : null}
          </label>
        ))}
      </fieldset>
      <p className="muted">
        {t`The interface language changes straight away. The manuscript stays in its own language.`}
      </p>
      <p className="muted">
        <a href={guideLink} target="_blank" rel="noopener noreferrer" onClick={(event) => openGuide(event, guideLink)}>
          <Trans>Read the user guide</Trans>
        </a>
      </p>
      {guideRefusal?.refused === true && guideRefusal.href === guideLink ? (
        <p className="form-message is-error" role="alert">{t`Caotang could not open that address.`}</p>
      ) : null}
      {status.kind === 'loading' ? <p role="status">{t`Changing the interface language…`}</p> : null}
      {status.kind === 'notice' ? (
        <p className={`form-message is-${status.tone}`} role={status.tone === 'error' ? 'alert' : 'status'}>
          {status.message}
        </p>
      ) : null}
    </section>
  );
}
