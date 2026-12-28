/**
 * Shared measurements for the performance harness (#396): launch the web build or the desktop shell, open the
 * 300k-word fixture (#395) and type into its 12,000-word scene, collecting Event Timing, Long Animation Frames,
 * a CDP devtools.timeline trace and memory (JS heap for the web build, app.getAppMetrics() working sets for the
 * shell). The scenarios in e2e/perf/ measure and write JSON; perf/compare.mjs applies the budgets and the A/B
 * rule. Nothing here asserts a budget, so a loaded runner reports numbers rather than failing on noise.
 */

import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { arch, cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

import { _electron, chromium } from '@playwright/test';
import type { Browser, BrowserContext, ElectronApplication, Locator, Page } from '@playwright/test';

import { classicPin } from '../classic-pin.js';

export const WEB_OPFS_DIR = 'perf-fixture';
export const WEB_VIEWPORT = { width: 1280, height: 850 } as const;
export const TYPING_TEXT = 'The harbour keeper wrote another line before dawn and listened to the tide against the stones. '.repeat(2);

export interface FixtureSummary {
  readonly seed: string;
  readonly projectId: string;
  readonly totalWords: number;
  readonly largestScene: { readonly id: string; readonly title: string; readonly words: number };
}

export interface PerfContext {
  readonly outDir: string;
  readonly fixtureDir: string;
  readonly summary: FixtureSummary;
  readonly webUrl: string;
  readonly appDir: string;
  readonly profile: 'pr' | 'nightly';
  readonly keyDelayMs: number;
  readonly startsWeb: number;
  readonly startsDesktop: number;
  readonly soakEnabled: boolean;
}

export interface MachineInfo {
  readonly label: string;
  readonly platform: string;
  readonly release: string;
  readonly arch: string;
  readonly cpus: number;
  readonly cpuModel: string;
  readonly memoryGb: number;
  readonly node: string;
}

export function machineInfo(): MachineInfo {
  const list = cpus();
  const model = list[0]?.model ?? 'unknown CPU';
  const memoryGb = Math.round((totalmem() / 1024 ** 3) * 10) / 10;
  return {
    label: platform() + ' ' + release() + ' (' + arch() + '), ' + list.length + '× ' + model + ', ' + memoryGb + ' GB RAM, Node ' + process.version,
    platform: platform(),
    release: release(),
    arch: arch(),
    cpus: list.length,
    cpuModel: model,
    memoryGb,
    node: process.version,
  };
}

/** The measured checkout's commit: an explicit CAOTANG_PERF_COMMIT, else HEAD in appDir, else the workflow's event SHA. */
export function commitOf(appDir: string): string | null {
  const explicit = process.env['CAOTANG_PERF_COMMIT'];
  if (explicit !== undefined && explicit !== '') return explicit;
  const resolved = spawnSync('git', ['-C', appDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  const head = resolved.status === 0 ? resolved.stdout.trim() : '';
  if (head !== '') return head;
  return process.env['GITHUB_SHA'] ?? null;
}

/** Step timing on stderr when CAOTANG_PERF_DEBUG=1, to see where a slow runner is spending its time. */
export function trace(message: string): void {
  if (process.env['CAOTANG_PERF_DEBUG'] !== '1') return;
  const line = '[perf ' + Math.round(performance.now()) + ' ms] ' + message + '\n';
  console.error(line.trimEnd());
  const file = process.env['CAOTANG_PERF_TRACE_FILE'];
  if (file !== undefined && file !== '') appendFileSync(file, line, 'utf8');
}

export function perfContext(): PerfContext {
  const outDir = resolve(process.env['CAOTANG_PERF_OUT'] ?? '.local/perf-results');
  const fixtureDir = resolve(process.env['CAOTANG_PERF_FIXTURE'] ?? '.local/perf-fixture-396');
  const summaryFile = resolve(process.env['CAOTANG_PERF_SUMMARY'] ?? fixtureDir + '.summary.json');
  if (!existsSync(summaryFile)) throw new Error('The fixture summary ' + summaryFile + ' is missing; run the harness through "node perf/run.mjs".');
  const summary = JSON.parse(readFileSync(summaryFile, 'utf8')) as FixtureSummary;
  const numberOf = (name: string, fallback: number): number => {
    const raw = process.env[name];
    if (raw === undefined || raw === '') return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  return {
    outDir,
    fixtureDir,
    summary,
    webUrl: process.env['CAOTANG_PERF_WEB_URL'] ?? 'http://127.0.0.1:6173',
    appDir: resolve(process.env['CAOTANG_PERF_APP_DIR'] ?? '.'),
    profile: process.env['CAOTANG_PERF_PROFILE'] === 'nightly' ? 'nightly' : 'pr',
    keyDelayMs: numberOf('CAOTANG_PERF_KEY_DELAY', 30),
    startsWeb: numberOf('CAOTANG_PERF_STARTS_WEB', 5),
    startsDesktop: numberOf('CAOTANG_PERF_STARTS_DESKTOP', 3),
    soakEnabled: process.env['CAOTANG_PERF_SOAK'] === '1',
  };
}

export function writeResult(outDir: string, suite: string, result: unknown): string {
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, suite + '.json');
  writeFileSync(file, JSON.stringify(result, null, 2) + '\n', 'utf8');
  return file;
}

export function round1(value: number): number;
export function round1(value: number | null): number | null;
export function round1(value: number | null): number | null {
  return value === null ? null : Math.round(value * 10) / 10;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Nearest-rank percentile: the smallest sample at or above p percent of the values. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length)));
  return sorted[rank - 1] ?? null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/* ---------- opening the fixture and its largest scene ---------- */

export async function waitForHome(page: Page, timeout = 60_000): Promise<void> {
  // The bring-in section's Open a folder button is on the projects screen in every interface language and shell.
  await page.getByTestId('open-folder-button').waitFor({ state: 'visible', timeout });
}

function fixtureFiles(fixtureDir: string): [string, string][] {
  const files: [string, string][] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.caotang-perf-fixture.json') continue;
      const full = join(dir, entry.name);
      const relativePath = prefix === '' ? entry.name : prefix + '/' + entry.name;
      if (entry.isDirectory()) walk(full, relativePath);
      else if (entry.isFile()) files.push([relativePath, readFileSync(full, 'utf8')]);
    }
  };
  walk(fixtureDir, '');
  return files;
}

/** Writes the fixture folder into the page's own storage (OPFS) under WEB_OPFS_DIR, where the stubbed folder picker hands it out. */
export async function seedWebFixture(page: Page, fixtureDir: string): Promise<void> {
  const files = fixtureFiles(fixtureDir);
  await page.evaluate(
    async ([dirName, entries]: readonly [string, readonly (readonly [string, string])[]]) => {
      type Writable = { write(data: string): Promise<void>; close(): Promise<void> };
      type Dir = {
        getDirectoryHandle(child: string, options?: { create?: boolean }): Promise<Dir>;
        getFileHandle(child: string, options?: { create?: boolean }): Promise<{ createWritable(): Promise<Writable> }>;
        removeEntry(child: string, options?: { recursive?: boolean }): Promise<void>;
      };
      const root = (await navigator.storage.getDirectory()) as unknown as Dir;
      await root.removeEntry(dirName, { recursive: true }).catch(() => undefined);
      const dir = await root.getDirectoryHandle(dirName, { create: true });
      for (const [path, text] of entries) {
        const parts = path.split('/');
        const name = parts.pop() ?? path;
        let parent = dir;
        for (const part of parts) parent = await parent.getDirectoryHandle(part, { create: true });
        const handle = await parent.getFileHandle(name, { create: true });
        const writable = await handle.createWritable();
        await writable.write(text);
        await writable.close();
      }
    },
    [WEB_OPFS_DIR, files] as const,
  );
}

/** Makes the browser build's folder picker hand out the seeded OPFS directory (Chromium's showDirectoryPicker). */
export async function stubBrowserFolderPicker(context: BrowserContext, dirName = WEB_OPFS_DIR): Promise<void> {
  await context.addInitScript((name: string) => {
    const host = globalThis as unknown as { showDirectoryPicker?: () => Promise<unknown> };
    host.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
  }, dirName);
}

export async function openFolderInPage(page: Page): Promise<void> {
  await page.getByTestId('open-folder-button').click();
  await page.getByRole('tree', { name: 'Binder' }).waitFor({ state: 'visible', timeout: 120_000 });
}

/** Opens the fixture's largest scene from the binder, filtered by its title, and waits for the editor to be ready. */
export function editorSurface(page: Page): Locator {
  return page.locator('.caotang-editor[data-state="ready"] .ProseMirror').first();
}

export async function openLargestScene(page: Page, title: string): Promise<void> {
  const filter = page.getByTestId('binder-filters').getByRole('searchbox');
  await filter.waitFor({ state: 'visible', timeout: 60_000 });
  await filter.fill(title);
  const rowTitle = page.locator('.row', { has: page.locator('.row-title', { hasText: new RegExp('^' + escapeRegExp(title) + '$') }) }).first().locator('.row-title');
  await rowTitle.click({ timeout: 60_000 });
  await editorSurface(page).waitFor({ state: 'visible', timeout: 120_000 });
}

/* ---------- the desktop shell ---------- */

export function electronPaths(appDir: string): { executablePath: string; shellDir: string } {
  const shellDir = join(appDir, 'apps', 'desktop-shell');
  const require = createRequire(join(shellDir, 'package.json'));
  const executablePath = require('electron') as string;
  if (!existsSync(executablePath)) {
    throw new Error('The Electron binary is missing at ' + executablePath + '; run "pnpm --filter @caotang/desktop-shell exec install-electron".');
  }
  return { executablePath, shellDir };
}

export async function launchShell(appDir: string, profileDir: string): Promise<ElectronApplication> {
  const { executablePath, shellDir } = electronPaths(appDir);
  mkdirSync(profileDir, { recursive: true });
  // --lang=en-US keeps the shell's interface language the same on a German desktop as on the English CI runners.
  const electron = await _electron.launch({ executablePath, args: [shellDir, '--user-data-dir=' + profileDir, '--lang=en-US'], chromiumSandbox: true });
  const watch = (page: Page): void => {
    page.on('dialog', (dialog) => void dialog.dismiss().catch(() => undefined));
  };
  for (const page of electron.windows()) watch(page);
  electron.on('window', watch);
  return electron;
}

/** Removes a scratch folder a just-closed process may still be releasing (EBUSY/EPERM on Windows is left for the next start or the OS). */
export function removeQuietly(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    trace('could not remove ' + dir + ': ' + String(error));
  }
}

export async function closeShell(electron: ElectronApplication): Promise<void> {
  const proc = electron.process();
  // An app that has already exited is nothing to close.
  if (proc.exitCode !== null) return;
  const closed = electron.waitForEvent('close').then(() => true, () => true);
  const exited = new Promise<boolean>((done) => {
    if (proc.exitCode !== null) done(true);
    else proc.once('exit', () => done(true));
  });
  // Always ask the main process to exit, even when a probe would time out on a busy app: skipping the request left Electron
  // processes behind. A main process that does not answer within the bound is killed, so nothing outlives the harness.
  void electron.evaluate(({ app }) => { app.exit(0); }).catch(() => undefined);
  const graceful = await Promise.race([
    Promise.all([closed, exited]).then(() => true),
    new Promise<boolean>((done) => { setTimeout(() => done(false), 8_000); }),
  ]);
  if (!graceful && proc.exitCode === null) {
    trace('shell: the exit request went unanswered for 8 s; killing the Electron process');
    proc.kill('SIGKILL');
    await Promise.race([exited, new Promise<boolean>((done) => { setTimeout(() => done(true), 2_000); })]);
  }
}

export async function chooseFolder(electron: ElectronApplication, folder: string): Promise<void> {
  await electron.evaluate(({ dialog }, selected) => {
    const picker = dialog as unknown as { showOpenDialog: () => Promise<{ canceled: boolean; filePaths: string[] }> };
    picker.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
  }, folder);
}

export async function electronVersion(electron: ElectronApplication): Promise<string> {
  return electron.evaluate(() => {
    const proc = (globalThis as unknown as { process?: { versions?: Record<string, string | undefined> } }).process;
    return proc?.versions?.['electron'] ?? 'unknown';
  });
}

/* ---------- memory ---------- */

type Cdp = Awaited<ReturnType<BrowserContext['newCDPSession']>>;

export interface MemorySample {
  readonly memoryMb: number;
  readonly breakdown?: readonly { readonly type: string; readonly workingSetMb: number }[];
}

/** The web build's memory: V8's used JS heap from the CDP Performance domain (bytes to MB). */
export async function measureWebMemory(cdp: Cdp): Promise<MemorySample> {
  await cdp.send('Performance.enable');
  const metrics = await cdp.send('Performance.getMetrics');
  const heap = metrics.metrics.find((metric) => metric.name === 'JSHeapUsedSize')?.value;
  if (typeof heap !== 'number' || !Number.isFinite(heap) || heap < 0) {
    throw new Error('The web build did not report a JSHeapUsedSize measurement.');
  }
  return { memoryMb: round1(heap / (1024 * 1024)) };
}

/** The desktop shell's memory: the working set of every Electron process, summed from app.getAppMetrics() (KB to MB). */
export async function measureElectronMemory(electron: ElectronApplication): Promise<MemorySample> {
  const processes = await electron.evaluate(({ app }) =>
    app.getAppMetrics().map((metric) => ({ type: metric.type, workingSetKb: metric.memory?.workingSetSize ?? null })),
  );
  if (processes.length === 0) throw new Error('Electron reported no process metrics.');
  let totalKb = 0;
  const byType = new Map<string, number>();
  for (const item of processes) {
    if (typeof item.workingSetKb !== 'number' || !Number.isFinite(item.workingSetKb) || item.workingSetKb < 0) {
      throw new Error('Electron did not report a working set size for the ' + item.type + ' process.');
    }
    totalKb += item.workingSetKb;
    byType.set(item.type, (byType.get(item.type) ?? 0) + item.workingSetKb);
  }
  return {
    memoryMb: round1(totalKb / 1024),
    breakdown: [...byType.entries()].map(([type, kb]) => ({ type, workingSetMb: round1(kb / 1024) })),
  };
}

/* ---------- sessions that open the fixture's largest scene ---------- */

export interface WebSession {
  readonly browser: Browser;
  readonly context: BrowserContext;
  readonly page: Page;
  readonly cdp: Cdp;
  readonly version: string;
}

export async function openWebProject(ctx: PerfContext): Promise<WebSession> {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: WEB_VIEWPORT,
      locale: 'en-US',
      storageState: classicPin([new URL(ctx.webUrl).origin]),
    });
    await stubBrowserFolderPicker(context);
    const page = await context.newPage();
    await page.goto(ctx.webUrl, { waitUntil: 'load' });
    await waitForHome(page);
    trace('web: home visible');
    await seedWebFixture(page, ctx.fixtureDir);
    trace('web: fixture seeded into OPFS');
    await openFolderInPage(page);
    trace('web: binder visible');
    await openLargestScene(page, ctx.summary.largestScene.title);
    trace('web: largest scene open');
    const cdp = await context.newCDPSession(page);
    return { browser, context, page, cdp, version: browser.version() };
  } catch (error) {
    await browser.close().catch(() => undefined);
    throw error;
  }
}

export interface DesktopSession {
  readonly electron: ElectronApplication;
  readonly page: Page;
  readonly cdp: Cdp;
  readonly version: string;
  /** The temporary folder in the OS temp directory holding the user-data profile and the fixture copy, removed by closeDesktop. */
  readonly scratch: string;
}

export async function openElectronProject(ctx: PerfContext, name = 'desktop'): Promise<DesktopSession> {
  // The profile and the fixture copy live in the OS temp directory, not under the results folder the workflow uploads as an
  // artifact. Each session opens its own copy of the pristine fixture: desktop autosave edits (and a soak's typing) then
  // never change the input of a later measurement.
  const scratch = mkdtempSync(join(tmpdir(), 'caotang-perf-' + name + '-'));
  const profile = join(scratch, 'profile');
  const fixture = join(scratch, 'fixture');
  mkdirSync(profile, { recursive: true });
  try {
    cpSync(ctx.fixtureDir, fixture, { recursive: true });
  } catch (error) {
    removeQuietly(scratch);
    throw error;
  }
  let electron: ElectronApplication;
  try {
    electron = await launchShell(ctx.appDir, profile);
  } catch (error) {
    removeQuietly(scratch);
    throw error;
  }
  try {
    const page = await electron.firstWindow();
    await waitForHome(page);
    // A fresh shell profile opens in the default interface; every perf measurement runs against Classic, as the other suites do.
    await page.evaluate(() => localStorage.setItem('caotang.interface', 'classic'));
    await page.reload();
    await waitForHome(page);
    await chooseFolder(electron, fixture);
    await openFolderInPage(page);
    await openLargestScene(page, ctx.summary.largestScene.title);
    const cdp = await electron.context().newCDPSession(page);
    const version = await electronVersion(electron);
    return { electron, page, cdp, version, scratch };
  } catch (error) {
    await closeShell(electron).catch(() => undefined);
    removeQuietly(scratch);
    throw error;
  }
}

/** Ends a shell session and removes its temporary profile and fixture copy (tolerating a brief lock on Windows). */
export async function closeDesktop(session: DesktopSession): Promise<void> {
  await closeShell(session.electron);
  removeQuietly(session.scratch);
}

/* ---------- cold start to interactive ---------- */

/** Wall clock from before the browser process is spawned to the projects screen's Open a folder button being visible, each run a fresh profile. */
export async function measureWebColdStart(url: string, runs: number): Promise<{ samplesMs: number[]; navSamplesMs: number[] }> {
  const samplesMs: number[] = [];
  const navSamplesMs: number[] = [];
  trace('web cold start: launching chromium for ' + runs + ' run(s)');
  for (let index = 0; index < runs; index += 1) {
    const started = performance.now();
    const browser = await chromium.launch({ headless: true });
    trace('web cold start: chromium launched');
    try {
      const context = await browser.newContext({ viewport: WEB_VIEWPORT, locale: 'en-US' });
      const page = await context.newPage();
      await page.goto(url, { waitUntil: 'commit' });
      await waitForHome(page);
      samplesMs.push(round1(performance.now() - started));
      navSamplesMs.push(round1(await page.evaluate(() => performance.now())));
      trace('web cold start ' + (index + 1) + '/' + runs + ': ' + samplesMs[samplesMs.length - 1] + ' ms');
      await context.close();
    } finally {
      await browser.close();
    }
  }
  return { samplesMs, navSamplesMs };
}

/** Wall clock from before the Electron process is spawned to the shell's projects screen's Open a folder button being visible, each run a fresh profile. */
export async function measureElectronColdStart(appDir: string, runs: number): Promise<{ samplesMs: number[] }> {
  const samplesMs: number[] = [];
  for (let index = 0; index < runs; index += 1) {
    const profile = mkdtempSync(join(tmpdir(), 'caotang-perf-start-'));
    try {
      const started = performance.now();
      const electron = await launchShell(appDir, profile);
      try {
        const page = await electron.firstWindow();
        await waitForHome(page);
        samplesMs.push(round1(performance.now() - started));
      } finally {
        await closeShell(electron);
      }
    } finally {
      removeQuietly(profile);
    }
  }
  return { samplesMs };
}

/* ---------- typing ---------- */

export interface TypingRun {
  readonly wallMs: number;
  readonly keyLatencies: readonly number[];
  readonly events: readonly { name: string; duration: number; startTime: number }[];
  readonly longtasks: readonly { duration: number; startTime: number }[];
  readonly loafs: readonly { duration: number; startTime: number }[];
  readonly traceMaxTaskMs: number | null;
  readonly traceTasksOver50Ms: number;
  readonly traceTasks: number;
}

interface PagePerfState {
  recording: boolean;
  keyLatencies: number[];
  events: { name: string; duration: number; startTime: number }[];
  longtasks: { duration: number; startTime: number }[];
  loafs: { duration: number; startTime: number }[];
}

/**
 * Installs the typing probe and the PerformanceObservers: the keydown-to-input latency probe (the primary typing metric,
 * which sees sub-16 ms events and spans keydown, beforeinput and input handling), Event Timing (coarse cross-check;
 * Chromium clamps durationThreshold 0 up to 16 ms), longtask and long-animation-frame.
 */
export async function installTimingObservers(page: Page): Promise<void> {
  await page.evaluate(() => {
    type EntryLike = { name?: string; duration?: number; startTime?: number; interactionId?: number };
    interface State {
      recording: boolean;
      keyLatencies: number[];
      events: { name: string; duration: number; startTime: number }[];
      longtasks: { duration: number; startTime: number }[];
      loafs: { duration: number; startTime: number }[];
    }
    const host = globalThis as unknown as { __caotangPerf?: State };
    const state: State = { recording: false, keyLatencies: [], events: [], longtasks: [], loafs: [] };
    host.__caotangPerf = state;
    // Chromium clamps Event Timing's durationThreshold 0 up to 16 ms, and Event Timing's duration is a next-paint duration
    // that waits for a frame, so it can neither show a sub-16 ms keystroke nor tell handler work from vsync wait. Typing
    // latency is therefore measured here across the keystroke's whole input handling: a capture-phase keydown listener on
    // window records the keydown event's own high-resolution timestamp, and a bubble-phase input listener on window (so the
    // editor's keydown, beforeinput and input handlers have all run) queues a microtask that records
    // performance.now() - keydownTimestamp at the microtask checkpoint right after the input dispatch, before any rendering
    // step and without a vsync wait. A keystroke is sampled when it produces an input event, and measureTyping checks the
    // sample count against the number of typed characters. Slow work in keydown, beforeinput or input is therefore inside
    // the sample, while a fast keystroke reads well under 16 ms.
    let pendingKeydown: number | null = null;
    window.addEventListener('keydown', (event) => {
      if (!state.recording || !event.isTrusted) return;
      pendingKeydown = event.timeStamp > 0 ? event.timeStamp : performance.now();
    }, true);
    window.addEventListener('input', (event) => {
      if (!state.recording || !event.isTrusted) return;
      const startedAt = pendingKeydown;
      if (startedAt === null) return;
      pendingKeydown = null;
      queueMicrotask(() => {
        state.keyLatencies.push(performance.now() - startedAt);
      });
    }, false);
    const observe = (type: string, push: (entry: EntryLike) => void): void => {
      try {
        const observer = new PerformanceObserver((list) => {
          if (!state.recording) return;
          for (const entry of list.getEntries()) push(entry as unknown as EntryLike);
        });
        const options = type === 'event' ? { type, buffered: false, durationThreshold: 0 } : { type, buffered: false };
        observer.observe(options as unknown as PerformanceObserverInit);
      } catch {
        // The engine does not report this entry type; the measurement writes the arrays it does have.
      }
    };
    observe('event', (entry) => {
      state.events.push({ name: entry.name ?? '', duration: entry.duration ?? 0, startTime: entry.startTime ?? 0 });
    });
    observe('longtask', (entry) => {
      state.longtasks.push({ duration: entry.duration ?? 0, startTime: entry.startTime ?? 0 });
    });
    observe('long-animation-frame', (entry) => {
      state.loafs.push({ duration: entry.duration ?? 0, startTime: entry.startTime ?? 0 });
    });
  });
}

/**
 * Types TYPING_TEXT at the end of the open scene, one key every delayMs, recording the keydown latency probe's samples
 * (the primary typing metric), Event Timing entries, LoAF entries, long tasks and a CDP devtools.timeline trace for the
 * length of the typing only.
 */
export async function measureTyping(page: Page, cdp: Cdp, text: string, delayMs: number): Promise<TypingRun> {
  await installTimingObservers(page);
  await editorSurface(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.evaluate(() => {
    const state = (globalThis as unknown as { __caotangPerf?: PagePerfState }).__caotangPerf;
    if (state === undefined) throw new Error('The timing observers are not installed.');
    state.keyLatencies.length = 0;
    state.events.length = 0;
    state.longtasks.length = 0;
    state.loafs.length = 0;
    state.recording = true;
  });
  const traceTasks: number[] = [];
  cdp.on('Tracing.dataCollected', (event) => {
    for (const item of event.value ?? []) {
      if (item.ph === 'X' && typeof item.dur === 'number' && item.name !== undefined && (item.name === 'RunTask' || item.name === 'ThreadControllerImpl::RunTask')) {
        traceTasks.push(item.dur / 1000);
      }
    }
  });
  const tracingDone = new Promise<void>((done) => {
    cdp.once('Tracing.tracingComplete', () => done());
  });
  // Tracing is a cross-check beside Event Timing and LoAF, so a stalled or unsupported Tracing domain is bounded and reported rather than hanging.
  const tracingStarted = await Promise.race([
    cdp.send('Tracing.start', { categories: 'devtools.timeline,toplevel,blink.user_timing', transferMode: 'ReportEvents' }).then(() => true, (error: unknown) => {
      trace('typing: Tracing.start failed: ' + String(error));
      return false;
    }),
    new Promise<boolean>((done) => { setTimeout(() => done(false), 15_000); }),
  ]);
  trace('typing: tracing started=' + tracingStarted);
  const started = performance.now();
  await page.keyboard.type(text, { delay: delayMs });
  const wallMs = performance.now() - started;
  trace('typing: typed ' + text.length + ' keys in ' + round1(wallMs) + ' ms');
  if (tracingStarted) {
    cdp.send('Tracing.end').catch((error: unknown) => trace('typing: Tracing.end failed: ' + String(error)));
    await Promise.race([tracingDone, new Promise<void>((done) => { setTimeout(done, 15_000); })]);
  }
  trace('typing: trace collected ' + traceTasks.length + ' task events');
  // Give the last key's queued probe task a moment to land before recording stops.
  await page.waitForTimeout(80);
  const collected = await page.evaluate(() => {
    const state = (globalThis as unknown as { __caotangPerf?: PagePerfState }).__caotangPerf;
    if (state === undefined) return { keyLatencies: [], events: [], longtasks: [], loafs: [] };
    state.recording = false;
    return { keyLatencies: state.keyLatencies.slice(), events: state.events.slice(), longtasks: state.longtasks.slice(), loafs: state.loafs.slice() };
  });
  trace('typing: keydown-to-input probe samples=' + collected.keyLatencies.length);
  if (collected.keyLatencies.length !== text.length) {
    throw new Error('The typing probe sampled ' + collected.keyLatencies.length + ' of ' + text.length + ' keystrokes (keydown through input); every typed character must be sampled.');
  }
  return {
    wallMs: round1(wallMs),
    keyLatencies: collected.keyLatencies,
    events: collected.events,
    longtasks: collected.longtasks,
    loafs: collected.loafs,
    traceMaxTaskMs: traceTasks.length > 0 ? round1(Math.max(...traceTasks)) : null,
    traceTasksOver50Ms: traceTasks.filter((duration) => duration > 50).length,
    traceTasks: traceTasks.length,
  };
}

export interface TypingSummary {
  readonly typingKeystrokes: number;
  readonly typingLatencySamples: number;
  readonly typingP50Ms: number | null;
  readonly typingP95Ms: number | null;
  readonly typingP99Ms: number | null;
  readonly typingLatencyMaxMs: number | null;
  readonly typingEventCount: number;
  readonly typingEventTimingP95Ms: number | null;
  readonly typingEventTimingMaxMs: number | null;
  readonly typingLongTaskMaxMs: number;
  readonly typingLoafMaxMs: number;
  readonly typingMaxTaskMs: number;
  readonly typingTraceMaxTaskMs: number | null;
  readonly typingTraceTasksOver50Ms: number;
  readonly typingTraceTasks: number;
  readonly typingWallMs: number;
}

/**
 * Typing latency is the keydown-to-input probe: from the keydown event's timestamp to the microtask checkpoint right after
 * the input event's handlers have run (keydown, beforeinput and input handling included), at sub-millisecond resolution,
 * without Event Timing's 16 ms clamp and without a vsync wait. Event Timing keydown entries (next-paint durations of 16 ms
 * or more) are kept as the coarse cross-check in typingEventTimingP95Ms and typingEventTimingMaxMs. The longest task is
 * the larger of the longtask and long-animation-frame durations seen while recording (0 when none reached the 50 ms
 * threshold), with the trace's longest RunTask reported beside it.
 */
export function summarizeTyping(run: TypingRun, keystrokes: number): TypingSummary {
  const latencies = run.keyLatencies.filter((value) => Number.isFinite(value));
  const keydownEvents = run.events.filter((event) => event.name === 'keydown').map((event) => event.duration);
  const longTaskMax = run.longtasks.length > 0 ? Math.max(...run.longtasks.map((entry) => entry.duration)) : 0;
  const loafMax = run.loafs.length > 0 ? Math.max(...run.loafs.map((entry) => entry.duration)) : 0;
  return {
    typingKeystrokes: keystrokes,
    typingLatencySamples: latencies.length,
    typingP50Ms: round1(percentile(latencies, 50)),
    typingP95Ms: round1(percentile(latencies, 95)),
    typingP99Ms: round1(percentile(latencies, 99)),
    typingLatencyMaxMs: latencies.length > 0 ? round1(Math.max(...latencies)) : null,
    typingEventCount: run.events.length,
    typingEventTimingP95Ms: round1(percentile(keydownEvents, 95)),
    typingEventTimingMaxMs: keydownEvents.length > 0 ? Math.max(...keydownEvents) : null,
    typingLongTaskMaxMs: round1(longTaskMax),
    typingLoafMaxMs: round1(loafMax),
    typingMaxTaskMs: round1(Math.max(longTaskMax, loafMax)),
    typingTraceMaxTaskMs: run.traceMaxTaskMs,
    typingTraceTasksOver50Ms: run.traceTasksOver50Ms,
    typingTraceTasks: run.traceTasks,
    typingWallMs: run.wallMs,
  };
}

/* ---------- the soak ---------- */

export interface SoakSchedule {
  readonly totalMs: number;
  readonly firstMs: number;
  readonly intervalMs: number;
}

/** The full soak is CAOTANG_PERF_SOAK_MS or 30 minutes, sampled after 10 minutes and at the end; shorter runs scale the first checkpoint to a third. */
export function soakSchedule(): SoakSchedule {
  const raw = Number(process.env['CAOTANG_PERF_SOAK_MS'] ?? '');
  const totalMs = Number.isFinite(raw) && raw > 0 ? raw : 1_800_000;
  const firstMs = totalMs >= 1_800_000 ? 600_000 : Math.round(totalMs / 3);
  const intervalMs = Math.min(15_000, Math.max(1_000, Math.round(totalMs / 20)));
  return { totalMs, firstMs, intervalMs };
}

export interface SoakSurface {
  readonly memoryAt10MinMb: number;
  readonly memoryAt30MinMb: number;
  readonly memoryGrowthPct: number | null;
}

export interface SoakResult {
  readonly durationMs: number;
  readonly firstCheckpointMs: number;
  readonly web: SoakSurface;
  readonly desktop: SoakSurface;
  readonly samples: readonly { readonly elapsedMs: number; readonly webMb: number | null; readonly desktopMb: number | null }[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => { setTimeout(done, ms); });
}

async function gentleActivity(page: Page): Promise<void> {
  await editorSurface(page).click();
  await page.keyboard.type('perf', { delay: 5 });
  for (let index = 0; index < 4; index += 1) await page.keyboard.press('Backspace');
}

/** Keeps both surfaces open in the largest scene, types and deletes a word every interval, and samples memory at the checkpoints. */
export async function runSoak(input: {
  web: { page: Page; cdp: Cdp };
  electron: { electron: ElectronApplication; page: Page };
}): Promise<SoakResult> {
  const { totalMs, firstMs, intervalMs } = soakSchedule();
  const started = performance.now();
  const samples: { elapsedMs: number; webMb: number | null; desktopMb: number | null }[] = [];
  const sample = async (elapsed: number): Promise<{ web: number; desktop: number }> => {
    const webMb = (await measureWebMemory(input.web.cdp)).memoryMb;
    const desktopMb = (await measureElectronMemory(input.electron.electron)).memoryMb;
    samples.push({ elapsedMs: Math.round(elapsed), webMb: round1(webMb), desktopMb: round1(desktopMb) });
    return { web: webMb, desktop: desktopMb };
  };
  let first: { web: number; desktop: number } | null = null;
  let nextActivity = 0;
  for (;;) {
    const elapsed = performance.now() - started;
    if (elapsed >= nextActivity) {
      nextActivity = elapsed + intervalMs;
      await gentleActivity(input.web.page);
      await gentleActivity(input.electron.page);
    }
    if (first === null && elapsed >= firstMs) first = await sample(elapsed);
    if (elapsed >= totalMs) break;
    await sleep(Math.min(500, Math.max(50, totalMs - elapsed)));
  }
  if (first === null) first = await sample(performance.now() - started);
  const last = await sample(performance.now() - started);
  const growth = (from: number, to: number): number | null => (from > 0 ? round2(((to - from) / from) * 100) : null);
  return {
    durationMs: totalMs,
    firstCheckpointMs: firstMs,
    web: { memoryAt10MinMb: round1(first.web), memoryAt30MinMb: round1(last.web), memoryGrowthPct: growth(first.web, last.web) },
    desktop: {
      memoryAt10MinMb: round1(first.desktop),
      memoryAt30MinMb: round1(last.desktop),
      memoryGrowthPct: growth(first.desktop, last.desktop),
    },
    samples,
  };
}
