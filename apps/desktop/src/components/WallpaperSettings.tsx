import { useId, useState, useSyncExternalStore, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Button } from '@ui-sdk/react/button';
import { FileInput, FileInputTrigger } from '@ui-sdk/react/file-input';
import { Radio, RadioGroup } from '@ui-sdk/react/radio';

import harbourLight from './shell/modern/wallpapers/harbour-light.svg?url';
import harbourDark from './shell/modern/wallpapers/harbour-dark.svg?url';
import mountainsLight from './shell/modern/wallpapers/mountains-light.svg?url';
import mountainsDark from './shell/modern/wallpapers/mountains-dark.svg?url';
import dunesLight from './shell/modern/wallpapers/dunes-light.svg?url';
import dunesDark from './shell/modern/wallpapers/dunes-dark.svg?url';
import lakeLight from './shell/modern/wallpapers/lake-light.svg?url';
import lakeDark from './shell/modern/wallpapers/lake-dark.svg?url';
import meadowLight from './shell/modern/wallpapers/meadow-light.svg?url';
import meadowDark from './shell/modern/wallpapers/meadow-dark.svg?url';
import tideLight from './shell/modern/wallpapers/tide-light.svg?url';
import tideDark from './shell/modern/wallpapers/tide-dark.svg?url';
import { activeTheme } from '../app/theme.js';
import { currentWallpaper, setWallpaper, shownWallpaper, subscribeWallpaper, type BuiltInWallpaper } from '../app/wallpaper.js';
import { denser } from '../app/wallpaper-glass.js';

const PREVIEWS: Readonly<Record<BuiltInWallpaper, { readonly light: string; readonly dark: string }>> = {
  harbour: { light: harbourLight, dark: harbourDark },
  mountains: { light: mountainsLight, dark: mountainsDark },
  dunes: { light: dunesLight, dark: dunesDark },
  lake: { light: lakeLight, dark: lakeDark },
  meadow: { light: meadowLight, dark: meadowDark },
  tide: { light: tideLight, dark: tideDark },
};

function wallpaperName(id: BuiltInWallpaper | 'picture'): string {
  switch (id) {
    case 'harbour':
      return t`Harbour`;
    case 'mountains':
      return t`Mountains`;
    case 'dunes':
      return t`Dunes`;
    case 'lake':
      return t`Lake`;
    case 'meadow':
      return t`Meadow`;
    case 'tide':
      return t`Tide`;
    case 'picture':
      return t`My picture`;
  }
}

type Notice = { readonly text: string; readonly tone: 'info' | 'error' } | null;

/** Settings › Appearance › Wallpaper (modern-interface.md §5.3): the built-ins, and a picture of the writer's own. */
export function WallpaperSettings(): ReactNode {
  const choice = useSyncExternalStore(subscribeWallpaper, currentWallpaper);
  const shown = shownWallpaper(choice);
  const scheme = activeTheme();
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const heading = useId();
  const help = useId();

  const choose = (value: BuiltInWallpaper | 'picture'): void => {
    setNotice(null);
    if (value === 'picture') {
      if (choice.picture === null) return;
      setWallpaper({ builtIn: choice.builtIn, picture: { ...choice.picture, shown: true } });
      return;
    }
    setWallpaper({ builtIn: value, picture: choice.picture === null ? null : { ...choice.picture, shown: false } });
  };

  const takePicture = (file: File): void => {
    setBusy(true);
    setNotice(null);
    void import('../app/wallpaper-picture.js')
      .then((picture) => picture.choosePicture(file))
      .then((result) => {
        if (result.kind === 'kept' || result.kind === 'superseded') setNotice(null);
        else if (result.kind === 'shown') {
          setNotice(denser(result.glass[scheme], scheme) ? { text: t`Your picture is the wallpaper. Glass over it is made as dense as the text needs to stay readable.`, tone: 'info' } : null);
        } else if (result.kind === 'too-large') setNotice({ text: t`That file is over 40 MB. Choose a smaller picture.`, tone: 'error' });
        else if (result.kind === 'not-a-picture') setNotice({ text: t`That file could not be read as a picture. Choose a JPEG, PNG, WebP, AVIF or GIF file.`, tone: 'error' });
        else setNotice({ text: t`This browser could not keep the picture. Check that site data is allowed, then try again.`, tone: 'error' });
      })
      .catch(() => setNotice({ text: t`The picture could not be loaded. Try again.`, tone: 'error' }))
      .finally(() => setBusy(false));
  };

  const remove = (): void => {
    setNotice(null);
    void import('../app/wallpaper-picture.js').then((picture) => picture.removePicture()).catch(() => undefined);
  };

  const options: readonly (BuiltInWallpaper | 'picture')[] = [...(Object.keys(PREVIEWS) as BuiltInWallpaper[]), ...(choice.picture === null ? [] : ['picture' as const])];
  return (
    <section className="settings-wallpaper" data-testid="wallpaper-choice" aria-labelledby={heading}>
      <h4 id={heading}>{t`Wallpaper`}</h4>
      <RadioGroup<BuiltInWallpaper | 'picture'> className="settings-wallpaper-options" aria-labelledby={heading} aria-describedby={help} value={shown} onValueChange={(value) => { if (value !== null) choose(value); }}>
        {options.map((id) => (
          <Radio key={id} className="settings-wallpaper-option" value={id} data-wallpaper-option={id}>
            {id === 'picture' ? (
              <span className="settings-wallpaper-preview is-picture" aria-hidden="true" />
            ) : (
              <img className="settings-wallpaper-preview" src={PREVIEWS[id][scheme]} alt="" width={96} height={60} loading="lazy" decoding="async" />
            )}
            <span className="settings-wallpaper-name">{wallpaperName(id)}</span>
          </Radio>
        ))}
      </RadioGroup>
      <div className="settings-wallpaper-actions">
        <FileInput accept="image/jpeg,image/png,image/webp,image/avif,image/gif" disabled={busy} value={[]} onValueChange={(files, details) => {
          details.cancel();
          const [file] = files;
          if (file !== undefined) takePicture(file);
        }}>
          <FileInputTrigger className="button">{choice.picture === null ? t`Use my own picture…` : t`Use another picture…`}</FileInputTrigger>
        </FileInput>
        {choice.picture === null ? null : (
          <Button className="button" onClick={remove}>{t`Remove my picture`}</Button>
        )}
      </div>
      <p className={notice === null ? 'form-message' : `form-message is-${notice.tone}`} role={notice?.tone === 'error' ? 'alert' : 'status'}>
        {notice?.text}
      </p>
      <p className="muted" id={help}>
        {t`Each wallpaper has a light and a dark version that follow the theme. Your own picture stays in this browser, never in a project or an export, and is made smaller on the way in. Glass over it gets denser by itself wherever text would be hard to read.`}
      </p>
    </section>
  );
}
