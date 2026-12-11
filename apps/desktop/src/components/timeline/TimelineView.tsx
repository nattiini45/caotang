/**
 * The story timeline, read-only ([timeline.md §3, §4.6, §5.2, §6, §7](docs/architecture/timeline.md)).
 *
 * An `aria-hidden` SVG draws the geometry (grid, ticks, breaks, folds, zones, connectors). The scenes are HTML cells of an ARIA
 * grid, drawn only for the window the writer is looking at, so a 2,000-scene book stays inside the DOM budget. The scroller is
 * `dir="ltr"` on purpose: `@caotang/timeline` has already mirrored every box for a right-to-left book, and a second flip by the
 * browser's own scroll origin would undo it. The controls around it follow the interface instead.
 *
 * Nothing here writes to the project. Selecting a cell marks it on the timeline only; Enter opens the scene.
 */
/* lingui-set comment="The story timeline view. Interpolated values: title, label, name, part, count, number, scheduled, total, shown are writer text, part words or counts." */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { emptyCoherenceFile } from '@caotang/coherence';
import { buildTimeline, projectLensOf, projectTimeline, type LaneKey, type TimelineAxis, type TimelineItem, type Zoom } from '@caotang/timeline';

import {
  DOM_BUDGET,
  GUTTER_PX,
  HEADER_PX,
  MAX_CHIPS,
  ROW_PX,
  badgeOf,
  blockBoxes,
  boxStyle,
  mediaQuery,
  drawWindow,
  foldsBetween,
  gridOf,
  initialViewState,
  intersects,
  levelOfZoom,
  originX,
  projectionOptionsOf,
  rememberViewState,
  rememberedViewState,
  scopeOptions,
  scrollToReveal,
  stepZoom,
  targetForDocs,
  visibleKeys,
  visibleLanes,
  withAxis,
  zoomForAxis,
  defaultZoom,
  type Placed,
  type Rect,
  type TimelineFocusRequest,
  type TimelineOverlays,
  type TimelineViewState,
  type Viewport,
} from '../../app/timeline-model.js';
import { dayFrames, type GhostContext } from '../../app/timeline-edit-model.js';
import { declaredOf, type MetaRow, type PinRow } from '../../app/timeline-proposals.js';
import { picturePins, pictureIndex, pinBandPx, portraitOf } from '../../app/timeline-pictures.js';
import { isModern } from '../../app/interface.js';
import { accessibleText } from '../../i18n/accessible-text.js';
import { UserText } from '../../i18n/UserText.js';
import { TimelineMedia } from './TimelineMedia.js';
import { LanePortrait, PictureLightbox, ScenePictures, type OpenedPicture } from './TimelinePictures.js';
import { povCandidates } from '../../app/findings-model.js';
import type { ProjectSession } from '../../app/session.js';
import { saveTimelineImage } from '../../app/timeline-image.js';
import { EmptyState, useSession } from '../shared.js';
import { Agenda, type AgendaEdit } from './Agenda.js';
import { CalendarDialog } from './CalendarDialog.js';
import { SceneChanges } from './SceneChanges.js';
import { TimelineControls } from './TimelineControls.js';
import { TimelineShelf } from './TimelineShelf.js';
import { TimelineTray } from './TimelineTray.js';
import { BlockChip, PinMarker, SceneChip, type ChipContext } from './TimelineChips.js';
import { TimelineDrawing } from './TimelineDrawing.js';
import { createDayLensMessages, createTimelineLabels, useLabelCatalogue } from './timeline-labels.js';
import { BAND_PX, ghostsOf, placePins, proposedBy as proposedByOf, sameRect, shifted, type DrawFrame } from './timeline-geometry.js';
import { timelineEdits } from './timeline-edits.js';
import { useProposals } from './use-proposals.js';
import { useTimelineDrag } from './use-timeline-drag.js';
import { toggled, useTimelineKeys } from './use-timeline-keys.js';

import './timeline.css';

export { timelineCatalogueReady } from './timeline-catalogue.js';

export interface TimelineViewProps {
  readonly session: ProjectSession;
  /** Enter on a scene: the editor shows it. Selecting a cell never calls this. */
  readonly onOpenDocument: (docId: string) => void;
  /** A badge or a finding link: the Findings tab, on the group with this fact. */
  readonly onOpenFindings: (factGroup: string) => void;
  /** "Show on timeline" from the Findings tab. */
  readonly focusRequest: TimelineFocusRequest | null;
  readonly onFocusHandled: () => void;
}

const SCROLL_STEP = 320;
/** What is drawn before the scroller has been measured. */
const FIRST_VIEWPORT: Viewport = { x: 0, y: 0, w: 1200, h: 600 };
/** The room kept around a box scrolled into view. */
const REVEAL_MARGIN = { x: GUTTER_PX + 24, y: 24 };

const PREFERS_AGENDA = mediaQuery(['forced-colors', 'active'], ['prefers-reduced-motion', 'reduce']);

/** Modern opens on the Agenda below 960 px too (the narrow layout, #361): a phone's width has no room for the canvas. */
function usePrefersAgenda(): boolean {
  // NARROW_QUERY (app/narrow-model.ts), written out so this chunk does not pull that module in.
  const query = isModern() ? mediaQuery(['forced-colors', 'active'], ['prefers-reduced-motion', 'reduce'], ['max-width', '959px']) : PREFERS_AGENDA;
  const [prefers, setPrefers] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const list = window.matchMedia(query);
    const onChange = (): void => setPrefers(list.matches);
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return prefers;
}

const AXIS_NAME: Readonly<Record<TimelineAxis, () => string>> = {
  story: () => t`story time`,
  narrative: () => t`reading order`,
  braid: () => t`story time and reading order`,
};

const GROUP_PHRASE: Readonly<Record<LaneKey, () => string>> = {
  none: () => t`not grouped`,
  pov: () => t`grouped by point of view`,
  character: () => t`grouped by character`,
  mode: () => t`grouped by mode`,
  folder: () => t`grouped by folder`,
  location: () => t`grouped by location`,
  thread: () => t`grouped by thread`,
};

export function TimelineView({ session, onOpenDocument, onOpenFindings, focusRequest, onFocusHandled }: TimelineViewProps): ReactNode {
  const version = useSession(session);
  const { i18n: ui } = useLingui();
  const projectId = session.projectId;
  const file = session.coherenceFile();
  const language = session.state.manifest.project.language;
  const catalogue = useLabelCatalogue(language);
  const labels = useMemo(() => createTimelineLabels(catalogue.instance), [catalogue.instance, catalogue.locale, ui.locale]); // eslint-disable-line react-hooks/exhaustive-deps
  const lensOptions = useMemo(
    () => ({ locale: catalogue.locale, messages: createDayLensMessages(catalogue.instance) }),
    [catalogue.instance, catalogue.locale, ui.locale], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // The project's calendar when it chose one and it is usable, else the day lens; a setting this build cannot use is explained, never fatal.
  const timelineSetting = session.state.manifest.timeline;
  const chosen = useMemo(() => projectLensOf(timelineSetting, lensOptions), [timelineSetting, lensOptions]);
  const lens = chosen.lens;
  const [calendarOpen, setCalendarOpen] = useState(false);

  const [view, setView] = useState<TimelineViewState>(
    () =>
      rememberedViewState(projectId) ??
      initialViewState(buildTimeline(session.state, session.coherenceFile() ?? emptyCoherenceFile(), { axis: 'narrative' }).stats.share),
  );
  useEffect(() => rememberViewState(projectId, view), [projectId, view]);
  const prefersAgenda = usePrefersAgenda();
  const agenda = view.agenda ?? prefersAgenda;

  const tree = session.state.manifest.tree;
  const scopes = useMemo(() => scopeOptions(tree), [tree, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const scopeId = view.scope !== null && scopes.some((option) => option.id === view.scope) ? view.scope : null;
  const level = levelOfZoom(view.zoom);
  const sceneLevel = level === 'scene';

  const model = useMemo(
    () =>
      buildTimeline(session.state, file ?? emptyCoherenceFile(), {
        axis: view.axis,
        groupBy: level === 'scene' ? view.groupBy : 'none',
        zoom: view.zoom,
        lens,
        labels,
        compressGaps: view.compressGaps,
        findings: 'open',
        ...(scopeId !== null ? { scope: scopeId } : {}),
      }),
    [session, version, file, view.axis, view.groupBy, view.zoom, view.compressGaps, scopeId, level, lens, labels], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const geometry = useMemo(() => projectTimeline(model, projectionOptionsOf(model)), [model]);
  const blocks = useMemo(() => (level === 'scene' ? undefined : blockBoxes(model, geometry)), [model, geometry, level]);
  const direction = model.direction;
  const ox = originX(direction);
  const narrative = model.axis.kind === 'narrative';
  const frames = useMemo(() => dayFrames(model), [model]);

  /* ----- pictures: the placements on bars, and the day pins above the axis (§9.1) ----- */
  const assetsVersion = session.assetsVersion();
  const pictures = useMemo(() => pictureIndex(session.state), [session, version, assetsVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const pins = useMemo(() => (level === 'scene' && !narrative ? picturePins(session.state, model) : []), [session, version, model, level, narrative]); // eslint-disable-line react-hooks/exhaustive-deps
  const pinLayout = useMemo(() => placePins(pins, { frames, width: geometry.width, direction, ox }, model.axis.pxPerDay), [pins, frames, geometry, direction, ox, model]);
  const pinEntries = pinLayout.entries;
  const pinBand = pinBandPx(pinLayout.rows);
  const bandRows = level === 'scene' && model.bands.length > 0 ? Math.min(2, 1 + Math.max(...model.bands.map((band) => band.depth))) : 0;
  const oy = HEADER_PX + (narrative ? bandRows * BAND_PX : 0) + pinBand;
  const contentH = blocks === undefined ? geometry.height : blocks.top + blocks.rows * ROW_PX;
  const canvasW = Math.max(geometry.width, 0) + GUTTER_PX;
  const canvasH = oy + Math.max(contentH, ROW_PX) + 24;

  const itemByKey = useMemo(() => new Map(model.items.map((item) => [item.key, item])), [model]);
  const placed = useMemo<Placed[]>(() => {
    if (blocks !== undefined) return blocks.blocks.map((entry) => ({ key: entry.block.id, box: shifted(entry.box, ox, oy) }));
    return geometry.items.map((entry) => ({ key: entry.key, box: shifted(entry.box, ox, oy) }));
  }, [blocks, geometry, ox, oy]);
  const boxByKey = useMemo(() => new Map(placed.map((entry) => [entry.key, entry.box])), [placed]);
  const lanes = useMemo(() => {
    if (blocks !== undefined) return [{ id: 'blocks', box: { x: 0, y: blocks.top + oy, w: canvasW, h: blocks.rows * ROW_PX } }];
    return geometry.lanes.map((lane) => ({ id: lane.id, box: shifted(lane.box, 0, oy) }));
  }, [blocks, geometry, oy, canvasW]);
  const grid = useMemo(() => gridOf(model, blocks?.blocks, labels.lane.all), [model, blocks, labels]);
  const laneLabel = useMemo(() => new Map(model.lanes.map((lane) => [lane.id, lane.label])), [model]);
  /** The codex entry a character lane is for, so its head can show the entry's portrait. */
  const laneCharacter = useMemo(() => new Map(model.lanes.filter((lane) => lane.key === 'character' && lane.value !== undefined).map((lane) => [lane.id, lane.value as string])), [model]);

  const [focusKey, setFocusKey] = useState<string | undefined>(undefined);
  const firstKey = grid.rows.find((row) => row.keys.length > 0)?.keys[0];
  const focused = focusKey !== undefined && grid.where.has(focusKey) ? focusKey : firstKey;
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [announcement, setAnnouncement] = useState('');
  const [highlight, setHighlight] = useState<string | null>(null);

  const rootRef = useRef<HTMLElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const dragGhost = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<Viewport>(FIRST_VIEWPORT);
  const [win, setWin] = useState<Rect>(() => drawWindow(FIRST_VIEWPORT, SCROLL_STEP));
  const pendingFocus = useRef<string | null>(null);
  const anchorRef = useRef<{ readingIndex: number; offsetX: number; offsetY: number } | null>(null);

  const announce = useCallback((text: string): void => {
    setAnnouncement((previous) => (previous === text ? `${text}\u200b` : text));
  }, []);

  const syncViewport = useCallback((): void => {
    const el = scrollRef.current;
    if (el === null) return;
    const next: Viewport = { x: el.scrollLeft, y: el.scrollTop, w: el.clientWidth, h: el.clientHeight };
    viewportRef.current = next;
    const wanted = drawWindow(next, SCROLL_STEP);
    setWin((previous) => (sameRect(previous, wanted) ? previous : wanted));
  }, []);
  useEffect(() => {
    const el = scrollRef.current;
    if (el === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncViewport);
    observer.observe(el);
    syncViewport();
    return () => observer.disconnect();
  }, [syncViewport, agenda]);

  const structure = `${view.axis}|${view.zoom}|${view.groupBy}|${scopeId ?? ''}|${direction}|${agenda}`;
  // A change of axis, zoom, group or scope puts the scene the writer was on back where it was; with none, the view starts at the
  // reading start of the book, which is the right-hand end of a right-to-left one.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el === null) return;
    const anchor = anchorRef.current;
    anchorRef.current = null;
    if (anchor !== null) {
      const target =
        blocks === undefined
          ? model.items.find((item) => item.readingIndex === anchor.readingIndex)
          : blocks.blocks.find((entry) => anchor.readingIndex >= entry.block.firstReading && anchor.readingIndex <= entry.block.lastReading)?.block;
      const key = target === undefined ? undefined : 'key' in target ? target.key : target.id;
      const box = key === undefined ? undefined : boxByKey.get(key);
      if (box !== undefined) {
        el.scrollTo({ left: Math.max(0, box.x - anchor.offsetX), top: Math.max(0, box.y - anchor.offsetY) });
        syncViewport();
        return;
      }
    }
    el.scrollTo({ left: direction === 'rtl' ? el.scrollWidth : 0, top: 0 });
    syncViewport();
  }, [structure]); // eslint-disable-line react-hooks/exhaustive-deps

  const rememberAnchor = (): void => {
    const key = focused;
    const box = key === undefined ? undefined : boxByKey.get(key);
    const item = key === undefined ? undefined : itemByKey.get(key);
    const reading = item?.readingIndex ?? blocks?.blocks.find((entry) => entry.block.id === key)?.block.firstReading;
    if (box === undefined || reading === undefined) {
      anchorRef.current = null;
      return;
    }
    anchorRef.current = { readingIndex: reading, offsetX: box.x - viewportRef.current.x, offsetY: box.y - viewportRef.current.y };
  };

  const change = (next: (state: TimelineViewState) => TimelineViewState): void => {
    rememberAnchor();
    setView(next);
  };

  /* ----- what is drawn ----- */
  const pinned = useMemo(() => (focused === undefined ? new Set<string>() : new Set([focused])), [focused]);
  const visible = useMemo(() => new Set(visibleKeys(placed, win, MAX_CHIPS, pinned)), [placed, win, pinned]);
  const visibleLaneBoxes = useMemo(() => {
    const focusLane = focused === undefined ? undefined : blocks !== undefined ? 'blocks' : itemByKey.get(focused)?.lane;
    const withRows = new Set(grid.rows.map((row) => row.id));
    return visibleLanes(
      lanes.filter((lane) => withRows.has(lane.id)),
      win,
      focusLane,
    );
  }, [lanes, grid, win, focused, blocks, itemByKey]);
  const rowIndexOf = useMemo(() => new Map(grid.rows.map((row, at) => [row.id, at + 1])), [grid]);

  const chipsByLane = useMemo(() => {
    const out = new Map<string, { key: string; box: Rect }[]>();
    for (const entry of placed) {
      if (!visible.has(entry.key)) continue;
      const lane = blocks !== undefined ? 'blocks' : (itemByKey.get(entry.key)?.lane as string);
      const list = out.get(lane);
      if (list === undefined) out.set(lane, [entry]);
      else list.push(entry);
    }
    return out;
  }, [placed, visible, blocks, itemByKey]);

  const activeDocId = session.view.activeDocId;
  const blockById = useMemo(() => new Map((blocks?.blocks ?? []).map((entry) => [entry.block.id, entry.block])), [blocks]);

  /* ----- moving focus ----- */
  const [, setFocusTick] = useState(0);
  const revealBox = useCallback((box: Rect): void => {
    const el = scrollRef.current;
    const target = el === null ? undefined : scrollToReveal(box, viewportRef.current, REVEAL_MARGIN);
    if (el !== null && target !== undefined) el.scrollTo({ left: target.x ?? el.scrollLeft, top: target.y ?? el.scrollTop });
  }, []);

  const goTo = useCallback(
    (key: string, from?: string): void => {
      setFocusKey(key);
      const box = boxByKey.get(key);
      if (box !== undefined) revealBox(box);
      pendingFocus.current = key;
      const crossed = foldsBetween(model, from === undefined ? undefined : itemByKey.get(from), itemByKey.get(key));
      if (crossed.length > 0) announce(crossed.map((fold) => fold.a11yLabel).join('. '));
      setFocusTick((tick) => tick + 1);
    },
    [announce, itemByKey, model, boxByKey, revealBox],
  );

  useLayoutEffect(() => {
    const key = pendingFocus.current;
    if (key === null) return;
    const root = rootRef.current;
    if (root === null) return;
    for (const el of root.querySelectorAll<HTMLElement>('[data-key]')) {
      if (el.dataset['key'] === key) {
        pendingFocus.current = null;
        el.focus({ preventScroll: true });
        return;
      }
    }
  });

  /* ----- follow the editor (§4.6) ----- */
  useEffect(() => {
    if (!view.followEditor || activeDocId === null || agenda || blocks !== undefined) return;
    const root = rootRef.current;
    if (root !== null && root.contains(document.activeElement)) return;
    const item = model.items.find((candidate) => candidate.nodeId === activeDocId && boxByKey.has(candidate.key));
    const box = item === undefined ? undefined : boxByKey.get(item.key);
    if (box !== undefined && !intersects(box, viewportRef.current)) revealBox(box);
  }, [activeDocId, view.followEditor]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ----- "Show on timeline" from the Findings tab ----- */
  // A request leaves the Agenda, comes down to scene zoom and drops a narrowing scope, so the scene it names can be on screen. This is
  // state adjusted while rendering, which React runs again at once: no frame shows the old view after the writer asked to see a scene.
  const [seenRequest, setSeenRequest] = useState(0);
  if (focusRequest !== null && focusRequest.serial !== seenRequest) {
    setSeenRequest(focusRequest.serial);
    setHighlight(focusRequest.findingId);
    setView((state) => ({
      ...state,
      agenda: false,
      scope: null,
      zoom: levelOfZoom(state.zoom) === 'scene' ? state.zoom : defaultZoom(state.axis),
    }));
  }
  useEffect(() => {
    if (focusRequest === null || agenda || level !== 'scene') return;
    const handle = window.setTimeout(() => {
      const target = targetForDocs(model, focusRequest.docIds);
      if (target === undefined) {
        announce(t`That finding is about a scene that is not on the timeline, so there is nothing to show.`);
        onFocusHandled();
        return;
      }
      const title = target.title;
      if (grid.where.has(target.key)) goTo(target.key);
      else {
        pendingFocus.current = target.key;
        setFocusTick((tick) => tick + 1);
      }
      announce(t`Showing “${{ title }}” on the timeline.`);
      onFocusHandled();
    }, 0);
    return () => window.clearTimeout(handle);
  }, [focusRequest, model, agenda, level]); // eslint-disable-line react-hooks/exhaustive-deps
  /* ----- proposals: what the gestures, the Agenda and the quick actions add to the tray (§4) ----- */
  const proposals = useProposals(session);
  const rows = proposals.tray.set.rows;
  // The tray unmounts with its last row, and focus on one of its buttons goes to <body> with it. Keyboard and screen-reader
  // users are put back where they were working: the focused scene, or the Agenda when it is showing.
  const trayHadFocus = useRef(false);
  const trayRowCount = rows.length;
  useEffect(() => {
    if (trayRowCount > 0 || !trayHadFocus.current) return;
    trayHadFocus.current = false;
    const root = rootRef.current;
    const active = document.activeElement;
    if (root === null || (active !== null && active !== document.body && root.contains(active))) return;
    const cell = agenda || focused === undefined ? undefined : Array.from(root.querySelectorAll<HTMLElement>('[data-key]')).find((el) => el.dataset['key'] === focused);
    (cell ?? document.getElementById('tl-agenda'))?.focus({ preventScroll: true });
  }, [trayRowCount]); // eslint-disable-line react-hooks/exhaustive-deps
  const itemsByNode = useMemo(() => {
    const map = new Map<string, TimelineItem>();
    for (const item of model.items) if (!map.has(item.nodeId)) map.set(item.nodeId, item);
    return map;
  }, [model]);
  /** The pin rows of the tray by placement. */
  const pinRowOf = useMemo(() => new Map(rows.filter((row): row is PinRow => row.kind === 'pin').map((row) => [row.linkId, row])), [rows]);
  const ghostContext = useMemo<GhostContext>(
    () => ({
      model,
      frames,
      width: geometry.width,
      direction,
      ox,
      boxOf: (key) => boxByKey.get(key),
      laneTop: (laneId) => lanes.find((lane) => lane.id === laneId)?.box.y,
      rowPx: ROW_PX,
    }),
    [model, frames, geometry, direction, ox, boxByKey, lanes],
  );
  const proposedBy = useMemo(() => proposedByOf(rows), [rows]);
  const ghosts = useMemo(() => (sceneLevel ? ghostsOf(rows, { ghost: ghostContext, narrative, itemsByNode, pinEntries }) : []), [rows, sceneLevel, ghostContext, narrative, itemsByNode, pinEntries]);
  const pinsDrawn = useMemo(() => [...pinEntries.values()].filter((entry) => intersects(entry.rect, win)).slice(0, 80), [pinEntries, win]);
  const ghostsDrawn = useMemo(() => ghosts.filter((ghost) => intersects(ghost.box, win)).slice(0, 120), [ghosts, win]);
  const offscreenRows = useMemo(() => {
    const seen = new Set<string>();
    const shown = new Set(ghosts.filter((ghost) => intersects(ghost.box, win)).map((ghost) => ghost.rowId));
    for (const ghost of ghosts) if (!shown.has(ghost.rowId)) seen.add(ghost.rowId);
    return [...seen];
  }, [ghosts, win]);
  const showOffscreen = (): void => {
    const target = ghosts.find((ghost) => ghost.rowId === offscreenRows[0]);
    if (target !== undefined) revealBox(target.box);
  };

  const hasOpenRows = rows.length > 0;
  useEffect(() => {
    if (!hasOpenRows) return;
    const warn = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasOpenRows]);

  const edits = timelineEdits({ session, proposals, pinRowOf, selected, lens, announce });
  const [lightbox, setLightbox] = useState<OpenedPicture | null>(null);
  const closeLightbox = useCallback(() => setLightbox(null), []);

  const toggle = (nodeId: string): void => setSelected((now) => toggled(now, nodeId));
  const zoomInto = (nodeId: string): void => {
    change((state) => ({ ...state, scope: nodeId === 'manuscript' ? state.scope : nodeId, zoom: defaultZoom(state.axis) }));
  };
  const openKey = (key: string): void => {
    const item = itemByKey.get(key);
    if (item !== undefined) onOpenDocument(item.nodeId);
    else {
      const block = blockById.get(key);
      if (block !== undefined) zoomInto(block.nodeId);
    }
  };
  const openFindingsFor = (item: TimelineItem): void => {
    const group = badgeOf(item.findings)?.groups[0];
    if (group !== undefined) onOpenFindings(group);
  };

  const drag = useTimelineDrag({ session, scrollRef, ghostRef: dragGhost, ghost: ghostContext, geometry, lanes, rows, placed, visible, itemByKey, selected, pinEntries, agenda, sceneLevel, edits, announce });
  const keys = useTimelineKeys({
    session,
    model,
    grid,
    itemByKey,
    pinRowOf,
    proposals,
    edits,
    focused,
    agenda,
    rootRef,
    announce,
    goTo,
    openKey,
    toggle,
    zoom: (to) => change((state) => ({ ...state, zoom: stepZoom(state.axis, state.zoom, to) })),
    onOpenFindings,
  });

  const frame = useMemo<DrawFrame>(() => ({ model, geometry, boxByKey, win, ox, oy, overlays: view.overlays }), [model, geometry, boxByKey, win, ox, oy, view.overlays]);
  const chipContext: ChipContext = {
    session,
    assetsVersion,
    language,
    lens,
    labels,
    focused,
    selected,
    activeDocId,
    proposedBy,
    pictures,
    barThumbs: view.zoom === 'day' && !narrative,
    drag,
    onFocusKey: setFocusKey,
    onSelect: (nodeId, add) => {
      if (add) toggle(nodeId);
      else setSelected(new Set([nodeId]));
    },
    onOpen: onOpenDocument,
    onZoomInto: zoomInto,
    onOpenFindings: openFindingsFor,
    onLightbox: setLightbox,
  };

  const detailItem = focused === undefined ? undefined : itemByKey.get(focused);
  const detailBlock = focused === undefined ? undefined : blockById.get(focused);

  const povName = useCallback(
    (id: string): string => (id === '' ? '' : (session.state.manifest.codex?.find((entry) => entry.id === id)?.name ?? id)),
    [session, version], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const povChoices = useMemo(
    () => povCandidates(session.mentions.entriesOf(session.state), language).map((entry) => ({ id: entry.id, name: entry.name })),
    [session, version, language], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const agendaEdit: AgendaEdit = {
    rowOf: (nodeId) => {
      const row = rows.find((candidate): candidate is MetaRow => candidate.kind === 'meta' && candidate.nodeId === nodeId);
      return row === undefined ? undefined : { row, number: rows.indexOf(row) + 1 };
    },
    declared: (nodeId) => declaredOf(session.state, nodeId),
    povChoices,
    onMeta: (nodeId, intent) => {
      proposals.meta(nodeId, intent, 'agenda');
      edits.said();
    },
  };

  /* ----- Save image (§8): a browser-only PNG; the file is never written to the project ----- */
  const [savingImage, setSavingImage] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const saveImage = (): void => {
    if (savingImage) return;
    setSavingImage(true);
    setImageError(null);
    void saveTimelineImage({ state: session.state, scopeId }).then((outcome) => {
      setSavingImage(false);
      if (outcome.ok) {
        const name = outcome.filename;
        announce(t`Saved the timeline image as “${{ name }}”.`);
      } else setImageError(outcome.message);
    });
  };

  /* ----- render ----- */
  const skipToAgenda = (): void => {
    setView((state) => ({ ...state, agenda: true }));
    window.setTimeout(() => document.getElementById('tl-agenda')?.focus(), 0);
  };

  if (model.stats.scenes === 0 && scopeId === null) {
    return (
      <section className="tl" aria-label={t`Timeline`} data-testid="timeline-view" data-panel-state="empty">
        <EmptyState title={t`No scenes to place yet`}>
          <Trans>Write a scene in the manuscript, and the timeline shows it. Scenes with a day sit on the story axis, and the rest wait on a shelf.</Trans>
        </EmptyState>
      </section>
    );
  }

  const gridLabel = t`Timeline, ${{ axis: AXIS_NAME[model.axis.kind]() }}, ${{ group: GROUP_PHRASE[model.options.groupBy]() }}`;
  const emptyStory = model.axis.kind !== 'narrative' && model.stats.scheduled === 0;

  return (
    <section
      className="tl"
      aria-label={t`Timeline`}
      data-testid="timeline-view"
      data-panel-state="ready"
      data-direction={direction}
      data-axis={model.axis.kind}
      data-level={level}
      ref={rootRef}
      onKeyDown={keys.onRootKeyDown}
      onFocus={(event) => {
        trayHadFocus.current = (event.target as HTMLElement).closest('#tl-tray') !== null;
      }}
    >
      {agenda ? null : (
        <button type="button" className="tl-skip" onClick={skipToAgenda}>
          <Trans>Skip to the Agenda</Trans>
        </button>
      )}
      <TimelineControls
        view={view}
        agenda={agenda}
        scheduled={model.stats.scheduled}
        total={model.stats.scenes}
        scopes={scopes}
        scope={scopeId}
        onAxis={(axis: TimelineAxis) => change((state) => withAxis(state, axis))}
        onZoom={(zoom: Zoom) => change((state) => ({ ...state, zoom: zoomForAxis(state.axis, zoom) }))}
        onGroupBy={(groupBy) => change((state) => ({ ...state, groupBy, overlays: { ...state.overlays, presence: groupBy === 'character' ? (state.groupBy === 'character' ? state.overlays.presence : model.stats.presenceDefaultOn) : false } }))}
        onScope={(scope) => change((state) => ({ ...state, scope }))}
        onCompress={(compressGaps) => change((state) => ({ ...state, compressGaps }))}
        onOverlay={(key: keyof TimelineOverlays, on) => setView((state) => ({ ...state, overlays: { ...state.overlays, [key]: on } }))}
        onFollow={(followEditor) => setView((state) => ({ ...state, followEditor }))}
        onAgenda={(on) => setView((state) => ({ ...state, agenda: on }))}
        onSaveImage={saveImage}
        savingImage={savingImage}
        onCalendar={() => setCalendarOpen(true)}
      />
      {calendarOpen ? <CalendarDialog session={session} lensOptions={lensOptions} onClose={() => setCalendarOpen(false)} /> : null}
      {chosen.source === 'day' && chosen.problems.length > 0 ? (
        <p className="form-message is-error" role="status" data-testid="timeline-calendar-problem">
          <Trans>This project's calendar cannot be used, so days show as day numbers. Open Calendar to see what to fix.</Trans>
        </p>
      ) : null}
      {imageError === null ? null : (
        <p className="form-message is-error" role="alert" data-testid="timeline-image-error">
          {imageError}
        </p>
      )}
      <div className="visually-hidden" role="status" aria-live="polite" data-testid="timeline-live">
        {announcement}
      </div>
      {agenda ? (
        <Agenda
          model={model}
          lens={lens}
          labels={labels}
          language={language}
          povName={povName}
          activeDocId={activeDocId}
          onOpen={onOpenDocument}
          onOpenFindings={onOpenFindings}
          edit={agendaEdit}
        />
      ) : (
        <>
          {emptyStory ? (
            <p className="tl-empty" role="note">
              <Trans>No scene has a day yet. Give a scene a day in the Inspector, or ask the agent to propose days from the text. Until then the scenes wait on the shelf below, or switch to reading order.</Trans>
            </p>
          ) : null}
          <div className="tl-stage">
            <div className="tl-scroll" dir="ltr" ref={scrollRef} onScroll={syncViewport} onPointerDown={drag.onScrollPointerDown} data-testid="timeline-scroll">
              <div className="tl-canvas" style={{ inlineSize: canvasW, blockSize: canvasH }}>
                <TimelineDrawing
                  frame={frame}
                  sceneLevel={sceneLevel}
                  canvasW={canvasW}
                  canvasH={canvasH}
                  contentH={contentH}
                  labels={labels}
                  language={language}
                  ghosts={ghostsDrawn}
                  highlight={highlight}
                  onOpenFindings={onOpenFindings}
                />
                {pinsDrawn.length === 0 ? null : (
                  <div role="group" className="tl-pins" aria-label={t`Pictures pinned to a day`} data-testid="timeline-pins">
                    {pinsDrawn.map((entry) => (
                      <PinMarker key={entry.pin.linkId} entry={entry} proposed={pinRowOf.get(entry.pin.linkId)} marked={keys.markedPins.has(entry.pin.linkId)} ctx={chipContext} keys={keys} />
                    ))}
                  </div>
                )}
                <div role="grid" aria-label={gridLabel} aria-rowcount={grid.rows.length} className="tl-grid" onKeyDown={keys.onGridKeyDown} data-testid="timeline-grid">
                  {visibleLaneBoxes.map((lane) => {
                    const row = grid.rows[(rowIndexOf.get(lane.id) as number) - 1];
                    const label = blocks !== undefined ? labels.lane.all : (laneLabel.get(lane.id) ?? '');
                    const chips = chipsByLane.get(lane.id) ?? [];
                    return (
                      <div
                        key={lane.id}
                        role="row"
                        aria-rowindex={rowIndexOf.get(lane.id)}
                        className="tl-row"
                        data-lane={lane.id}
                        style={{ transform: `translateY(${lane.box.y}px)`, inlineSize: canvasW, blockSize: lane.box.h }}
                      >
                        <div role="rowheader" className="tl-rowhead">
                          {laneCharacter.has(lane.id) && blocks === undefined ? (
                            <LanePortrait session={session} version={assetsVersion} record={portraitOf(session.state, laneCharacter.get(lane.id) as string)} name={label} />
                          ) : null}
                          <UserText value={label} lang={language} />
                        </div>
                        {chips.map((entry) => {
                          const item = itemByKey.get(entry.key);
                          if (item !== undefined) return <SceneChip key={entry.key} entry={entry} laneY={lane.box.y} ctx={chipContext} item={item} />;
                          const block = blockById.get(entry.key);
                          return block === undefined || row === undefined ? null : <BlockChip key={entry.key} entry={entry} laneY={lane.box.y} ctx={chipContext} block={block} />;
                        })}
                      </div>
                    );
                  })}
                </div>
                {ghostsDrawn.map((ghost) => (
                  <div
                    key={ghost.id}
                    className={`tl-ghost${ghost.suggestion ? ' is-suggestion' : ''}`}
                    aria-hidden="true"
                    data-row={ghost.rowId}
                    style={boxStyle(ghost.box.x, ghost.box.y, ghost.box.w, ghost.box.h)}
                  >
                    <span className="tl-pnum">{ghost.number}</span>
                  </div>
                ))}
                <div className="tl-drag-ghost" aria-hidden="true" hidden ref={dragGhost} data-testid="timeline-drag-ghost" />
              </div>
            </div>
          </div>
          <div className="tl-detail" role="group" aria-label={t`The focused scene`} data-testid="timeline-detail">
            {detailItem !== undefined ? (
              <>
                <p className="tl-detail-text">{accessibleText(detailItem.a11yLabel)}</p>
                <button type="button" className="button" onClick={() => onOpenDocument(detailItem.nodeId)}>
                  <Trans>Open scene</Trans>
                </button>
                {detailItem.findings.length > 0 ? (
                  <button type="button" className="button" onClick={() => openFindingsFor(detailItem)}>
                    <Trans>Open in Findings</Trans>
                  </button>
                ) : null}
                <TimelineMedia model={model} nodeId={detailItem.nodeId} language={language} onOpen={onOpenDocument} />
                <ScenePictures session={session} version={assetsVersion} pictures={pictures.of(detailItem.nodeId)} onOpen={setLightbox} />
              </>
            ) : detailBlock !== undefined ? (
              <>
                <p className="tl-detail-text">{accessibleText(detailBlock.label)}</p>
                <button type="button" className="button" onClick={() => zoomInto(detailBlock.nodeId)}>
                  <Trans>Zoom into this</Trans>
                </button>
              </>
            ) : (
              <>
                <p className="tl-detail-text muted">
                  <Trans>Arrow keys move between scenes. Enter opens a scene, Space marks it, and F opens its findings. Alt and the arrow keys propose a new day.</Trans>
                </p>
                <TimelineMedia model={model} nodeId={undefined} language={language} onOpen={onOpenDocument} />
              </>
            )}
            <SceneChanges
              session={session}
              proposals={proposals}
              model={model}
              lens={lens}
              labels={labels}
              language={language}
              item={detailItem}
              marked={selected}
              announce={announce}
              request={keys.placeRequest}
            />
          </div>
          <TimelineShelf
            model={model}
            labels={labels}
            language={language}
            selected={selected}
            activeDocId={activeDocId}
            focusKey={focused}
            onFocusKey={setFocusKey}
            onToggle={(nodeId) => {
              if (drag.clickAllowed()) toggle(nodeId);
            }}
            onOpen={onOpenDocument}
            onOpenAgenda={() => setView((state) => ({ ...state, agenda: true }))}
            onGrab={drag.onShelfPointerDown}
          />
        </>
      )}
      <TimelineTray
        session={session}
        proposals={proposals}
        model={model}
        lens={lens}
        labels={labels}
        language={language}
        povName={povName}
        offscreen={agenda ? 0 : offscreenRows.length}
        onShowOffscreen={showOffscreen}
        announce={announce}
        onApplied={() => setSelected(new Set())}
      />
      {lightbox === null ? null : <PictureLightbox session={session} version={assetsVersion} opened={lightbox} onClose={closeLightbox} />}
      <span hidden data-budget={DOM_BUDGET} />
    </section>
  );
}
