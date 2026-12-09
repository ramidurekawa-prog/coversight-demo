'use client';

// What each figure is complete through, read the same on Today, Service and
// Connections (lib/data/freshness.js). Sous reads the same answer as a fact.
import { Button } from '../kit';
import { useCv, CV_D, Callout, Pill } from './core';
import { roomNow } from '../../lib/data/room-clock.js';
import { behind, freshness } from '../../lib/data/freshness.js';

const day = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const when = (at) => (at ? new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : null);

/** The rows for the room in view, on its business day; none for the sample, which runs on its own pinned week. */
export function useFreshness() {
  const through = CV_D.dataThrough || {};
  if (!Object.keys(through).length) return [];
  return freshness(through, roomNow(CV_D.room).date);
}

/** A line for Today and Service: shown only while a figure is missing days, with the one thing to do. */
export function MissingDays() {
  const cv = useCv();
  const late = behind(useFreshness());
  if (!late.length) return null;
  return (
    <div data-testid="missing-days">
      <Callout tone="warn" icon="Clock">
        {late.map((r) => r.say).join(' ')}{late.some((r) => r.missing) ? ` Figures that read ${late.length === 1 ? 'it' : 'them'} stop at that day.` : ''}{' '}
        {late[0].state === 'failing'
          ? <Button size="sm" variant="secondary" onClick={() => cv.go('connect')}>Check the Toast connection</Button>
          : <Button size="sm" variant="secondary" onClick={() => cv.go('inputs', late[0].source === 'Toast' ? undefined : { kind: 'days' })}>{late[0].source === 'Toast' ? 'Upload the latest export' : 'Add the missing days'}</Button>}
      </Callout>
    </div>
  );
}

/** Connections: every figure with what it is complete through and when its source last came in. */
export function CompleteThrough() {
  const rows = useFreshness();
  if (!rows.length) return null;
  const tone = { current: ['good', 'Complete'], behind: ['warn', 'Days missing'], failing: ['warn', 'Sync failed'], none: ['neutral', 'No source'] };
  return (
    <section className="cv-card flush" aria-label="What each figure is complete through" data-testid="complete-through">
      {rows.map((r, i) => (
        <div key={r.k} className="cv-row" style={{ gap: 10, padding: '12px 18px', borderTop: i ? '1px solid var(--border)' : 0, flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 600, minWidth: 90 }}>{r.label}</span>
          <Pill tone={tone[r.state][0]}>{tone[r.state][1]}</Pill>
          <span className="cv-small">{r.through ? `Complete through ${day(r.through)}${r.missing ? `, ${r.missing} day${r.missing === 1 ? '' : 's'} missing` : ''}` : 'Nothing has come in yet'}</span>
          {r.source && <span className="cv-xs cv-faint">{r.source}{when(r.at) ? `, last came in ${when(r.at)}` : ''}</span>}
        </div>
      ))}
    </section>
  );
}
