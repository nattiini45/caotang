/**
 * The AV episode view's timed reading (av-script.md §2): each parsed segment drawn in writing order — spoken lines,
 * narration, unspoken text and cues, with the speaker, modifiers, coverage marks and timings. Pure rendering:
 * ScriptView owns the draft, the tabs and the keys; the timings are the parser's and script-view-model's.
 */

import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';

import type { ScriptCue, ScriptLine, ScriptSegment } from '@caotang/script';

import type { CoveringShot } from '../coverage-model.js';
import { cueOffsetHasEstimate, durationIso, episodeRows, scriptClock, segmentHasEstimate, type EpisodeRow } from '../script-view-model.js';

/* lingui-set comment="The AV episode view. Interpolated values: title is the episode's own title; line is a source line number; message is a parser notice; rate, timed and total are numbers." */
export function untimedSentence(count: number): string {
  return t`${plural(count, { one: '# segment is untimed and is left out of the total.', other: '# segments are untimed and are left out of the total.' })}`;
}

export function SegmentView({ segment, startEstimated, codexNames, coverageByLine }: { readonly segment: ScriptSegment; readonly startEstimated: boolean; readonly codexNames: ReadonlyMap<string, string>; readonly coverageByLine: ReadonlyMap<number, readonly CoveringShot[]> }): ReactNode {
  const estimated = segmentHasEstimate(segment);
  return (
    <section className="av-segment" aria-label={segment.title === '' ? undefined : segment.title}>
      <header className="av-segment-head">
        <h3>{segment.title === '' ? <Trans>Opening</Trans> : segment.title}</h3>
        <div className="av-segment-time">
          {segment.startSec === undefined ? null : <Time seconds={segment.startSec} label={<Trans>segment start</Trans>} estimated={startEstimated} prefix={<Trans>start</Trans>} />}
          {segment.durationSec === undefined ? (
            <span className="badge av-untimed"><Trans>Untimed</Trans></span>
          ) : (
            <Time seconds={segment.durationSec} label={<Trans>segment duration</Trans>} estimated={estimated} prefix={<Trans>duration</Trans>} />
          )}
        </div>
      </header>
      {segment.lines.length === 0 && segment.cues.length === 0 ? (
        <p className="muted"><Trans>No lines yet.</Trans></p>
      ) : (
        <ol className="av-rows">
          {episodeRows(segment).map((row) => <RowView key={`${row.kind}-${row.bodyLine}`} row={row} segment={segment} codexNames={codexNames} coverageByLine={coverageByLine} />)}
        </ol>
      )}
    </section>
  );
}

function RowView({ row, segment, codexNames, coverageByLine }: { readonly row: EpisodeRow; readonly segment: ScriptSegment; readonly codexNames: ReadonlyMap<string, string>; readonly coverageByLine: ReadonlyMap<number, readonly CoveringShot[]> }): ReactNode {
  if (row.kind === 'cue') return <CueView cue={row.cue} offsetEstimated={cueOffsetHasEstimate(segment, row.cue)} coverage={coverageByLine.get(row.cue.line) ?? []} />;
  return <LineView line={row.line} codexNames={codexNames} coverage={coverageByLine.get(row.line.line) ?? []} />;
}

function speakerOf(line: ScriptLine, codexNames: ReadonlyMap<string, string>): string {
  const resolved = line.speaker === undefined ? undefined : (codexNames.get(line.speaker) ?? line.speaker);
  if (line.kind === 'narration') return resolved ?? t`Narration`;
  return resolved ?? line.label ?? '';
}

function LineView({ line, codexNames, coverage }: { readonly line: ScriptLine; readonly codexNames: ReadonlyMap<string, string>; readonly coverage: readonly CoveringShot[] }): ReactNode {
  if (line.kind === 'text') {
    return (
      <li className="av-row is-text">
        <div className="av-row-body">
          <p>{line.text}</p>
          <CoverageMarks shots={coverage} />
        </div>
      </li>
    );
  }
  return (
    <li className="av-row is-line">
      <div className="av-row-body">
        <p className="av-speaker">{speakerOf(line, codexNames)}</p>
        {line.modifiers.length === 0 ? null : <p className="av-modifiers">{line.modifiers.join(' · ')}</p>}
        <p className="av-text">{line.text}</p>
        <CoverageMarks shots={coverage} />
      </div>
      {line.durationSec === undefined ? null : <Time seconds={line.durationSec} label={<Trans>line duration</Trans>} estimated={!line.declared} />}
    </li>
  );
}

function CoverageMarks({ shots }: { readonly shots: readonly CoveringShot[] }): ReactNode {
  if (shots.length === 0) return null;
  return (
    <p className="av-coverage">
      <span className="visually-hidden"><Trans>Covered by</Trans> </span>
      {shots.map((shot) => (
        <span key={shot.id} className="badge av-covered" title={shot.title}>
          {shot.number === undefined ? shot.title : t`Shot ${{ number: shot.number }}`}
        </span>
      ))}
    </p>
  );
}

function CueView({ cue, offsetEstimated, coverage }: { readonly cue: ScriptCue; readonly offsetEstimated: boolean; readonly coverage: readonly CoveringShot[] }): ReactNode {
  return (
    <li className="av-row is-cue">
      <div className="av-row-body">
        <p className="av-cue-kind">{cue.kind}</p>
        {cue.modifiers.length === 0 ? null : <p className="av-modifiers">{cue.modifiers.join(' · ')}</p>}
        <p className="av-text">{cue.text}</p>
        {cue.under ? <p className="av-under"><Trans>under the speech</Trans></p> : null}
        <CoverageMarks shots={coverage} />
      </div>
      <div className="av-cue-times">
        <Time seconds={cue.atSec} label={<Trans>cue offset</Trans>} estimated={offsetEstimated} prefix={<Trans>at</Trans>} />
        {cue.forSec === undefined ? null : <Time seconds={cue.forSec} label={<Trans>cue duration</Trans>} prefix={<Trans>for</Trans>} />}
      </div>
    </li>
  );
}

function Time({ seconds, label, estimated = false, prefix }: { readonly seconds: number; readonly label: ReactNode; readonly estimated?: boolean; readonly prefix?: ReactNode }): ReactNode {
  return (
    <time className="av-time" dateTime={durationIso(seconds)} data-estimated={estimated || undefined}>
      {estimated ? <span className="visually-hidden"><Trans>estimated</Trans> </span> : null}
      {prefix === undefined ? null : <span className="av-time-prefix">{prefix} </span>}
      {estimated ? <span aria-hidden="true">≈</span> : null}{scriptClock(seconds)}
      <span className="visually-hidden"> {label}</span>
    </time>
  );
}
