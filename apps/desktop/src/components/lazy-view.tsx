/**
 * Views that load when they are first opened, and what the writer sees while they load or when they cannot.
 *
 * `lazyView` is `React.lazy` with a way back from a failed load: a chunk that cannot be fetched (the connection dropped, or the tab
 * is older than the deploy that renamed the file, which a build with no service worker cannot serve) rejects once, and React.lazy
 * remembers the rejection. A failed view is therefore made again, from the same import, the next time it is mounted.
 *
 * `LazyBoundary` is the one place that says it. It shows a status line while the code arrives, and a plain sentence with Try again and
 * Reload when it does not. Chromium keeps a failed import for the life of the page, so Try again can fail the same way there; the
 * second failure says so and makes Reload the main button. It only takes a failed *load*; any other error goes on to the next boundary
 * up (MediaBoundary, for a view that throws while it draws). There is no automatic reload: that would discard the page's state
 * without being asked.
 */
/* lingui-set comment="Interpolated values: subject" */

import { Component, Suspense, createContext, createElement, lazy, useContext, useState, type ComponentType, type LazyExoticComponent, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { messageOf } from '@caotang/ids';

import { EmptyState } from './shared.js';
import { PanelGlyph as Icon } from './panel-glyph.js';
import { panelState } from '../app/panel-state.js';

/** The import of a view's code failed. The view's own errors are not this. */
export class ChunkLoadError extends Error {
  constructor(cause: unknown) {
    super(messageOf(cause));
    this.name = 'ChunkLoadError';
  }
}

/**
 * The stable token an attempt is: each boundary mount and each Try again has its own object. A view rendered for a token is reused
 * whenever that token mounts again, so a boundary that shared a failed load keeps its rejected view.
 */
const NO_ATTEMPT: object = {};
const LazyAttempt = createContext<object>(NO_ATTEMPT);

/**
 * A component that loads `load()` on first render. Render it inside a {@link LazyBoundary}. It takes the props the loaded component takes.
 * A view whose load failed is made again for an unseen attempt, which is what a new boundary mount, Try again and going back to the item
 * all do; a mount under an attempt that has already rendered the rejected view reuses it and throws its error to the boundary, so
 * Firefox and WebKit refusing the request before the view's first paint do not start a new load on every retry of the suspended tree.
 */
export function lazyView<C extends ComponentType<never>>(load: () => Promise<{ readonly default: C }>): C {
  /** The view each attempt first rendered, so a mount under that attempt reuses it, even after it was rejected. */
  const views = new WeakMap<object, LazyExoticComponent<ComponentType<object>>>();
  /** The view new attempts share, and whether that view's load failed. Only one load is in flight at a time. */
  let shared: LazyExoticComponent<ComponentType<object>> | null = null;
  let failed = false;
  const LazyView = (props: object): ReactNode => {
    const attempt = useContext(LazyAttempt);
    const [View] = useState(() => {
      const seen = views.get(attempt);
      if (seen !== undefined) return seen;
      // A new attempt shares the pending or loaded view, and replaces a rejected one from the same import. A mount made by React
      // retrying the suspended tree keeps its token, so it renders the same rejected view, which throws its error to the boundary;
      // Firefox and WebKit report a refused request so soon that without this the retry would start the load again every time and
      // never reach a boundary.
      let view = shared;
      if (view === null || failed) {
        failed = false;
        view = lazy(() => (load() as unknown as Promise<{ readonly default: ComponentType<object> }>).catch((error: unknown) => {
          failed = true;
          throw new ChunkLoadError(error);
        }));
        shared = view;
      }
      views.set(attempt, view);
      return view;
    });
    return createElement(View, props);
  };
  return LazyView as unknown as C;
}

/**
 * {@link lazyView} for a named export. With `ready`, the view also waits for its own catalogue (i18n.md §3.3), so it never draws in
 * English first and then in the writer's language.
 */
export function lazyNamed<M extends Record<K, ComponentType<never>>, K extends keyof M>(
  load: () => Promise<M>,
  name: K,
  ready?: (module: M) => Promise<unknown>,
): M[K] {
  return lazyView(async () => {
    const module = await load();
    if (ready !== undefined) await ready(module);
    return { default: module[name] };
  });
}

export interface LazyBoundaryProps {
  /** What is loading, in the words a sentence about it uses. Null leaves recovery to a primary boundary. */
  readonly label: string | null;
  /**
   * `pane` fills the place the view goes. `toast` is the status line at the bottom, for a dialog that opens over the page. `notice` is
   * a notice row that often has nothing to say: it shows nothing while it loads, so the page under it does not move when it turns out
   * empty, and a failed load is the status line.
   */
  readonly variant?: 'pane' | 'toast' | 'notice';
  /** For a `toast`: closes the thing that was being opened, so a failed load leaves nothing behind. */
  readonly onDismiss?: () => void;
  /** Called when the view's code could not be loaded, for a parent that was waiting for the view to draw. */
  readonly onFailed?: () => void;
  readonly children?: ReactNode;
}

interface LazyBoundaryState {
  readonly error: unknown;
  /** How many times Try again has been pressed. */
  readonly tries: number;
}

const NO_ERROR: unique symbol = Symbol('no error');

export class LazyBoundary extends Component<LazyBoundaryProps, LazyBoundaryState> {
  override state: LazyBoundaryState = { error: NO_ERROR, tries: 0 };

  /** This mount's token for its lazy views; Try again takes another, so a failed view is made again. */
  private attempt: object = {};

  static getDerivedStateFromError(error: unknown): Pick<LazyBoundaryState, 'error'> {
    return { error };
  }

  override componentDidCatch(error: unknown): void {
    if (!(error instanceof ChunkLoadError)) return;
    this.props.onFailed?.();
  }

  override render(): ReactNode {
    const { label, variant = 'pane', onDismiss, children } = this.props;
    const { error, tries } = this.state;
    if (error === NO_ERROR) {
      return (
        <LazyAttempt.Provider value={this.attempt}>
          <Suspense fallback={label === null || variant === 'notice' ? null : <LoadingLine label={label} variant={variant} />}>{children}</Suspense>
        </LazyAttempt.Provider>
      );
    }
    // Not a failed load: this boundary has nothing to say about it, so it goes to the next one.
    if (!(error instanceof ChunkLoadError)) throw error;
    if (label === null) return null;
    // Some browsers keep a failed import for the life of the page, so a second failure sends the writer to Reload, which always fetches fresh.
    const retried = tries > 0;
    const actions = (
      <>
        <button type="button" className="button" onClick={this.tryAgain}>
          <Trans>Try again</Trans>
        </button>
        <button type="button" className={retried ? 'button is-primary' : 'button'} onClick={reloadPage}>
          <Trans>Reload</Trans>
        </button>
        {onDismiss === undefined ? null : (
          <button type="button" className="button is-quiet" onClick={onDismiss}>
            <Trans>Close</Trans>
          </button>
        )}
      </>
    );
    const subject = capitalised(label);
    const title = retried ? t`${{ subject }} still could not be loaded` : t`${{ subject }} could not be loaded`;
    const reason = retried ? t`Reload the page to fetch it again.` : t`This can happen after an update, or when the connection drops.`;
    if (variant !== 'pane') {
      return (
        <div className="status-line is-error" role="alert" {...panelState('error')}>
          <Icon name="error" label={t`Error`} />
          <span>
            {title}. {reason}
          </span>
          {actions}
        </div>
      );
    }
    return (
      <div role="alert" {...panelState('error')}>
        <EmptyState title={title} actions={actions} state="error" glyph={<Icon name="error" label={t`Error`} />}>
          {reason} <Trans>Nothing in the project changed.</Trans>
        </EmptyState>
      </div>
    );
  }

  private readonly tryAgain = (): void => {
    this.attempt = {};
    this.setState((state) => ({ error: NO_ERROR, tries: state.tries + 1 }));
  };
}

function LoadingLine({ label, variant }: { readonly label: string; readonly variant: 'pane' | 'toast' }): ReactNode {
  const text = t`Loading ${{ subject: label }}…`;
  return variant === 'toast' ? (
    <p className="status-line" role="status" {...panelState('loading')}>
      <Icon name="loading" label={t`Loading`} />
      {text}
    </p>
  ) : (
    <div className="empty-state" role="status" {...panelState('loading')}>
      <Icon name="loading" label={t`Loading`} />
      {text}
    </div>
  );
}

/** Reloads the page, the one answer a failed chunk load cannot still want from the running tab. */
export function reloadPage(): void {
  window.location.reload();
}

function capitalised(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
