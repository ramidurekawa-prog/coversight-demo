'use client';

import * as React from 'react';
import { Icon, Button, RowMark } from '../../kit';
import { useEngine } from '../../engine';
import { AsOf, Failed, ListState, Waiting, fetchJson, useList, useLoad } from '../states';
import { can } from '../../../lib/auth/roles.js';
import { LEVER_METRIC } from '../../../lib/data/readers.js';
import { METHOD_LABEL } from '../../../lib/data/pilot.js';
import { billable } from '../../../lib/data/billing.js';
import { useCv, cvMoney, CV_D, CV_DS, CV_LOCS, CV_PROOF, CV_OUTCOME, Claim, Money, Outcome, Callout, Interval, PageHead } from '../core';

/* ================================================================ Verification packet */
/**
 * The twelve gates for a sample packet, read from that packet's own record
 * (`evidence` in lib/data/seed.js). A gate the record holds nothing for says
 * so: no packet borrows another's evidence.
 */
function cvGates(p) {
  const e = p.evidence || {};
  const none = "not in this packet's record";
  const g = (k, label, ok = "ok") => (e[k] != null ? [label, e[k], ok] : [label, none, "warn"]);
  const base = [
    g("registered", "Measurement plan registered before the change"),
    g("happened", "Evidence the change happened"),
    g("window", "Window at least as long as policy"),
    g("controls", "Matched control services"),
    g("trends", "Parallel trends before the change"),
    e.mde != null && p.point != null ? ["Enough data to see the effect", `detectable ${cvMoney(e.mde)} ≤ expected ${cvMoney(p.point)}`, e.mde <= p.point ? "ok" : "no"] : ["Enough data to see the effect", none, "warn"],
    p.lo != null ? ["Interval excludes zero", `lower bound ${cvMoney(p.lo)} ${p.lo > 0 ? ">" : "≤"} $0`, p.lo > 0 ? "ok" : "no"] : ["Interval excludes zero", none, "warn"],
    g("guard", "Guardrails held"),
    g("complete", "Source data complete"),
    g("competing", "No competing explanation"),
    g("overlap", "One lever key per dollar"),
    g("hash", "Multiplier frozen at verify"),
  ];
  const set = (i, v, s) => { base[i] = [base[i][0], v, s]; };
  if (p.outcome === "limited" && p.limitation) set(2, p.limitation, "warn");
  if (p.outcome === "testing") { [2, 5, 6, 7, 11].forEach((i) => set(i, `pending until ${p.closes}`, "warn")); set(2, `${p.checkpoint || "in progress"}`, "warn"); }
  if (p.outcome === "data") { set(8, "source data stale or missing", "no"); [5, 6, 11].forEach((i) => set(i, "not computed", "warn")); }
  if (p.outcome === "reversed") { set(7, "guardrail breached", "no"); set(11, `removed ${p.held.replace("Reversed ", "")}`, "no"); }
  if (p.outcome === "inconclusive") { set(5, "underpowered", "no"); set(6, "interval crosses zero", "no"); set(3, "too few matched services", "warn"); }
  if (p.outcome === "directional") { set(6, "interval crosses zero", "no"); }
  return base;
}
/** The day a packet retires into the baseline: 52 weeks after it started accruing. */
function retireOn(p) {
  const m = /([A-Z][a-z]{2}) (\d{1,2})/.exec(p.since || "");
  if (!m) return null;
  const start = Date.parse(`${m[1]} ${m[2]}, ${String(CV_DS?.now?.iso || '').slice(0, 4)} 00:00 UTC`);
  if (!Number.isFinite(start)) return null;
  return new Date(start + 52 * 7 * 864e5).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}
function downloadJson(name, obj) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" }));
  a.download = name;
  a.click();
}

/* A real test window's packet: the gates it actually passed, from its own record. */
const STATUS_WORDS = { running: "Testing", waiting: "Waiting for a new week of data", verified: "Verified", rejected: "Inconclusive: the change wasn’t proven", reversed: "Reversed after it verified", stopped: "Stopped before it finished" };

const VERSION_WORDS = { closed: "the test closed", booked: "the alternating-day test was booked", reversed: "reversed: a guardrail broke", paused: "paused: a guardrail had no reading", resumed: "resumed: the reading came back" };

function RealPacket({ w }) {
  const cv = useCv();
  const eng = useEngine();
  const tests = useList("windows");
  const n = w.checkpoints?.length ?? 0;
  const closed = ["verified", "rejected", "reversed"].includes(w.status);
  const guardFailed = w.status === "reversed" || w.verdict === "guardrail_failed";
  const sb = w.method === "switchback";
  const g = w.guard || {};
  /* The comparison it was read against, in words: the receipt says what a busy week or a holiday was measured against. */
  const compared = w.method === "diff_in_diff" ? "yes: against the rest of the menu over the same weeks"
    : w.method === "guest_adjusted" ? `adjusted for guests: each week read against what that many guests predicted on your own ${g.guests?.weeks ?? ""} weeks before the test, the cautious end (not a side-by-side control)`
      : sb ? `yes: ${g.pairs ?? "the"} pairs of matching days, the change on one day of each pair, picked before the test began`
        : w.method === "before_after" ? "no comparison: before/after against the frozen baseline (shown, never billed)"
          : g.controlBase ? "the rest of the menu, read when it closes" : g.guests ? "what each week's guests would predict, read when it closes" : "none found: it will be before/after, shown and never billed";
  const gates = [
    ["Rules frozen before the change", sb ? `days picked ahead of ${w.startedAt}, with the pace and price of one unit` : `${w.baseline} at start, data to ${w.startedAt}`, "ok"],
    sb ? ["Ran every planned day", `${w.day} days · ${g.pairs ?? 0} of ${g.pairsPlanned ?? "?"} pairs read`, closed ? "ok" : "warn"]
      : ["Watched the full window", `day ${w.day} of 28 · ${n} of 4 checkpoints`, w.day >= 28 && n >= 4 ? "ok" : "warn"],
    ["Source data current", w.status === "waiting" ? "no new week of data for over 9 days" : "a new week of data each week", w.status === "waiting" ? "no" : "ok"],
    ["Interval excludes zero", w.lowCents != null && (sb || n >= 2) ? `lower bound ${cvMoney(w.lowCents / 100, { cents: true })}/wk` : "not computed yet", w.lowCents > 0 ? "ok" : (sb || n >= 2) ? "no" : "warn"],
    ["Guardrails held", w.status === "reversed" ? "a guardrail broke after it verified" : w.verdict === "guardrail_failed" ? "a guardrail was outside its limit during the test" : closed ? "inside their limits at every week read" : "checked each week until it closes", guardFailed ? "no" : closed ? "ok" : "warn"],
    ["Compared, so a busy week isn't counted", compared, billable(w) ? "ok" : w.method === "before_after" ? "no" : "warn"],
    ["Booked at the lower bound only", w.status === "verified" ? `${cvMoney(w.bookedCents / 100, { cents: true })}/wk` : "$0 until it verifies", w.status === "verified" ? "ok" : "warn"],
  ];
  const outcome = { running: "testing", waiting: "data", verified: "verified", rejected: "inconclusive", reversed: "reversed", stopped: "inconclusive" }[w.status] || "testing";
  return (
    <div className="cv-page">
      <button className="cv-link" onClick={() => cv.go("proof")}><Icon name="ArrowLeft" size={14} />All proof</button>
      <PageHead over={`Verification packet · ${CV_LOCS.find((l) => l.id === w.roomId)?.name ?? w.roomId}`} q={w.title}
        right={<><Outcome k={outcome} /><Button variant="secondary" size="sm" icon="Download" onClick={() => { downloadJson(`coversight-packet-${w.id.slice(0, 8)}.json`, { format: "coversight-packet/v1", exportedAt: new Date().toISOString(), window: w, gates: gates.map(([gate, detail, state]) => ({ gate, detail, state })), estimator: sb ? "lib/data/switchback.js analyzeSwitchback: paired On minus Off days, two-sided 90% Student-t lower bound, never below $0" : "lib/data/pilot.js measureEffect: two-sided 90% Student-t lower bound, never below $0" }); cv.toast("Packet downloaded: the window, every checkpoint, and the gates."); }}>Export</Button></>} />
      {tests.failed ? <Failed what="the latest state of this test" error={tests.error} kept="What you see is from the last good load." onRetry={tests.retry} /> : <ListState name="windows" what="the latest state of this test" />}
      <section className="cv-card">
        <dl className="cv-kv">
          <dt>Status</dt><dd style={{ fontFamily: "var(--font-sans)" }}>{STATUS_WORDS[w.status] ?? w.status}{w.updatedAt ? ` · last changed ${new Date(w.updatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : ""}{w.calcVersion ? ` · worked out with method ${w.calcVersion}` : ""}</dd>
          <dt>Metric</dt><dd style={{ fontFamily: "var(--font-sans)" }}>{LEVER_METRIC[w.lever]?.label ?? w.metric} · {w.direction === "down" ? "down is better" : "up is better"}</dd>
          {!sb && <><dt>Checkpoints</dt><dd>{n ? w.checkpoints.map((c) => `day ${c.day}: ${c.observed}${c.controlDelta != null && c.controlDelta !== 0 ? ` (the comparison moved ${c.controlDelta > 0 ? "+" : ""}${c.controlDelta})` : ""}`).join(" · ") : "none yet"}</dd></>}
          {w.method && METHOD_LABEL[w.method] && <><dt>Compared against</dt><dd style={{ fontFamily: "var(--font-sans)" }}>{METHOD_LABEL[w.method]}</dd></>}
          {w.verdictReason && closed && <><dt>Why</dt><dd style={{ fontFamily: "var(--font-sans)" }}>{w.verdictReason}</dd></>}
          {w.pointCents != null && (sb || n >= 2) && <><dt>Measured, a week</dt><dd>{cvMoney(w.pointCents / 100, { cents: true })} point · {cvMoney(Math.max(0, w.lowCents) / 100, { cents: true })} lower bound</dd></>}
        </dl>
      </section>
      {w.versions?.length > 0 && (
        <section className="cv-card" aria-labelledby="result-history">
          <h3 id="result-history" style={{ margin: 0 }}>Result history, locked</h3>
          <p className="cv-small cv-muted" style={{ margin: 0 }}>Each change to this result is kept as its own version and never edited, so what you saw before can always be read back.</p>
          <ol className="cv-small" style={{ margin: 0, paddingLeft: 20 }}>
            {w.versions.map((x) => <li key={x.version}>Version {x.version} · {new Date(x.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })} · {VERSION_WORDS[x.cause] ?? x.cause}{x.status === "verified" ? ` · ${cvMoney(x.bookedCents / 100, { cents: true })}/wk booked` : ""}</li>)}
          </ol>
        </section>
      )}
      {(can(eng.viewer?.role, "data.history") || can(eng.viewer?.role, "books.view")) && <TraceBack id={w.id} />}
      <AsOf at={tests.at ?? undefined} label="Packet as of" />
      <section className="cv-card flush">
        <div className="cv-tablewrap"><table className="cv-table"><tbody>
          {gates.map(([g, d, st]) => <tr key={g}><td style={{ fontWeight: 600 }}>{g}</td><td className="cv-small cv-muted">{d}</td><td className="cv-nowrap"><span className="cv-row nowrap" style={{ gap: 6 }}><RowMark name={st === "ok" ? "CircleCheck" : st === "no" ? "CircleX" : "CircleDot"} size={16} className={st === "ok" ? "ok" : st === "no" ? "no" : ""} /><span className="cv-small">{st === "ok" ? "Passed" : st === "no" ? "Failed" : "Not yet"}</span></span></td></tr>)}
        </tbody></table></div>
      </section>
    </div>
  );
}

const LANE = { 'toast-api': 'Toast, overnight', 'toast-export': 'A Toast file you uploaded', 'toast-sftp': 'Toast’s nightly file', 'square-api': 'Square, overnight', 'clover-api': 'Clover, overnight', 'simphony-api': 'Oracle, overnight', 'pos-file': 'A POS file you uploaded', '7shifts': '7shifts, overnight', schedule: 'Your schedule tool', link: 'A linked sheet', upload: 'A file you uploaded', manual: 'Typed in by hand' };
/** Each version was just worked out again from its own locked inputs; one that can't be (an alternating-day test) is not called a match. */
const replayWords = (vs) => {
  const same = vs.filter((v) => v.replay === "matches").length, off = vs.filter((v) => v.replay === "differs").length;
  if (off) return `${off} gave other figures when worked out again.`;
  return same === vs.length ? "Worked out again just now to the same cents." : same ? `${same} worked out again to the same cents; the rest are read from their days.` : "It is read from its days, below.";
};
const shortDay = (at) => new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** The result followed back to what the sources sent (GET /api/windows/:id/trace, server/trace.ts). Read when opened: each original is checked as it is listed. */
function TraceBack({ id }) {
  const [open, setOpen] = React.useState(false);
  const read = useLoad(open ? () => fetchJson(`/api/windows/${encodeURIComponent(id)}/trace`) : null, [open, id]);
  const t = read.data;
  return (
    <section className="cv-card" aria-label="Follow it back">
      <details onToggle={(e) => { if (e.currentTarget.open) setOpen(true); }}>
        <summary><b>Follow it back to the source</b></summary>
        {read.failed ? <Failed what="where this result came from" error={read.error} onRetry={read.retry} /> : !t ? <Waiting what="where this result came from" lines={3} /> : (
          <>
            <ol className="cv-small" style={{ paddingLeft: 20 }}>
              <li>{t.versions.length ? `${t.versions.length} locked ${t.versions.length === 1 ? "version" : "versions"} of the result. ${replayWords(t.versions)}` : "No locked result yet: the test is still running."}</li>
              <li>{t.totals.days ? `Read from ${t.totals.days} stored days${t.totals.daysKept < t.totals.days ? `, ${t.totals.daysKept} of them still kept` : ""}.` : t.versions.length ? "Read from entries, not from days your POS sent." : "The days it reads are named when it closes."}</li>
              {t.totals.days > 0 && <li>{`Built from ${t.totals.originals} original ${t.totals.originals === 1 ? "file" : "files"}. ${t.totals.opened} opened just now, ${t.totals.changed ? `${t.totals.changed} changed since it arrived` : "none changed since it arrived"}.`}</li>}
              {t.seal != null && <li>Locked under nightly seal {t.seal}.</li>}
              {t.billed && <li>{t.billed.length ? `On your invoices: ${t.billed.map((b) => `${b.period} ${cvMoney(b.cents / 100, { cents: true })}`).join(", ")}.` : "Not on any invoice."}</li>}
            </ol>
            {t.days.length > 0 && <div className="cv-tablewrap"><table className="cv-table"><thead><tr><th>Day</th><th>Came from</th><th>Arrived</th><th>Fingerprint</th></tr></thead><tbody>
              {t.days.map((d) => <tr key={`${d.source}:${d.day}`}><td className="cv-nowrap">{shortDay(`${d.day}T12:00:00`)}{d.revision > 1 ? ` (corrected, version ${d.revision})` : ""}</td><td className="cv-small cv-muted">{d.originals.length ? [...new Set(d.originals.map((o) => LANE[o.lane] ?? o.source))].join(", ") : d.kept ? d.source : "No longer kept"}</td><td className="cv-small cv-muted cv-nowrap">{d.originals[0] ? shortDay(d.originals[0].receivedAt) : ""}</td><td className="cv-small cv-muted">{d.fingerprint ? d.fingerprint.slice(0, 8) : ""}</td></tr>)}
            </tbody></table></div>}
            {!t.days.length && t.entries.length > 0 && <ul className="cv-small">{t.entries.map((e) => <li key={e.id}>{e.summary || e.kind}, saved {shortDay(e.at)}</li>)}</ul>}
          </>
        )}
      </details>
    </section>
  );
}

/** A real packet that isn't in the list: still loading, failed to load, or not this group's. Never another packet. */
function PacketMissing() {
  const eng = useEngine();
  const tests = useList("windows");
  if (eng.mode === "local") return <Callout icon="CircleX">This packet belongs to a real test and needs the server.</Callout>;
  if (eng.mode === "pending" || tests.loading) return <Waiting what="the packet" lines={4} />;
  if (tests.failed) return <Failed what="the packet" error={tests.error} onRetry={tests.retry} />;
  return <Callout icon="CircleX">We couldn’t find that verification packet. The link may be for another group or location.</Callout>;
}

function CvPacket({ params }) {
  const cv = useCv();
  const eng = useEngine();
  const id = params && params.id;
  if (id && !CV_PROOF.some((r) => r.id === id) && /^[0-9a-f-]{36}$/.test(id)) {
    const w = (eng.windows || []).find((x) => x.id === id);
    if (w) return <RealPacket w={w} />;
    return <div className="cv-page"><PacketMissing /></div>;
  }
  /* A packet id this group does not have is never answered with a different packet. */
  const p = id ? CV_PROOF.find((r) => r.id === id) : CV_PROOF[0];
  if (!p) return <div className="cv-page"><Callout icon="CircleX">{id ? "We couldn’t find that verification packet. The link may be for another location." : "No verified results yet."}</Callout></div>;
  const gates = cvGates(p);
  const passed = gates.filter((g) => g[2] === "ok").length;
  const loc = CV_LOCS.find((l) => l.id === p.loc);
  return (
    <div className="cv-page">
      <button className="cv-link" onClick={() => cv.go("proof")}><Icon name="ArrowLeft" size={14} />All proof</button>
      <PageHead over={`Verification packet · ${loc.name} · ${p.lever}`} q={p.title}
        right={<><Outcome k={p.trial && p.outcome === "testing" ? "trial" : p.outcome} /><Button variant="secondary" size="sm" icon="Download" onClick={() => { downloadJson(`coversight-packet-${p.id}.json`, { format: "coversight-packet/v1", exportedAt: new Date().toISOString(), sample: true, packet: p, gates: gates.map(([gate, detail, state]) => ({ gate, detail, state })) }); cv.toast("Packet downloaded."); }}>Export</Button></>} />
      <div className="cv-grid g-hero">
        <section className="cv-card">
          <div className="cv-card-head"><span className="cv-over">What can be claimed</span><Claim k={p.bookable ? "book" : "none"} /></div>
          <div className="cv-row" style={{ alignItems: "baseline", gap: 12 }}>
            <span className={`cv-fig xl ${p.bookable ? "cv-up" : ""}`}>{CV_D.banked.lead && CV_D.banked.lead.id === p.id ? <Money id={p.id}>${p.bookable}</Money> : `$${p.bookable}`}</span>
            <span className="cv-muted">per week{p.bookable ? ", the lower bound" : ""}</span>
          </div>
          {p.lo != null && p.outcome !== "testing" && <Interval lo={p.lo} pt={p.point} hi={p.hi} min={Math.min(0, p.lo) - 20} max={p.hi + 40} />}
          {p.outcome === "testing" && <Callout tone="info" icon="Timer">Running estimate {cvMoney(p.point)}/wk, interval {cvMoney(p.lo)} to {cvMoney(p.hi)}. It crosses zero, so nothing accrues until the window closes on {p.closes}.</Callout>}
          {p.reason && p.outcome !== "testing" && <Callout tone={p.outcome === "reversed" ? "bad" : p.outcome === "data" || p.paused ? "warn" : ""} icon={p.paused ? "CirclePause" : CV_OUTCOME[p.outcome].icon}>{p.reason}</Callout>}
          {p.limitation && <Callout tone="warn" icon="TriangleAlert">Limitation, shown wherever this claim appears: {p.limitation}.</Callout>}
        </section>
        <section className="cv-card">
          <span className="cv-h4">The record</span>
          <dl className="cv-kv">
            <dt>Method</dt><dd style={{ fontFamily: "var(--font-sans)", textAlign: "right" }}>{p.method}</dd>
            <dt>Owner</dt><dd style={{ fontFamily: "var(--font-sans)" }}>{p.owner}</dd>
            <dt>{p.outcome === "verified" || p.outcome === "limited" ? "Accruing since" : "Started"}</dt><dd>{p.since}</dd>
            <dt>Status</dt><dd style={{ fontFamily: "var(--font-sans)" }}>{p.held}</dd>
            <dt>How long it lasts</dt><dd style={{ fontFamily: "var(--font-sans)" }}>{p.persist}</dd>
            <dt>Gates passed</dt><dd>{passed} of 12</dd>
          </dl>
        </section>
      </div>
      <section className="cv-card flush">
        <div style={{ padding: "16px 18px", borderBottom: "1px solid var(--border)" }} className="cv-row">
          <span className="cv-h4">Twelve gates</span><span className="cv-small cv-faint">Every one is a rule. The explanation is written about the verdict and can't change it.</span>
        </div>
        <div className="cv-gates">
          {gates.map(([k, v, s]) => (
            <div key={k} className="cv-gate">
              <RowMark name={s === "ok" ? "CircleCheck" : s === "no" ? "CircleX" : "CircleDot"} size={18} className={s} />
              <span>{k}</span>
              <span className="v">{v}</span>
            </div>
          ))}
        </div>
      </section>
      {p.evidence?.diff && (
        <div className="cv-grid g2">
          <section className="cv-card">
            <span className="cv-h4">Evidence it happened</span>
            <div className="cv-diff">
              <div className="r h"><span>{p.evidence.diffHead || "What changed"}</span><span>Before</span><span>After</span></div>
              {p.evidence.diff.map(([k, was, now]) => <div key={k} className="r"><span>{k}</span><span className="was">{was}</span><span className="now">{now}</span></div>)}
            </div>
          </section>
          <section className="cv-card">
            <span className="cv-h4">After verification</span>
            <ul className="cv-ul">
              <li><Icon name="Activity" size={15} />Monitored weekly for {p.held}. No drift so far, so it accrues at the full rate.</li>
              <li><Icon name="Lock" size={15} />The rate was frozen on {p.since}. A better model later can't re-price it.</li>
              <li><Icon name="Archive" size={15} />Retires into your baseline after 52 weeks{retireOn(p) ? `, on ${retireOn(p)}` : ""}. After that it's held, not saved.</li>
            </ul>
          </section>
        </div>
      )}
    </div>
  );
}

export { CvPacket };
