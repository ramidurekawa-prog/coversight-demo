'use client';

import { Button } from '../../kit';
import { ToastConnectionLine } from '../live';
import { useCv, cvMoney, CV_D, CV_ROOM, Pill, Callout, PageHead } from '../core';
import { feedHealth } from '../../../lib/data/model';
import { useEngine, engine } from '../../engine';
import { AsOf, Empty, Failed } from '../states';
import { sourcesState } from '../../../lib/data/page/inputs';
import s from './inputs.module.css';

/* What waits when a feed goes stale: the decisions the pages hold on it (states.jsx feedHold callers, lib/client/backend.js HELD_WHEN_STALE). */
const HOLDS = {
  Toast: 'Menu price approvals, staff coaching steps, giveaway, table, sales channel and food-used moves',
  'Kitchen display': 'Kitchen speed trials',
  Invoices: 'Supplier price and food-used moves',
  'Inventory counts': 'Food-used moves',
  'Delivery statements': 'Sales channel moves',
  Waitlist: 'Table moves',
};

/* ================================================================ Sources */
function CvSources() {
  const cv = useCv();
  const eng = useEngine();
  const refreshFailed = !!eng.refresh?.failedAt;
  /* A Toast export more than 8 days old is stale, whatever else is true. */
  const age = (end) => Math.round((Date.now() - Date.parse(`${end}T23:59:59Z`)) / 864e5);
  const CV_FEEDS = CV_D.feeds.map((f) => (f.dataEnd && age(f.dataEnd) > 8 ? { ...f, state: 'stale', note: `The newest week is ${age(f.dataEnd)} days old. Tests pause until the next export is uploaded.` } : f));
  const health = feedHealth(CV_FEEDS);
  const fixes = CV_FEEDS.filter((f) => f.risk > 0);
  const total = CV_FEEDS.reduce((s, f) => s + f.risk, 0);
  const tone = { healthy: ["good", "CircleCheck", "Healthy"], stale: ["warn", "Clock", "Stale"], partial: ["warn", "CircleDot", "Partial"], off: ["neutral", "CircleMinus", "Not connected"] };
  /* What the page can honestly say: a room with nothing coming in is never told its feeds are "up to date". */
  const view = sourcesState({ health, refreshFailed, blank: !!CV_D.blank, ownBase: !!CV_D.room?.ownBase, typedDays: (CV_D.room?.days || []).length, total });
  if (view.state === 'nothing') {
    return (
      <div className={`cv-page ${s.touch}`}>
        <PageHead over={CV_ROOM.name} q={view.q} sub={view.sub} />
        <Empty title="No feed is connected for this restaurant" action={{ label: 'Add today’s numbers', onClick: () => cv.go('inputs') }}>
          Type in a day&apos;s sales, guests and labor, drop a file, or <button className="cv-link" onClick={() => cv.go('connect')}>connect your POS</button>. Each feed shows up here, with when it last brought in data, as soon as it starts.
        </Empty>
      </div>
    );
  }
  return (
    <div className={`cv-page ${s.touch}`}>
      <PageHead over={CV_ROOM.name} q={view.q} sub={view.sub} />
      {refreshFailed && <Failed what="the latest feed status" kept={`What’s below is from ${eng.refresh.syncedAt ? 'the last good check' : 'before the refresh'}, so a feed may have stopped since. Decisions that need current data wait until this loads.`} onRetry={() => engine.hydrate()} />}
      <AsOf at={eng.refresh?.syncedAt ?? undefined} label="Feeds checked" />
      {!CV_D.room?.ownBase && <ToastConnectionLine />}
      {/* With nothing connected there is no money at risk to count: no tiles, never a $0. */}
      {view.state !== 'typed' && <div className="cv-grid g3">
        <div className="cv-card" style={{ gap: 6 }}><span className="cv-xs cv-faint">Need updating</span><span className="cv-fig md">{health.stale} of {health.total}</span><span className="cv-xs cv-faint">{[`${health.healthy} healthy`, health.partial && `${health.partial} partial`, health.off && `${health.off} not connected`].filter(Boolean).join(" · ")}</span></div>
        {/* A room on its own data has no findings priced on a feed yet: its risk is not measured, so it is not shown as $0. */}
        {!CV_D.room?.ownBase && <div className="cv-card" style={{ gap: 6 }}><span className="cv-xs cv-faint">Weekly value at risk</span><span className="cv-fig md cv-exp">{cvMoney(total)}</span><span className="cv-xs cv-faint">counted once across feeds</span></div>}
        {!CV_D.room?.ownBase && <div className="cv-card" style={{ gap: 6 }}><span className="cv-xs cv-faint">Fixes that clear it</span><span className="cv-fig md">{fixes.length}</span><span className="cv-xs cv-faint">{fixes.length ? "each one below" : "nothing at risk"}</span></div>}
      </div>}
      <section className="cv-card flush" data-agent-here="sources" data-agent-label="Show me which" aria-label="Your feeds">
        {CV_FEEDS.map((f, i) => {
          const [t, ic, lb] = tone[f.state];
          return (
            <div key={f.name} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 14, padding: "14px 18px", borderTop: i ? "1px solid var(--border)" : 0, alignItems: "center" }}>
              <div className="cv-col" style={{ gap: 4 }}>
                <div className="cv-row" style={{ gap: 8 }}><span style={{ fontWeight: 600 }}>{f.name}</span><Pill tone={t} icon={ic}>{lb}</Pill><span className="cv-xs cv-faint">Last success: {f.last}</span></div>
                <span className="cv-small cv-muted">{f.what}{f.note ? `. ${f.note}` : ""}</span>
                {f.state === "stale" && HOLDS[f.name] && <span className="cv-small"><b>On hold until it updates:</b> {HOLDS[f.name]}.</span>}
              </div>
              <div className="cv-row" style={{ justifyContent: "flex-end" }}>
                {f.risk > 0 && <span className="cv-num cv-exp" style={{ fontWeight: 600 }}>{cvMoney(f.risk)}/wk at risk</span>}
                {f.manual && <Pill tone="info" icon="PencilLine">Manual</Pill>}
                {f.fix && f.input && <Button size="sm" variant={f.risk || f.state === "stale" ? "primary" : "secondary"} onClick={() => cv.go("inputs", f.input === "toast" ? undefined : { kind: f.input })}>{f.fix}</Button>}
                {f.fix && !f.input && <Button size="sm" variant="secondary" onClick={() => cv.go("connect")}>How to connect</Button>}
              </div>
            </div>
          );
        })}
      </section>
      <Callout icon="Info">There&apos;s no overall completeness score here on purpose: a single percentage hides a feed that stopped three weeks ago. Each feed says when it last brought in data.</Callout>
    </div>
  );
}

export { CvSources };
