import '../csp.js';
import '../tokens/classic.css';
import '../styles.css';
import './style.css';
import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { encodeRecoveryKey, importProjectKey, openProjectRecord, rotationPending, unlockAccountKeys, unlockWithRecoveryKey, unwrapProjectKey, type AccountKeyRecord, type SecretKey } from '@caotang/crypto';
import { QUEUE_KEY_PREFIX } from '../app/hosted-queue.js';
import { LeaseModeUnsupported, RemoteSessionError, createHttpLease, createHttpProjectRegistry, type RemoteProjectRecord } from '@caotang/remote-store';
import en from './copy.en.json';
import de from './copy.de.json';
import { installDevice } from './device.js';
import { createShellLease, LEASE_HEARTBEAT_MS, type ShellLease } from './lease.js';
import type { AccountHostWindow, AccountStudioHandoff, AccountStudioWindow } from './studio.js';
import { ACCOUNT_ORIGIN, bridge, createAccountFetch, type AccountBridge, type AccountState } from './transport.js';
import { workerKdf } from './worker-kdf.js';

const language = navigator.language.startsWith('de') ? 'de' : 'en';
const words: typeof en = language === 'de' ? de : en;
const ADDRESS = 'caotang-desktop-account.address';
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const POLL_MS = 2000;
const KEYCHAIN_NOTICE = 'caotang-desktop-account.no-keychain-said';
type Problem = keyof typeof words;
type Session = { readonly origin: string; readonly account: string; readonly login: string; readonly scope: string; readonly record: AccountKeyRecord };
type Project = { readonly row: RemoteProjectRecord; readonly name: string };
type Unlocked = { readonly master: SecretKey; readonly projects: readonly Project[]; readonly unreadable: boolean };

function unsentProjects(scope: string): string[] {
  const projects: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key?.startsWith(QUEUE_KEY_PREFIX) && key.endsWith(`--${scope}`) && localStorage.getItem(key)) {
      projects.push(key.slice(QUEUE_KEY_PREFIX.length, -scope.length - 2));
    }
  }
  return projects;
}

async function accountScope(origin: string, account: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([origin, account]))));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function AccountWindow({ native }: { readonly native: AccountBridge }) {
  const [fetchAccount] = useState(() => createAccountFetch(native));
  const [kdf] = useState(workerKdf);
  const [connection, setConnection] = useState<AccountState>({ kind: 'signed-out' });
  const [address, setAddress] = useState(() => localStorage.getItem(ADDRESS) ?? '');
  const [configured, setConfigured] = useState<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [unlocked, setUnlocked] = useState<Unlocked | null>(null);
  const [active, setActive] = useState<AccountStudioHandoff | null>(null);
  const [blocked, setBlocked] = useState<Project | null>(null);
  const [notice, setNotice] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const [device] = useState(() => installDevice(localStorage));
  const frame = useRef<HTMLIFrameElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const lease = useRef<ShellLease | null>(null);
  const leaving = useRef<Promise<boolean> | null>(null);
  const renewing = useRef<Promise<boolean> | null>(null);
  const pending = useRef('');
  const wanted = useRef<string | null>(null);
  const typed = useRef(0);
  const [restored, setRestored] = useState(false);
  const [openRequest, setOpenRequest] = useState(0);

  useEffect(() => {
    heading.current?.focus();
  }, [active, connection.kind, session, unlocked]);

  useEffect(() => () => kdf.close(), [kdf]);

  useEffect(() => {
    const host = window as AccountHostWindow;
    host.renewAccountLease = async () => {
      if (renewing.current) return renewing.current;
      const candidate = lease.current;
      if (!candidate || leaving.current) return false;
      const current = candidate.state();
      if (current.leased && current.until > Date.now()) return true;
      const attempt = candidate.take().then((next) => {
        if (lease.current !== candidate || leaving.current) return false;
        setNotice(next.leased ? null : 'sendLeaseHeld');
        return next.leased;
      }, () => {
        if (lease.current === candidate) setNotice('offline');
        return false;
      });
      renewing.current = attempt;
      try { return await attempt; }
      finally { renewing.current = null; }
    };
    return () => { delete host.renewAccountLease; };
  }, []);

  const run = async (action: () => Promise<void>, fallback: Problem = 'unavailable') => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try { await action(); }
    catch (error) { setNotice(error instanceof RemoteSessionError ? 'signedOut' : fallback); }
    finally { setBusy(false); }
  };

  const accept = async (result: AccountState, origin: string) => {
    setConnection(result);
    if (result.kind === 'refused') {
      setNotice(result.reason === 'invalid-address' ? 'invalid' : result.reason);
      return;
    }
    if (result.kind !== 'signed-in') return;
    const [identity, registry] = await Promise.all([fetchAccount(`${origin}/v1/session`), fetchAccount(`${origin}/v1/account`)]);
    if (!identity.ok || !registry.ok) throw new RemoteSessionError(401);
    const display = await identity.json() as { login?: unknown };
    const owner = await registry.json() as { id?: unknown };
    if (typeof display.login !== 'string' || typeof owner.id !== 'string' || !ID.test(owner.id)) throw new TypeError('account');
    const account = owner.id;
    const wrapped = await fetchAccount(`${origin}/v1/account/key-record`, { headers: { 'X-Caotang-Account': account } });
    if (wrapped.status === 404) {
      setNotice('missing');
      return;
    }
    if (!wrapped.ok) throw new Error('key-record');
    const record = await wrapped.json() as AccountKeyRecord;
    if (rotationPending(record)) {
      setNotice('rotating');
      return;
    }
    localStorage.setItem(ADDRESS, origin);
    const next = { origin, account, login: display.login, scope: await accountScope(origin, account), record };
    setSession(next);
    const remembered = record.verifier === undefined ? null : await native.rememberedKey(account);
    if (remembered === null) return;
    let master: SecretKey;
    try {
      master = await unlockWithRecoveryKey(remembered, { accountId: account, verifier: record.verifier });
    } catch {
      await native.forgetKey(account);
      setNotice('rememberedStale');
      return;
    }
    await openAccount(next, master);
  };

  const openAccount = async (current: Session, master: SecretKey) => {
    const registry = createHttpProjectRegistry({ origin: current.origin, accountId: current.account, fetch: fetchAccount });
    try {
      const rows = await registry.list();
      const projects: Project[] = [];
      let unreadable = false;
      for (const row of rows) {
        try {
          const key = await unwrapProjectKey(master, row.wrappedKey, row.id);
          const { name } = await openProjectRecord(key, { accountId: current.account, projectId: row.id }, row.record);
          projects.push({ row, name });
        } catch { unreadable = true; }
      }
      setUnlocked({ master, projects, unreadable });
    } catch (error) {
      setNotice(error instanceof RemoteSessionError ? 'signedOut' : 'listFailed');
    }
  };

  const settle = async (result: AccountState, origin: string) => {
    try { await accept(result, origin); }
    catch (error) { setNotice(error instanceof RemoteSessionError ? 'signedOut' : 'unavailable'); }
  };

  const begin = (origin: string) => run(async () => {
    const result = await native.begin(origin);
    if (result.kind === 'waiting') pending.current = new URL(origin).origin;
    await accept(result, pending.current);
  });

  useEffect(() => {
    let stopped = false;
    void (async () => {
      const built = await native.configuredOrigin();
      if (stopped) return;
      setConfigured(built);
      const origin = localStorage.getItem(ADDRESS) ?? built;
      if (!origin) {
        setRestored(true);
        return;
      }
      if (localStorage.getItem(ADDRESS) === null) setAddress(origin);
      setBusy(true);
      try {
        const restored = await native.restore(origin);
        if (!stopped && restored.kind === 'signed-in') await settle(restored, origin);
      } finally {
        if (!stopped) {
          setBusy(false);
          setRestored(true);
        }
      }
    })();
    return () => { stopped = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [native]);

  useEffect(() => {
    if (connection.kind !== 'waiting') return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = () => {
      timer = setTimeout(() => {
        void native.check().then((result) => {
          if (stopped) return;
          if (result.kind === 'waiting') poll();
          else void settle(result, pending.current);
        }, () => { if (!stopped) poll(); });
      }, POLL_MS);
    };
    poll();
    return () => { stopped = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection, native]);

  useEffect(() => {
    if (!restored) return;
    void native.publish(unlocked
      ? { state: 'ready', projects: unlocked.projects.map((project) => ({ id: project.row.id, name: project.name })) }
      : { state: session ? 'locked' : 'signed-out', projects: [] });
  }, [native, restored, session, unlocked]);

  useEffect(() => {
    const stop = native.onOpenProject((projectId) => {
      wanted.current = projectId;
      setOpenRequest((count) => count + 1);
    });
    void native.takeOpen().then((projectId) => {
      if (projectId === null) return;
      wanted.current = projectId;
      setOpenRequest((count) => count + 1);
    });
    return stop;
  }, [native]);

  const unlock = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!session) return;
    const form = event.currentTarget;
    const passphrase = new FormData(form).get('passphrase');
    if (typeof passphrase !== 'string') return;
    void run(async () => {
      const master = await unlockAccountKeys({ accountId: session.account, record: session.record, passphrase, resolveKdf: kdf.resolve });
      form.reset();
      if (session.record.verifier !== undefined) {
        if (await native.keychain()) {
          await native.rememberKey(session.account, await encodeRecoveryKey(master));
        } else if (localStorage.getItem(KEYCHAIN_NOTICE) === null) {
          localStorage.setItem(KEYCHAIN_NOTICE, '1');
          setNotice('noKeychain');
        }
      }
      await openAccount(session, master);
    }, 'wrongPassphrase');
  };

  const leave = useCallback(async (): Promise<boolean> => {
    if (leaving.current) return leaving.current;
    const closing = (async () => {
      const target = frame.current?.contentWindow as AccountStudioWindow | null | undefined;
      if (target?.closeAccountProject && !await target.closeAccountProject()) {
        setNotice('closeRefused');
        return false;
      }
      const previous = lease.current;
      lease.current = null;
      setActive(null);
      setBlocked(null);
      if (previous) {
        const timeout = AbortSignal.timeout(2000);
        await Promise.race([
          previous.release().catch(() => undefined),
          new Promise<void>((resolve) => timeout.addEventListener('abort', () => resolve(), { once: true })),
        ]);
      }
      return true;
    })();
    leaving.current = closing;
    try { return await closing; }
    finally { leaving.current = null; }
  }, []);

  useEffect(() => {
    const receive = (event: MessageEvent<unknown>) => {
      if (event.origin !== ACCOUNT_ORIGIN || event.source !== frame.current?.contentWindow) return;
      if (event.data === 'account-project-failed') setNotice('openFailed');
      if (event.data === 'account-project-back') void leave();
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [leave]);

  const open = (project: Project, mode: 'edit' | 'read', takeover = false) => run(async () => {
    if (!unlocked || !session) return;
    const projectId = project.row.id;
    const key = await importProjectKey(await unwrapProjectKey(unlocked.master, project.row.wrappedKey, projectId));
    if (mode === 'edit') {
      const candidate = createShellLease(projectId, createHttpLease({
        origin: session.origin, projectId, device, accountId: session.account, fetch: fetchAccount,
      }), LEASE_HEARTBEAT_MS, () => { setNotice('signedOut'); }, () => Date.now() - typed.current);
      typed.current = Date.now();
      let taken = (await candidate.take({ takeover })).leased;
      if (!taken && !takeover) {
        try {
          taken = (await candidate.take({ takeover: 'idle' })).leased;
        } catch (error) {
          if (!(error instanceof LeaseModeUnsupported)) throw error;
        }
      }
      if (!taken) {
        setBlocked(project);
        return;
      }
      lease.current = candidate;
      candidate.subscribe(() => {
        if (lease.current !== candidate || candidate.state().leased || renewing.current) return;
        if (candidate.expired()) {
          setNotice('offline');
        } else {
          void leave().then((closed) => { if (closed) setBlocked(project); });
        }
      });
    }
    setBlocked(null);
    setActive({ kind: 'account-project', origin: session.origin, account: session.account, scope: session.scope, language,
      project: mode === 'edit' ? { projectId, device, key, mode } : { projectId, key, mode },
    });
  }, 'openFailed');

  useEffect(() => {
    const projectId = wanted.current;
    if (projectId === null || !unlocked || busy) return;
    wanted.current = null;
    const project = unlocked.projects.find((candidate) => candidate.row.id === projectId);
    if (!project) {
      setNotice('openFailed');
      return;
    }
    if (active?.project.projectId === projectId) return;
    void (async () => {
      if (active && !await leave()) return;
      await open(project, 'edit');
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest, unlocked, busy]);

  useEffect(() => {
    return native.onCloseRequest(() => { void leave().then(async (closed) => { if (closed) await native.hide(); }); });
  }, [native, leave]);

  const signOut = () => run(async () => {
    if (session && unsentProjects(session.scope).length > 0) {
      setNotice('unsentSignOut');
      return;
    }
    if (!await leave()) return;
    kdf.close();
    const ended = await native.signOut();
    if (ended.kind !== 'signed-out') {
      setNotice('signOutFailed');
      return;
    }
    if (ended.serverSignOut === 'failed') setNotice('serverSignOutFailed');
    setConnection({ kind: 'signed-out' });
    setSession(null);
    setUnlocked(null);
  });

  const addressForm = <form onSubmit={(event) => { event.preventDefault(); void begin(address); }}>
    <Field name="account-address">
      <FieldLabel>{words.address}</FieldLabel>
      <Input type="url" value={address} onChange={(event) => setAddress(event.currentTarget.value)} required disabled={busy} />
      <FieldDescription>{words.addressHelp}</FieldDescription>
    </Field>
    <div className="account-actions">
      <Button className={configured ? 'button' : 'button is-primary'} type="submit" disabled={busy}>{words.connect}</Button>
      {connection.kind === 'signed-in' && <Button className="button is-quiet" disabled={busy} onClick={signOut}>{words.signOut}</Button>}
    </div>
  </form>;

  if (active) return <div className="account-studio">
    <header>
      <Button className="button" disabled={busy} onClick={() => run(async () => { await leave(); })}>{words.projects}</Button>
      <div className="account-recovery" data-recovery-notice={notice === 'closeRefused' || notice === 'sendLeaseHeld' || undefined}>
        {notice && <p role="status">{words[notice]}</p>}
        <div id="account-recovery-actions" />
      </div>
    </header>
    <iframe ref={frame} src="./studio.html" title={words.studio} onLoad={() => {
      const studio = frame.current?.contentWindow;
      studio?.addEventListener('keydown', () => { typed.current = Date.now(); }, true);
      studio?.postMessage(active, ACCOUNT_ORIGIN);
    }} />
  </div>;

  return <main className="account-window">
    <section className="account-paper">
      <h1 ref={heading} tabIndex={-1}>{connection.kind === 'waiting' ? words.waiting : session && !unlocked ? words.unlock : words.title}</h1>
      {notice && <p role="alert">{words[notice]}</p>}
      {session ? <div className="account-actions"><bdi>{session.login}</bdi><Button className="button is-quiet" disabled={busy} onClick={signOut}>{words.signOut}</Button></div> : null}
      {connection.kind === 'waiting' ? <>
        <p>{words.match}</p><p className="account-code"><code>{connection.code}</code></p>
        <div className="account-actions">
          <Button className="button is-quiet" disabled={busy} onClick={() => run(async () => accept(await native.cancel(), pending.current))}>{words.cancel}</Button>
        </div>
      </> : !session ? <>
        <p>{words.intro}</p>
        {configured && <div className="account-actions">
          <Button className="button is-primary" disabled={busy} onClick={() => begin(configured)}>{words.signIn}</Button>
        </div>}
        {configured ? <details className="account-other">
          <summary>{words.otherServer}</summary>
          {addressForm}
        </details> : addressForm}
      </> : !unlocked ? <form onSubmit={unlock}>
        <Field name="passphrase">
          <FieldLabel>{words.passphrase}</FieldLabel>
          <Input name="passphrase" type="password" autoComplete="current-password" required disabled={busy} />
          <FieldDescription>{words.unlockHelp}</FieldDescription>
        </Field>
        <Button className="button is-primary" type="submit" disabled={busy}>{words.unlock}</Button>
      </form> : <>
        {blocked && <div className="account-blocked" role="status">
          <p><bdi>{blocked.name}</bdi> — {words.elsewhere}</p>
          <div className="account-actions">
            <Button className="button" disabled={busy} onClick={() => open(blocked, 'read')}>{words.read}</Button>
            <Button className="button" disabled={busy} onClick={() => open(blocked, 'edit', true)}>{words.takeover}</Button>
          </div>
        </div>}
        {unlocked.unreadable && <p role="status">{words.unreadable}</p>}
        {unlocked.projects.length === 0 ? <p>{words.noProjects}</p> : <ul className="account-projects">
          {unlocked.projects.map((project) => <li key={project.row.id}>
            <h2><bdi>{project.name}</bdi></h2>
            <div className="account-actions">
              <Button className="button" disabled={busy} onClick={() => open(project, 'edit')}>{words.edit}</Button>
            </div>
          </li>)}
        </ul>}
      </>}
    </section>
  </main>;
}

const native = bridge(window);
const root = document.getElementById('root');
document.documentElement.lang = language;
if (native && root) createRoot(root).render(<AccountWindow native={native} />);
