'use client';

import * as React from 'react';
import { Button, Icon, Tabs } from '../../kit';
import { useEngine } from '../../engine';
import { useCv, cvMoney, CV_LOCS, CV_PROOF, Claim, Pill, CV_OUTCOME, Callout, PageHead, SampleNote } from '../core';
import { ShadowSaved, Switchback } from '../brain-ui';
import { AsOf, Failed, ListState, fetchJson, useList, useLoad } from '../states';
import { LiveRecord } from '../issued';
import { billable } from '../../../lib/data/billing.js';
import { scorecardOpen } from '../../../lib/data/scorecard.js';

/* Coversight — proof surfaces: Proof, Verification packet, Accountant, Savings ledger,
   Comparison, Sources, System. */

/* ================================================================ Proof */
const roomTabs = () => [{ value: "all", label: "All locations" }, ...CV_LOCS.filter((l) => l.id !== "all").map((l) => ({ value: l.id, label: l.short }))];
/* Plain words for each result (simulated-user test #37, #93): four buckets, each with its outcome kinds. */
const BUCKETS = [
  { k: "proven", label: "Proven", kinds: ["verified", "limited"], fill: "var(--money-up)" },
  { k: "testing", label: "Still testing", kinds: ["testing"], fill: "var(--fg-2)" },
  { k: "failed", label: "Didn’t work", kinds: ["reversed", "inconclusive"], fill: "var(--money-down)" },
  { k: "data", label: "Not enough data", kinds: ["data", "directional", "moved"], fill: "var(--fg-3)" },
];
const SAY = { moved: "Moved, not proven", verified: "Proven", limited: "Proven, with a limit", testing: "Still testing", data: "Not enough data", reversed: "Undone: stopped working", inconclusive: "Didn’t work", directional: "Not enough data" };
const LEVER_WORDS = { throughput: "tables", labour: "labor", "void comp": "giveaways", void_comp: "giveaways", menu_margin: "menu prices", "menu margin": "menu prices", turns: "tables", supplier: "supplier prices", delivery: "delivery prices", quiet: "tables", mix: "menu" };
const leverWords = (l) => LEVER_WORDS[String(l).toLowerCase()] ?? String(l).toLowerCase();

/** One bar: how many results are proven, still testing, didn't work or lack data. Each part is labeled with words and its count, never colour alone. */
function ResultBar({ rows }) {
  const parts = BUCKETS.map((b) => ({ ...b, n: rows.filter((r) => b.kinds.includes(r.outcome)).length })).filter((b) => b.n > 0);
  const total = parts.reduce((t, b) => t + b.n, 0);
  if (!total) return null;
  return (
    <section className="cv-card" aria-label="Your results at a glance">
      <span role="img" aria-label={parts.map((b) => `${b.n} ${b.label.toLowerCase()}`).join(", ")} style={{ display: "flex", height: 14, borderRadius: 99, overflow: "hidden", gap: 2 }}>
        {parts.map((b) => <span key={b.k} style={{ flex: b.n, background: b.fill }} />)}
      </span>
      <div className="cv-row" style={{ gap: 18, flexWrap: "wrap" }}>
        {parts.map((b) => <span key={b.k} className="cv-small"><b>{b.n}</b> {b.label}</span>)}
      </div>
    </section>
  );
}

const PAUSED_WHY = { missing: "paused: a check has no reading this week", slipped: "paused: it slipped back this week", guests: "paused: fewer guests since the change" };
/* One period for every dollar on the page. A result is measured a week; a day, month or year is that weekly figure
   scaled (52 weeks a year), never a sum of different days. The ledger has the real day-by-day amounts. */
const PERIODS = [
  { value: "day", label: "Day", per: "a day", k: 1 / 7 },
  { value: "week", label: "Week", per: "a week", k: 1 },
  { value: "month", label: "Month", per: "a month", k: 52 / 12 },
  { value: "year", label: "Year", per: "a year", k: 52 },
];

const WIN_OUTCOME = { running: "testing", waiting: "data", verified: "verified", rejected: "inconclusive", reversed: "reversed" };

/** A real group's tests as proof rows (stopped tests aren't claims). */
function windowRows(windows) {
  return (windows || []).filter((w) => w.status !== "stopped").map((w) => ({
    /* A before/after reading that moved is never proof (lib/data/pilot.js verdict no_comparison): "moved, not proven". */
    id: w.id, real: true, title: w.title, loc: w.roomId, lever: w.lever.replace("_", " "), outcome: w.verdict === "no_comparison" || (w.status === "verified" && !billable(w)) ? "moved" : WIN_OUTCOME[w.status] || "testing",
    /* A result closed before 2026-12-10 with no comparison is shown as moved, not proven, and counts toward nothing. */
    bookable: w.status === "verified" && billable(w) ? w.bookedCents / 100 : 0,
    /* Decision D3: only a result measured against a comparison can be billed; a before/after one is proven and shown, never billed (lib/data/billing.js billable). */
    shownOnly: w.status === "verified" && !billable(w), lo: w.lowCents != null && w.checkpoints?.length >= 2 ? Math.max(0, w.lowCents) / 100 : null, hi: w.pointCents != null && w.checkpoints?.length >= 2 ? w.pointCents / 100 : null,
    method: w.status === "waiting" ? "waiting for the next week of Toast data" : w.verdict === "no_comparison" || (w.status === "verified" && !billable(w)) ? "moved, but with nothing to compare against, so not proven" : w.status === "rejected" ? "didn’t move enough, for long enough, to count" : w.status === "reversed" ? "a guardrail broke after it verified" : `day ${w.day} of 28`,
    held: w.status === "verified" ? `since ${new Date(w.closedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : w.status === "running" ? `${w.checkpoints?.length ?? 0} of 4 weekly checks` : "",
    /* Accruing nothing right now: a check it needs has no reading, the saving slipped, or guests are down (server/proof.ts runReverify). */
    paused: w.status === "verified" && (w.guard?.accrualPauses ?? []).some((p) => p.to == null),
    pausedWhy: PAUSED_WHY[(w.guard?.accrualPauses ?? []).find((p) => p.to == null)?.why ?? "missing"],
    /* Part of its money another test in the same weeks already counted (lib/data/count-once.js): shown, never added twice. */
    countedOnce: w.guard?.countedOnce?.heldCents > 0 ? w.guard.countedOnce.heldCents / 100 : 0,
  }));
}

/**
 * The free shadow month (lib/data/billing.js SHADOW_DAYS): for a real group's first 30 days from its first data,
 * nothing is charged while Coversight predicts and scores itself. Its live record is Covercast's calls kept each
 * night and scored against the day (Observed only once enough days are scored); what it would have saved sits below.
 */
function ShadowMonth({ shadow, roomId }) {
  const rec = useLoad(roomId ? () => fetchJson(`/api/forecast?room=${encodeURIComponent(roomId)}&days=14`).then((b) => b?.issued ?? null) : null, [roomId]);
  if (!shadow || shadow.status === "over") return null;
  const head = shadow.status === "waiting" ? "Your free shadow month starts with your first data" : `Shadow month: day ${shadow.day} of ${shadow.of}, free`;
  return (
    <section className="cv-card" aria-labelledby="shadow-month">
      <h3 id="shadow-month" style={{ margin: 0 }}>{head}</h3>
      <p className="cv-small" style={{ margin: 0 }}>
        {shadow.status === "waiting"
          ? "For 30 days nothing is charged and no test starts. Coversight makes its calls every night and scores them against what really happened, so you see how right it is before you pay."
          : `Nothing is charged and no test starts for ${shadow.daysLeft} more day${shadow.daysLeft === 1 ? "" : "s"}. Coversight makes its calls every night and scores them against what really happened, so you see how right it is before you pay.`}
      </p>
      {rec.data && <LiveRecord issued={rec.data} />}
    </section>
  );
}

function CvProof() {
  const cv = useCv();
  const eng = useEngine();
  const own = eng.mode === "server" && eng.org && !eng.org.sample;
  const [scope, setScope] = React.useState(cv.loc === "all" ? "all" : cv.loc);
  const [period, setPeriod] = React.useState("week");
  const P = PERIODS.find((x) => x.value === period) ?? PERIODS[1];
  const money = (weekly) => cvMoney(weekly * P.k);
  /* The public scorecard is linked only once proven savings stand on enough real restaurants (lib/data/scorecard.js). */
  const card = useLoad(() => fetchJson("/api/scorecard").then((b) => b?.live ?? null).catch(() => null), []);
  React.useEffect(() => setScope(cv.loc === "all" ? "all" : cv.loc), [cv.loc]);
  const rows = (own ? windowRows(eng.windows) : CV_PROOF).filter((p) => scope === "all" || p.loc === scope);
  const count = (ks) => rows.filter((r) => ks.includes(r.outcome)).length;
  // A paused claim (guardrail amber) accrues nothing this week, so it is not bookable now.
  const proven = rows.reduce((s, r) => s + (r.paused ? 0 : r.bookable), 0);
  // What a fee can touch: proven and measured against a comparison. The rest of the proven figure is shown, not billed.
  const bookable = rows.reduce((s, r) => s + (r.paused || r.shownOnly ? 0 : r.bookable), 0);
  const shownOnly = proven - bookable;
  // One restaurant can prove a change on its own days: the alternating-day test, for the room in view (or the only room).
  const roomIds = CV_LOCS.filter((l) => l.id !== "all").map((l) => l.id);
  const oneRoom = scope !== "all" ? scope : roomIds.length === 1 ? roomIds[0] : null;
  /* A real group's results come from its tests list. Until it arrives, or when it failed, there is no dollar to
     rely on: the page says so instead of showing $0 or "nothing proven" (#52, #53). */
  const tests = useList("windows");
  const unknown = own && (tests.loading || (tests.failed && !tests.at));
  if (unknown) {
    return (
      <div className="cv-page wide">
        <PageHead over="Proof" q={tests.loading ? "Loading your results…" : "Couldn’t load your results"} />
        <ListState name="windows" what="your tests and results" lines={4} />
      </div>
    );
  }
  return (
    <div className="cv-page wide">
      <PageHead over="Proof" q={rows.length ? `${money(proven)} ${P.per} proven.${count(["testing"]) ? ` ${count(["testing"])} more in test.` : ""}` : "Nothing proven yet. Your first test starts the count."}
        sub="Here’s what really saved you money, and what didn’t work. Tap one to see how we know." 
        right={<>
          <Tabs value={scope} onChange={setScope} tabs={roomTabs()} />
      {!own && <SampleNote what="The verification history" why="These results come from tests run on the sample restaurant. Yours start at $0, and your first result lands 28 days after your first test starts." />}
        </>} />
      {/* A later refresh of the results that failed: what's shown is from the last good load, and says so (#54). */}
      {own && tests.failed && <Failed what="the latest results" error={tests.error} kept="The results below are from the last good load, and nothing new is booked until they refresh." onRetry={tests.retry} />}
      {own && <ShadowMonth shadow={eng.org?.shadow} roomId={oneRoom ?? roomIds[0]} />}
      {own && rows.length === 0 && eng.org?.shadow?.status !== "active" && <Callout icon="Timer">No tests yet. Start one from Today or Test windows; its result lands here when it closes at day 28.</Callout>}
      {/* Before anything is verified, a new group sees what its own past days say. Simulated, never counted above. */}
      {own && !rows.some((r) => r.outcome === "verified") && <ShadowSaved />}
      <ResultBar rows={rows} />
      <div className="cv-row" style={{ justifyContent: "space-between" }}>
        <div className="cv-row" style={{ gap: 8 }}>
          <span className="cv-small cv-muted">On your bill, {P.per}</span>
          <span className="cv-fig md cv-up">{money(bookable)}</span>
          <Claim k="book" />
          {shownOnly > 0 && <span className="cv-small cv-muted">+ {money(shownOnly)} {P.per} proven without a side-by-side comparison, so never billed</span>}
          {P.k !== 1 && <span className="cv-xs cv-muted">This week’s rate, shown {P.per}</span>}
          {own && <AsOf at={tests.at} label="Results as of" />}
        </div>
        <div className="cv-row" style={{ gap: 8 }}>
          <Tabs value={period} onChange={setPeriod} tabs={PERIODS.map(({ value, label }) => ({ value, label }))} />
          <Button icon="FileOutput" onClick={() => cv.go("accountant")}>For your accountant</Button>
        </div>
      </div>
      <section className="cv-card flush">
        <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Scrollable table">
          <table className="cv-table">
            <thead><tr><th>Change</th><th>Room</th><th>Result</th><th className="r">Saved {P.per}</th><th>Since</th></tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} className="cv-tr" tabIndex={0} onClick={() => cv.go("packet", { id: p.id })} onKeyDown={(e) => { if (e.key === "Enter") cv.go("packet", { id: p.id }); }}>
                  <td style={{ maxWidth: 380 }}>
                    <div className="cv-col" style={{ gap: 3 }}>
                      <span style={{ fontWeight: 600 }}>{p.title}</span>
                      <span className="cv-xs cv-faint" style={{ lineHeight: 1.45 }}>{leverWords(p.lever)}</span>
                    </div>
                  </td>
                  <td>{CV_LOCS.find((l) => l.id === p.loc)?.short ?? p.loc}</td>
                  <td><Pill tone={CV_OUTCOME[p.outcome]?.tone}>{SAY[p.outcome] ?? p.outcome}</Pill></td>
                  <td className="r">
                    {p.outcome === "reversed" ? <span className="cv-down">−{money(p.removed)} removed</span> : p.paused ? <span className="cv-faint">{money(p.bookable)} paused</span> : p.shownOnly ? <span className="cv-faint">{money(p.bookable)} not billed</span> : money(p.bookable)}
                    {p.paused && p.pausedWhy && <div className="cv-xs cv-muted">{p.pausedWhy}</div>}
                    {p.countedOnce > 0 && <div className="cv-xs cv-muted">{money(p.countedOnce)} more already counted in another test</div>}
                  </td>
                  <td className="cv-small cv-muted">{p.held}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <button type="button" className="cv-link cv-small" style={{ alignSelf: 'flex-start', minHeight: 44 }} onClick={() => cv.go('ledger')}>See what was banked each day, week, month or year <Icon name="ArrowRight" size={13} /></button>
      {scorecardOpen(card.data) && <a className="cv-link cv-small" style={{ alignSelf: 'flex-start', minHeight: 44, display: 'inline-flex', alignItems: 'center' }} href="/scorecard" data-scorecard-link>See proven results across restaurants <Icon name="ArrowRight" size={13} /></a>}
      {oneRoom && <Switchback key={oneRoom} roomId={oneRoom} />}
    </div>
  );
}

export { CvProof };
