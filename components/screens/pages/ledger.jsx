'use client';

import * as React from 'react';
import { Icon, Tabs } from '../../kit';
import { useEngine, useSaved } from '../../engine';
import { AsOf, Failed, Waiting, fetchJson, useList, useLoad } from '../states';
import { can } from '../../../lib/auth/roles.js';
import { beforeReversal, billable, ledgerSplit, utcDay, DEFAULT_PRICING } from '../../../lib/data/billing';
import { useCv, cvMoney, CV_D, CV_DS, CV_GROUP, CV_ROOM, CV_LOCS, CV_PROOF, Claim, Pill, Callout, PageHead, cvScale } from '../core';

/* ================================================================ Savings ledger */
const LEDGER_COLORS = ["var(--cat-1)", "var(--cat-2)", "var(--cat-3)", "var(--accent)"];
/** Weekly banked series, one per packet that ever accrued or reversed. */
function ledgerSeries() {
  const weeks = CV_DS.ledgerWeeks;
  let c = 0;
  return CV_PROOF.filter((p) => p.ledger).map((p) => {
    const [a, z, v] = p.ledger;
    const loc = CV_LOCS.find((l) => l.id === p.loc);
    return { key: p.id, loc: p.loc, label: `${loc.short} · ${p.title.charAt(0).toLowerCase()}${p.title.slice(1)}${v < 0 ? " (reversed)" : ""}`, color: v < 0 ? "var(--money-down)" : LEDGER_COLORS[c++ % LEDGER_COLORS.length], vals: weeks.map((_, i) => (i >= a && (z == null || i <= z) ? v : 0)), reversed: v < 0 };
  });
}
function LedgerChart({ series }) {
  const CV_WEEKS = CV_DS.ledgerWeeks;
  const W = 1000, H = 250, P = { l: 48, r: 10, t: 14, b: 30 };
  const n = CV_WEEKS.length, bw = (W - P.l - P.r) / n;
  const tops = CV_WEEKS.map((_, i) => series.reduce((s, ser) => s + Math.max(0, ser.vals[i]), 0));
  const bots = CV_WEEKS.map((_, i) => series.reduce((s, ser) => s + Math.min(0, ser.vals[i]), 0));
  const max = Math.max(100, ...tops) * 1.1, min = Math.min(0, ...bots) * 1.15;
  const y = cvScale(min, max, H - P.b, P.t);
  const step = max > 400 ? 200 : max > 150 ? 100 : 25;
  const ticks = [];
  for (let v = Math.ceil(min / step) * step; v <= max; v += step) ticks.push(v);
  return (
    <svg className="cv-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Weekly banked savings by change">
      {ticks.map((v) => <g key={v}><line className={v === 0 ? "axis" : "grid"} x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} /><text x={P.l - 8} y={y(v) + 3} textAnchor="end">{cvMoney(v)}</text></g>)}
      {CV_WEEKS.map((w, i) => {
        let acc = 0;
        const x0 = P.l + i * bw + bw * 0.16, bwid = bw * 0.68;
        return (
          <g key={w}>
            {series.map((s) => {
              const v = s.vals[i];
              if (!v) return null;
              if (v < 0) return <rect key={s.key} x={x0} y={y(0)} width={bwid} height={y(v) - y(0)} fill="none" stroke={s.color} strokeDasharray="3 2" strokeWidth="1.5" rx="2" />;
              const r = <rect key={s.key} x={x0} y={y(acc + v)} width={bwid} height={y(acc) - y(acc + v)} fill={s.color} rx="2" />;
              acc += v;
              return r;
            })}
            {i % 3 === 0 && <text x={x0 + bwid / 2} y={H - 10} textAnchor="middle">{w}</text>}
          </g>
        );
      })}
    </svg>
  );
}
/* A real group's ledger. Three amounts that are never added into one "savings" figure (lib/data/billing.js
   ledgerSplit, the same split the invoice is built from): what verified tests accrued day by day, the part that
   can never reach a fee (measured before/after only, decision D3), and what is left to bill, which the month's
   invoice then caps at what the books show. */
function LedgerReal() {
  const cv = useCv();
  const eng = useEngine();
  const [cad, setCad] = React.useState('month');
  const tests = useList('windows');
  const scope = cv.loc;
  const books = can(eng.viewer?.role, 'books.view');
  // The invoice is the group's. It reads for the whole group, or for its one room when the group has only one (a
  // single site's room is the group), so a single-site owner sees what the books support too.
  const groupWide = scope === 'all' || Object.keys(eng.base?.rooms || {}).length === 1;
  const bill = useLoad(books && groupWide ? () => fetchJson('/api/billing') : null, [eng.org?.id, books, groupWide]);
  const ws = (eng.windows || []).filter((w) => (w.status === 'verified' || w.status === 'reversed') && (scope === 'all' || w.roomId === scope))
    .map((w) => ({ ...w, bookedCentsBeforeReversal: beforeReversal(w), accrualPauses: w.guard?.accrualPauses ?? [] }));
  const now = new Date();
  const today = utcDay(now) + 1; // through today
  const y = now.getUTCFullYear(), m = now.getUTCMonth();
  const dayN = (yy, mm, dd) => Date.UTC(yy, mm, dd) / 864e5;
  const live = ws.filter((w) => w.status === 'verified');
  const paused = live.filter((w) => (w.accrualPauses || []).some((p) => p.to == null));
  const monthName = now.toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' });
  const SPAN = {
    day: { from: today - 1, label: 'Today' },
    week: { from: today - 7, label: 'The last 7 days' },
    month: { from: dayN(y, m, 1), label: `${monthName} so far` },
    quarter: { from: dayN(y, Math.floor(m / 3) * 3, 1), label: 'This quarter' },
    year: { from: dayN(y, 0, 1), label: `${y} to date` },
  };
  const span = SPAN[cad];
  const split = ledgerSplit(ws, span.from, today);
  // This month's invoice, when it loaded: its reconciled figure is the one the fee is charged on (capped at the books).
  const cur = cad === 'month' && bill.data ? (bill.data.invoices || []).find((i) => i.period === bill.data.current && (i.books || i.ledger)) : null;
  // What the books support (lib/data/billing.js booksSplit): a line with no books figure is Awaiting books and is never
  // shown as reconciled; one checked at $0 is reconciled at $0. The fee's provisional figure is not shown here.
  const bk = cur ? (cur.books ?? cur.ledger) : null;
  const overBooks = bk ? bk.unsupportedByBooksCents ?? cur.ledger?.overBooksCents ?? 0 : 0;
  // Approval is its own state, beside what the books support: the accountant's decision on this month's package.
  const [pkg] = useSaved('billing', { status: 'open' }, { group: true });
  const approval = !cur ? null : pkg?.period === cur.period && pkg.status === 'approved' ? `Approved${pkg.by?.name ? ` by ${pkg.by.name}` : ''}` : pkg?.period === cur.period && pkg.status === 'disputed' ? 'Disputed by your accountant' : 'Not approved yet';
  const $ = (c) => cvMoney(c / 100, { cents: true });
  const name = scope === 'all' ? eng.org?.name : CV_ROOM.name;
  const head = <PageHead over={`Savings ledger · ${name}`} q="What has this been worth, and what of it is billed?"
    sub="Three amounts, kept apart: what verified tests accrued, the part that never reaches a fee, and what is billed after your books check it." />;
  // A ledger that hasn't loaded is not a $0 ledger: say which it is before drawing any total.
  if (tests.loading && !tests.ready) return <div className="cv-page wide">{head}<Waiting what="the verified tests behind the ledger" lines={4} /></div>;
  if (tests.failed && !tests.at) return <div className="cv-page wide">{head}<Failed what="the verified tests behind the ledger" error={tests.error} kept="No total is shown until they load, so a missing answer never reads as $0." onRetry={tests.retry} /></div>;
  const rows = [
    { k: 'op', label: 'Accrued from verified tests', claim: 'calc', cents: split.operationalCents, tone: 'cv-up',
      note: 'Every verified change, day by day from the day after its 28-day test closed. Operational: not all of it is billed.' },
    { k: 'ex', label: 'Excluded from fees', claim: 'calc', cents: split.excludedCents + overBooks, tone: '',
      note: overBooks ? `Measured before and after only (${$(split.excludedCents)}), plus ${$(overBooks)} your books don’t support.` : 'Measured before and after only, with nothing to compare against. Shown here, never billed.' },
    bk
      ? { k: 'bill', label: 'Reconciled with your books', claim: 'book', cents: bk.confirmedReconciledCents, tone: 'cv-up', pending: bk.pendingLines > 0 ? { cents: bk.pendingBooksCents, lines: bk.pendingLines } : null, approval,
        note: bk.pendingLines > 0 ? `Only savings your books have been checked against. The rest waits for your accountant’s figures.` : `What ${monthName}'s fee is charged on: the cautious lower bound, never more than your books show.` }
      : { k: 'bill', label: 'Billable, before your books check', claim: 'book', cents: split.billableCents, tone: 'cv-up', note: cad === 'month' ? 'The month’s invoice caps this at what your accountant’s books show.' : 'Only a month is checked against your books, so this span is not yet reconciled.' },
  ];
  return (
    <div className="cv-page wide">
      {tests.failed && <Failed what="the latest tests" error={tests.error} kept="The totals below are from the last good load." onRetry={tests.retry} />}
      {head}
      <section className="cv-card">
        <div className="cv-card-head">
          <Tabs value={cad} onChange={setCad} tabs={['day', 'week', 'month', 'quarter', 'year'].map((k) => ({ value: k, label: k[0].toUpperCase() + k.slice(1) }))} />
          <span className="cv-small cv-muted">{span.label}</span>
        </div>
        <div className="cv-grid g3" data-testid="ledger-split">
          {rows.map((r) => (
            <div key={r.k} className="cv-col" style={{ gap: 4 }} data-ledger={r.k}>
              <div className="cv-row nowrap" style={{ gap: 6 }}><Claim k={r.claim} /><span style={{ fontWeight: 600 }}>{r.label}</span></div>
              <span className={`cv-fig lg ${r.tone}`}>{$(r.cents)}</span>
              <span className="cv-small cv-muted">{r.note}</span>
              {r.pending && <span className="cv-small" data-ledger-pending={r.pending.cents}><strong>Awaiting books: {$(r.pending.cents)}</strong> on {r.pending.lines === 1 ? '1 saving' : `${r.pending.lines} savings`}</span>}
              {r.approval && <span className="cv-small cv-muted" data-ledger-approval>{r.approval}</span>}
            </div>
          ))}
        </div>
        {paused.length > 0 && <Callout tone="warn" icon="PauseCircle">{paused.length === 1 ? `${paused[0].title} is` : `${paused.length} results are`} not accruing: a guardrail it needs has no reading this week. The result stands, and new savings start again when the reading is back.</Callout>}
        <AsOf at={tests.at ?? undefined} label="Verified tests as of" />
      </section>
      <section className="cv-card">
        <span className="cv-h4">What&apos;s accruing</span>
        {ws.length === 0 ? <span className="cv-small cv-muted">Nothing yet. The ledger starts when a test verifies.</span> : ws.map((w) => {
          const r = split.rows.find((x) => x.id === w.id);
          const held = w.status === 'verified' && (w.accrualPauses || []).some((p) => p.to == null);
          return (
            <div key={w.id} className="cv-row nowrap" style={{ gap: 8 }}>
              <Pill tone={w.status !== 'verified' ? 'bad' : held ? 'warn' : 'good'}>{w.status !== 'verified' ? 'Reversed' : held ? 'Paused' : 'Holding'}</Pill>
              <span className="cv-small" style={{ flex: 1 }}>{w.title}</span>
              <span className="cv-small cv-muted">{billable(w) ? 'Billable' : 'Not billed: before/after only'}</span>
              <span className="cv-small cv-num">{r ? $(r.cents) : w.status === 'verified' ? `${$(w.bookedCents)}/wk` : 'stopped accruing'}</span>
            </div>
          );
        })}
        <button className="cv-link" onClick={() => cv.go('billing')}>See the invoices <Icon name="ArrowRight" size={14} /></button>
      </section>
    </div>
  );
}

function CvLedger() {
  const eng = useEngine();
  if (eng.mode === 'server' && eng.org && !eng.org.sample) return <LedgerReal />;
  return <CvLedgerSample />;
}

function CvLedgerSample() {
  const cv = useCv();
  const [cad, setCad] = React.useState("week");
  const scope = cv.loc;
  const all = ledgerSeries();
  const series = all.filter((x) => scope === "all" || x.loc === scope);
  const ds = scope === "all" ? CV_GROUP.rooms : [CV_D];
  const accr = ds.flatMap((r) => r.banked.accruing);
  const wk = ds.reduce((s2, r) => s2 + r.banked.week, 0);
  const d = wk / 7;
  const sumDays = (k) => accr.reduce((s2, p) => s2 + (p.bookable / 7) * (p[k] || 0), 0);
  const toDate = sumDays("accrualDays"), oct = sumDays("octDays"), q3 = sumDays("q3Days");
  const octN = Math.max(0, ...accr.map((p) => p.octDays || 0));
  const firstSince = [...accr].sort((a, b) => (b.accrualDays || 0) - (a.accrualDays || 0))[0]?.since;
  const perRoom = DEFAULT_PRICING.perRoomMonthlyCents / 100;
  const pausedList = ds.flatMap((r) => r.banked.accruing.filter((p) => p.paused).map((p) => ({ p, room: r.profile.short })));
  const reversedList = ds.flatMap((r) => r.banked.reversed.filter((p) => p.removed).map((p) => ({ p, room: r.profile.short })));
  const name = scope === "all" ? "All three locations" : CV_ROOM.name;
  const n = ds.reduce((s2, r) => s2 + r.banked.live.length, 0);
  const CAD = {
    day: { fig: cvMoney(Math.round(d)), say: wk ? `Today you banked ${cvMoney(Math.round(d))} from ${n === 1 ? "one change" : `${n} changes`} holding.` : "Nothing accrued today. Nothing here has passed every gate and is holding.", math: "Σ (weekly lower bound ÷ 7) × persistence", note: "An accrual of a rate already proven, not a new measurement." },
    week: { fig: cvMoney(wk), say: `${cvMoney(wk)} this week. Nothing new verified, nothing reversed.`, math: "seven daily accruals + any window that closed this week", note: "The only cadence where a new number can be born." },
    month: { fig: cvMoney(Math.round(oct)), say: `October so far: ${cvMoney(Math.round(oct))} over ${octN} days, against ${cvMoney(perRoom)} a room of subscription.`, math: "Σ of the month's daily accruals, never weekly × 4.33", note: "Months differ in length, and the ledger simply reflects that." },
    quarter: { fig: cvMoney(Math.round(q3)), say: `Q3: ${cvMoney(Math.round(q3))} banked, counted day by day from each change's verification date.`, math: "Σ of each day in Jul–Sep a change was accruing", note: "One re-test per standard per quarter." },
    year: { fig: cvMoney(Math.round(toDate)), say: `${cvMoney(Math.round(toDate))}${firstSince ? ` since ${firstSince}` : ''}. The first annual reconciliation against your books is a year after that.`, math: "Σ of days, then checked against the margin your P&L actually shows", note: "If the claim ever exceeds the improvement, it's capped and the gap is shown." },
  };
  const c = CAD[cad];
  return (
    <div className="cv-page wide">
      <PageHead over={`Savings ledger · ${name}`} q="What has this been worth, at every zoom level?"
        sub="Measured once, over weeks. Everything after that is bookkeeping on that one measurement: the day is the week spread out, the month is its days added up." />
      <div className="cv-grid g-hero">
        <section className="cv-card">
          <div className="cv-card-head">
            <Tabs value={cad} onChange={setCad} tabs={["day", "week", "month", "quarter", "year"].map((k) => ({ value: k, label: k[0].toUpperCase() + k.slice(1) }))} />
            <Claim k="book" />
          </div>
          <span className="cv-xs cv-faint">{name}</span>
          <span className="cv-fig xl cv-up">{c.fig}</span>
          <p className="cv-h4" style={{ fontWeight: 600 }}>"{c.say}"</p>
          <div className="cv-formula" style={{ fontSize: "var(--text-xs)" }}>{c.math}</div>
          <span className="cv-small cv-muted">{c.note}</span>
        </section>
        <section className="cv-card">
          <span className="cv-h4">Two numbers that never merge</span>
          <div className="cv-col" style={{ gap: 4 }}>
            <div className="cv-row"><Claim k="obs" /><span style={{ fontWeight: 600 }}>Earned</span></div>
            <span className="cv-small cv-muted">What the business made, from its own register. It exists whether or not we do.</span>
          </div>
          <div className="cv-col" style={{ gap: 4 }}>
            <div className="cv-row"><Claim k="book" /><span style={{ fontWeight: 600 }}>Saved</span></div>
            <span className="cv-small cv-muted">What changed because of a change we recommended, measured against matched controls. Never a share of earned, never a target percentage.</span>
          </div>
        </section>
      </div>
      <section className="cv-card">
        <div className="cv-card-head">
          <span className="cv-h4">Banked each week</span>
          <span className="cv-small cv-faint">Switch locations in the top bar</span>
        </div>
        <LedgerChart series={series.length ? series : all} />
        <div className="cv-legend">
          {(series.length ? series : all).map((s) => <span key={s.key}><i style={s.reversed ? { border: `1.5px dashed ${s.color}`, background: "transparent" } : { background: s.color }} />{s.label}</span>)}
        </div>
        {pausedList.map(({ p, room }) => <Callout key={p.id} tone="warn" icon="PauseCircle">{room}&apos;s {p.title.charAt(0).toLowerCase() + p.title.slice(1)} stopped accruing: {p.held.toLowerCase()}. Nothing accrues while a guardrail is amber.</Callout>)}
        {reversedList.map(({ p, room }) => <Callout key={p.id} tone="bad" icon="Undo2">{room}&apos;s {p.title.charAt(0).toLowerCase() + p.title.slice(1)} was removed back to {p.since}, the day the guardrail started to slip, not the day anyone noticed. The {cvMoney(p.removed)} left every figure and was credited.</Callout>)}
      </section>
      <section className="cv-card">
        <span className="cv-h4">The life of one saved dollar</span>
        <div className="cv-life">
          {[["Nothing yet", "Tuesday dinner", "In testing. Accrues nothing."], ["Accrues", "Thursday prep", "Window closed clean. Bills on the lower bound."], ["Decays", "None yet", "A short half-life accrues less, automatically."], ["Reverses", "Berkeley Friday", "Dollars leave from the day the metric turned."], ["Retires", "Jun 2027", "After 52 weeks it's held, not saved."], ["Is defended", "Later", "A held standard is worth what its drift would cost."]].map(([k, who, t]) => (
            <div key={k}><span style={{ fontWeight: 700 }}>{k}</span><span className="cv-xs" style={{ color: "var(--accent)", fontWeight: 600 }}>{who}</span><span className="k" style={{ lineHeight: 1.4 }}>{t}</span></div>
          ))}
        </div>
      </section>
      <Callout icon="ShieldCheck">Six rules, each one costs us money in the short run. Nothing accrues before its window closes. Nothing accrues while a guardrail is amber. One lever key per dollar. The invoice uses the lower bound. A reversal removes dollars retroactively. The annual total is capped at what your books show.</Callout>
    </div>
  );
}

export { CvLedger };
