'use client';

import * as React from 'react';
import { Button } from '../../kit';
import { useEngine, useSaved } from '../../engine';
import { useCv, cvMoney, CV_D, CV_DS, CV_LOCS, Claim, Pill, Callout, PageHead } from '../core';
import { samplePackage } from '../../../lib/data/sample-close.js';
import { can } from '../../../lib/auth/roles.js';
import { CALENDARS, periodPnl, pnlCsv } from '../../../lib/data/periods';
import { ClientList, VerifiedRecordCard } from '../brain-ui';
import { AsOf, Empty, Failed, SaveState, Waiting, fetchJson, useLoad } from '../states';

/* ================================================================ Accountant */
/** The sample's September claims, computed from its packets and books (lib/data/sample-close.js). */
function sampleRecon(pk) {
  const rows = pk.rows.map((r) => ({
    claim: r.claim, room: r.room, acct: r.gl || 'Unmapped', op: Math.round(r.op), rec: Math.round(r.rec),
    ...(!r.eligible ? { status: 'Not yet eligible', tone: 'neutral', icon: 'Hourglass' } : r.timing ? { status: 'Reconciled, with a timing note', tone: 'good', icon: 'BadgeCheck' } : { status: 'Reconciled', tone: 'good', icon: 'BadgeCheck' }),
  }));
  rows.push({ claim: 'Purchasing lever mapping', room: 'Oakland', acct: '5010 or 5020?', op: 0, rec: 0, status: 'Mapping exception', tone: 'warn', icon: 'TriangleAlert' });
  for (const r of pk.reversed) rows.push({ claim: `${r.claim} (${r.since.split(' ')[0] === 'Aug' ? 'August' : r.since.split(' ')[0]})`, room: r.room, acct: r.gl || 'Unmapped', op: -r.removed, rec: -r.removed, status: 'Restated, credit issued', tone: 'bad', icon: 'Undo2' });
  return rows;
}
const LEVER_NAMES = { overtime: 'Overtime', labour: 'Labor overstaff', void_comp: 'Voids & comps', menu_margin: 'Menu margin', mix: 'Mix shift', turns: 'Table turns' };
const DEFAULT_GL = { overtime: '6020 Wages, overtime', labour: '6010 Wages, hourly', void_comp: '4100 Sales, comps and voids', menu_margin: '4000 Food sales', mix: '4000 Food sales', turns: '4000 Food sales' };
const c$ = (c) => cvMoney(c / 100, { cents: true });
const mName = (p) => new Date(`${p}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/* A real group's period package: what each verified test contributes, where it lands in the books, approve or dispute. */
function AccountantReal() {
  const cv = useCv();
  const eng = useEngine();
  const load = useLoad(() => fetchJson('/api/billing'), [eng.org?.id]);
  const b = load.data;
  const [picked, setPeriod] = React.useState(null);
  const [pkg, setPkg] = useSaved('billing', { status: 'open' }, { group: true });
  const [gl, setGl] = useSaved('glmap', {}, { group: true });
  const [books, setBooks] = useSaved('billing.books', {}, { group: true });
  const [draftBooks, setDraftBooks] = React.useState(/** @type {Record<string, string>} */ ({}));
  const canWrite = can(eng.viewer?.role, 'books.write');
  const [draftGl, setDraftGl] = React.useState({});
  const [disputing, setDisputing] = React.useState(false);
  const [note, setNote] = React.useState('');
  if (load.loading) return <Waiting what="the month’s package" lines={4} />;
  if (!b) return <Failed what="the month’s package" error={load.error} kept="Nothing is approved or disputed until it loads." onRetry={load.retry} />;
  // The last closed month first (it is the one to review); the current month while nothing has closed.
  const period = picked ?? b.invoices.find((i) => i.period !== b.current)?.period ?? b.current;
  if (!b.invoices?.length || !period) return <Empty title="No month to review yet">A package appears here at the end of the first month a test verifies. Until then there is nothing to approve, dispute or map.</Empty>;
  const inv = b.invoices.find((i) => i.period === period);
  const forThis = !pkg.period || pkg.period === period;
  const state = disputing ? 'dispute' : forThis ? pkg.status : 'open';
  const levers = [...new Set((eng.windows || []).filter((w) => w.status === 'verified' || w.status === 'reversed').map((w) => w.lever))];
  const winOf = (id) => (eng.windows || []).find((w) => w.id === id);
  const accr = inv?.accruals || [];
  const month = books[period] || {};
  const open = inv?.status !== 'final';
  // What the books show for each saving: typed here and not saved yet, else saved, else nothing.
  const typed = (id) => draftBooks[id] ?? (month[id] != null ? (month[id] / 100).toFixed(2) : '');
  const missing = accr.filter((a) => a.booksCents == null && month[a.windowId] == null).length;
  const dirty = Object.keys(draftBooks).length > 0;
  const saveBooks = (values) => {
    const next = { ...month };
    for (const [id, v] of Object.entries(values)) { const n = Number(String(v).replace(/[$,\s]/g, '')); if (String(v).trim() !== '' && Number.isFinite(n) && n >= 0) next[id] = Math.round(n * 100); }
    if (setBooks((m) => ({ ...m, [period]: next }), `Books figures for ${mName(period)}`) === false) return;
    setDraftBooks({});
    setTimeout(load.retry, 700);
    cv.toast('Books figures saved. Each saving now counts at the lesser of our figure and your books.');
  };
  const csv = () => {
    const by = forThis && pkg.status === 'approved' && pkg.by ? `Approved by ${pkg.by.name}${pkg.version ? `, version ${pkg.version}` : ''}${pkg.at ? `, ${pkg.at.slice(0, 10)}` : ''}` : 'Not approved';
    const rows = [['Period', 'Test', 'Room', 'Account', 'Days', 'Our lower bound', 'Your books', 'Reconciled'], ...accr.map((a) => [period, a.title, a.roomId, gl[winOf(a.windowId)?.lever]?.account ?? '', a.days, ((a.opCents ?? a.cents) / 100).toFixed(2), a.booksCents != null ? (a.booksCents / 100).toFixed(2) : '', (a.cents / 100).toFixed(2)]), ...(inv?.lines || []).map((l) => [period, l.label, '', '', '', '', '', (l.cents / 100).toFixed(2)]), [period, by, '', '', '', '', '', '']];
    const text = rows.map((r) => r.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
    a.download = `coversight-package-${period}.csv`;
    a.click();
  };
  return (
    <>
      {load.failed && <Failed what="the latest package" error={load.error} kept="The figures below are from the last good load." onRetry={load.retry} />}
      <div className="cv-row" style={{ gap: 8 }}>
        <span className="cv-small" style={{ fontWeight: 600 }}>Period</span>
        <select className="input" style={{ width: 'auto' }} value={period} onChange={(e) => { setPeriod(e.target.value); setDisputing(false); }} aria-label="Period">
          {b.invoices.map((i) => <option key={i.period} value={i.period}>{mName(i.period)}{i.status === 'final' ? ' · invoiced' : ''}</option>)}
        </select>
        <span style={{ flex: 1 }} />
        {state === 'open' && inv?.status !== 'final' && canWrite && <><Button variant="secondary" onClick={() => { setNote(''); setDisputing(true); }}>Dispute a line</Button><Button disabled={missing > 0 || dirty} title={missing ? `Enter what your books show for ${missing === 1 ? 'the 1 saving' : `all ${missing} savings`} first` : dirty ? 'Save the books figures first' : undefined} onClick={() => { /* false: the decision was held (the last refresh failed) or refused, and the engine says so; nothing is called approved. */ if (setPkg({ status: 'approved', period, at: new Date().toISOString() }, `${mName(period)} package approved`) === false) return; setTimeout(load.retry, 700); cv.toast(`${mName(period)} approved. The owner can now finalize the invoice.`); }}>Approve package</Button></>}
        {state === 'approved' && <Pill tone="good" icon="BadgeCheck">Approved{pkg.by?.name ? ` by ${pkg.by.name}` : ''} {pkg.at ? new Date(pkg.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''}{pkg.version ? ` · version ${pkg.version}` : ''}</Pill>}
        {state === 'disputed' && <Pill tone="warn" icon="MessageSquareWarning">Dispute open</Pill>}
        {(state === 'approved' || state === 'disputed') && inv?.status !== 'final' && canWrite && <Button size="sm" variant="ghost" icon="Undo2" onClick={() => setPkg({ status: 'open', period }, `${mName(period)} package reopened`)}>Reopen</Button>}
        <Button size="sm" variant="secondary" icon="Download" onClick={csv}>CSV</Button>
      </div>
      <SaveState k="billing" what="the package decision" group />
      {state === 'open' && open && canWrite && missing > 0 && <span className="cv-small cv-muted" data-books-needed>To approve, enter what your books show for {missing === 1 ? 'the 1 saving' : `all ${missing} savings`} below. Each counts at the lesser of our lower bound and your books.</span>}
      {state === 'approved' && open && inv && pkg.reconciledCents != null && (pkg.reconciledCents !== inv.reconciledCents || pkg.totalCents !== inv.totalCents) && <Callout tone="warn">The figures changed after this approval ({c$(pkg.reconciledCents)} then, {c$(inv.reconciledCents)} now). Approve again before the invoice can be finalized.</Callout>}
      <AsOf at={load.at ?? undefined} label="Figures as of" />
      {state === 'disputed' && pkg.note && <Callout tone="warn" icon="MessageSquareWarning">Dispute{pkg.by?.name ? ` from ${pkg.by.name}` : ''}: {pkg.note}</Callout>}
      {state === 'dispute' && (
        <section className="cv-card">
          <label htmlFor="cv-dispute" className="cv-small" style={{ fontWeight: 600 }}>What doesn&apos;t match your books?</label>
          <textarea id="cv-dispute" rows={3} className="input" style={{ width: '100%', padding: 10 }} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
          <div className="cv-row"><Button size="sm" disabled={!note.trim()} onClick={() => { /* Held or refused: the form stays open with what was typed, and nothing is called recorded. */ if (setPkg({ status: 'disputed', note, period, at: new Date().toISOString() }, `Dispute on the ${mName(period)} package`) === false) return; setDisputing(false); cv.toast('Dispute recorded. The invoice can’t be finalized until it’s resolved.'); }}>Send dispute</Button><Button size="sm" variant="ghost" onClick={() => setDisputing(false)}>Cancel</Button></div>
        </section>
      )}
      <section className="cv-card flush">
        <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Package lines">
          <table className="cv-table">
            <thead><tr><th>Verified saving</th><th>Room</th><th>Account</th><th className="r">Days</th><th className="r">Our lower bound</th><th className="r">Your books show</th><th className="r">Reconciled</th></tr></thead>
            <tbody>
              {!accr.length && <tr><td colSpan={7} className="cv-small cv-muted">No verified savings accrued in {mName(period)}. Only tests that passed their 28 days count, at their cautious lower bound.</td></tr>}
              {accr.map((a) => {
                const op = a.opCents ?? a.cents;
                const edit = open && canWrite && state !== 'approved';
                return (
                  <tr key={a.windowId} data-books-row>
                    <td style={{ fontWeight: 600 }}>{a.title}</td><td>{CV_LOCS.find((l) => l.id === a.roomId)?.short ?? a.roomId}</td><td className="cv-small">{gl[winOf(a.windowId)?.lever]?.account ?? <span className="cv-faint">not mapped</span>}</td><td className="r">{a.days}</td>
                    <td className="r">{c$(op)}</td>
                    <td className="r">{edit ? (
                      <span className="cv-row nowrap" style={{ gap: 6, justifyContent: 'flex-end' }}>
                        $<input className="input" inputMode="decimal" style={{ width: 110, textAlign: 'right' }} value={typed(a.windowId)} placeholder="0.00" onChange={(e) => setDraftBooks({ ...draftBooks, [a.windowId]: e.target.value })} aria-label={`What your books show for ${a.title}`} />
                        {typed(a.windowId) === '' && <Button size="sm" variant="ghost" onClick={() => setDraftBooks({ ...draftBooks, [a.windowId]: (op / 100).toFixed(2) })}>Same</Button>}
                      </span>
                    ) : (a.booksCents ?? month[a.windowId]) != null ? c$(a.booksCents ?? month[a.windowId]) : <span className="cv-faint">not entered</span>}</td>
                    <td className="r" style={{ fontWeight: 600 }}>{c$(a.cents)}{a.booksCents != null && a.booksCents < op && <div className="cv-xs cv-muted">capped at your books</div>}</td>
                  </tr>
                );
              })}
              {inv && <tr><td colSpan={6} style={{ fontWeight: 700 }}>Reconciled for {mName(period)}</td><td className="r" style={{ fontWeight: 700 }}>{c$(inv.reconciledCents)}</td></tr>}
            </tbody>
          </table>
        </div>
        {open && canWrite && state !== 'approved' && accr.length > 0 && (
          <div className="cv-row" style={{ gap: 8, padding: '12px 16px', flexWrap: 'wrap' }}>
            <Button size="sm" disabled={!dirty} onClick={() => saveBooks(draftBooks)}>Save books figures</Button>
            {missing > 0 && <Button size="sm" variant="ghost" onClick={() => saveBooks(Object.fromEntries(accr.filter((a) => month[a.windowId] == null && draftBooks[a.windowId] == null).map((a) => [a.windowId, ((a.opCents ?? a.cents) / 100).toFixed(2)]).concat(Object.entries(draftBooks))))}>My books agree with every line</Button>}
            {dirty && <Button size="sm" variant="ghost" onClick={() => setDraftBooks({})}>Undo typing</Button>}
            <SaveState k="billing.books" what="the books figures" group />
          </div>
        )}
      </section>
      <section className="cv-card">
        <div className="cv-card-head"><span className="cv-h4">Where savings land in your books</span><span className="cv-xs cv-faint">Only a named person confirms a mapping</span></div>
        <SaveState k="glmap" what="the account mapping" group />
        {levers.length === 0 ? <span className="cv-small cv-muted">Nothing to map until a test verifies.</span> : levers.map((k) => (
          <div key={k} className="cv-row nowrap" style={{ gap: 8 }}>
            <span className="cv-small" style={{ width: 150, fontWeight: 600 }}>{LEVER_NAMES[k] || k}</span>
            <input className="input" style={{ flex: 1 }} value={draftGl[k] ?? gl[k]?.account ?? DEFAULT_GL[k] ?? ''} onChange={(e) => setDraftGl({ ...draftGl, [k]: e.target.value })} aria-label={`${LEVER_NAMES[k] || k} account`} />
            {gl[k] && !draftGl[k] ? <Pill tone="good" icon="CircleCheck">Confirmed {new Date(gl[k].at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</Pill> : <Button size="sm" icon="Check" onClick={() => { const account = (draftGl[k] ?? DEFAULT_GL[k] ?? '').trim(); if (!account) return; if (setGl((m) => ({ ...m, [k]: { account, by: eng.viewer?.anonymous ? 'Guest' : 'you', at: new Date().toISOString() } }), `${LEVER_NAMES[k]} mapped to ${account}`) === false) return; setDraftGl((d) => { const n = { ...d }; delete n[k]; return n; }); cv.toast('Mapping confirmed.'); }}>Confirm</Button>}
          </div>
        ))}
      </section>
    </>
  );
}

/**
 * The room's P&L lines by accounting period: sales, food, labor and prime
 * cost, summed from the same weekly figures every other page reads. The
 * group picks how it closes its books; the CSV drops into a P&L workbook.
 */
function PeriodPnl() {
  const eng = useEngine();
  const [cal, setCal] = useSaved('accountant.calendar', { calendar: 'month' }, { group: true });
  const real = eng.mode === 'server' && !!eng.org && !eng.org.sample;
  const rows = (CV_D.hist?.rows || []).filter((r) => !real || r.own);
  const periods = periodPnl(rows, cal.calendar).slice(-6).reverse();
  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  const download = () => {
    const blob = new Blob([pnlCsv(periodPnl(rows, cal.calendar), { room: CV_D.profile.name })], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `coversight-pnl-${CV_D.id}-${cal.calendar}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <div className="cv-card" style={{ padding: 18 }} data-period-pnl>
      <div className="cv-row" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div className="cv-col" style={{ gap: 2, flex: 1, minWidth: 220 }}>
          <span className="cv-h3">Sales, food and labor by period · {CV_D.profile.short}</span>
          <span className="cv-small cv-muted">The same weekly figures as This week, grouped the way you close your books. {cal.calendar === 'month' ? 'A week belongs to the month it ends in.' : 'Week 1 is the week that holds January 1.'}</span>
        </div>
        <label className="cv-row" style={{ gap: 8 }}>
          <span className="cv-small" style={{ fontWeight: 600 }}>We close by</span>
          <select className="input" style={{ width: 'auto' }} value={cal.calendar} onChange={(e) => setCal({ calendar: e.target.value }, `Books close by ${CALENDARS[e.target.value].label.toLowerCase()}`)}>
            {Object.entries(CALENDARS).map(([k, c]) => <option key={k} value={k}>{c.label}</option>)}
          </select>
        </label>
        <Button variant="secondary" icon="Download" disabled={!periods.length} onClick={download}>Download P&amp;L lines (CSV)</Button>
      </div>
      {periods.length ? (
        <div style={{ overflowX: 'auto', marginTop: 12 }}>
          <table className="cv-table">
            <thead><tr><th>Period</th><th className="r">Weeks</th><th className="r">Net sales</th><th className="r">Food cost</th><th className="r">Labor</th><th className="r">Prime cost</th><th className="r">Kept after food and labor</th></tr></thead>
            <tbody>
              {periods.map((p) => (
                <tr key={p.id}>
                  <td>{p.label}{p.complete === false && <span className="cv-xs cv-muted"> · part period</span>}</td>
                  <td className="r">{p.weeks.length}</td>
                  <td className="r">{cvMoney(Math.round(p.net))}</td>
                  <td className="r">{cvMoney(Math.round(p.food))} <span className="cv-xs cv-muted">{pct(p.foodRate)}</span></td>
                  <td className="r">{cvMoney(Math.round(p.labour))} <span className="cv-xs cv-muted">{pct(p.labourRate)}</span></td>
                  <td className="r" style={{ fontWeight: 700 }}>{pct(p.prime)}</td>
                  <td className="r">{cvMoney(Math.round(p.earned))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty title="No closed week yet">This fills in once there is a week of your own sales. Add them on Data, or connect Toast.</Empty>}
      <SaveState k="accountant.calendar" what="how you close your books" group />
      <div className="cv-row" style={{ marginTop: 10, gap: 8 }}><Claim k="mod" /><span className="cv-xs cv-muted">Food cost is plates sold × recipe cost, not invoices. Rent and other costs are not included.</span></div>
    </div>
  );
}

function CvAccountant() {
  const eng = useEngine();
  /* A real group's package is for the roles that read the books (lib/auth/roles.js); anyone else gets the sample's story, as the server would refuse them the books. */
  if (eng.mode === 'server' && eng.org && !eng.org.sample && can(eng.viewer?.role, 'books.view')) {
    return (
      <div className="cv-page wide">
        <PageHead over={`For the group controller · ${eng.org.name}`} q="The period package"
          sub="Every verified saving in the month, at its cautious lower bound, where it lands in your books, and the approval the invoice waits on. Download it as CSV for your close." />
        <ClientList />
        <AccountantReal />
        <VerifiedRecordCard />
        <PeriodPnl />
      </div>
    );
  }
  return <CvAccountantSample />;
}

function CvAccountantSample() {
  const cv = useCv();
  const [pkg, setPkg] = useSaved("billing", { status: "open" }, { group: true });
  const [disputing, setDisputing] = React.useState(false);
  const pk = React.useMemo(() => samplePackage(CV_DS, CV_DS.close?.period || '2026-09'), []);
  const CV_RECON = sampleRecon(pk);
  const lead = [...pk.rows].filter((r) => r.books != null).sort((a, b) => b.op - a.op)[0];
  const [note, setNote] = React.useState("");
  const state = disputing ? "dispute" : pkg.status;
  const [mapping, setMapping] = React.useState(null);
  const boxes = lead ? [
    { k: "Operational point estimate", v: Math.round(lead.point), rule: "context only" },
    { k: "Operational lower bound", v: Math.round(lead.op), rule: "the claim" },
    { k: `Ledger movement, ${String(lead.gl || '').split(' ')[0]}, September`, v: lead.books, rule: "observed in your books" },
    ...(lead.timing ? [{ k: "Timing: lands in October", v: -lead.timing, rule: "identified, not netted", minus: true }] : []),
    ...(lead.variance ? [{ k: `Variance: ${lead.varianceNote}`, v: -lead.variance, rule: "explained, not absorbed", minus: true }] : []),
    { k: "Reconciled for September", v: Math.round(lead.rec), rule: "lesser of the two", final: true },
  ] : [];
  return (
    <div className="cv-page wide">
      <PageHead over="For the group controller · Rosewood Restaurant Group" q="September period package"
        sub="A package, not a dashboard login. Every claim with its source lineage, the evidence that the change happened, the method and interval, the bridge to your ledger, and every reversal in the period."
        right={state === "open" ? <><Button variant="secondary" onClick={() => setDisputing(true)}>Dispute a line</Button><Button icon="Check" onClick={() => { if (setPkg({ status: "approved", period: "2026-09", at: new Date().toISOString() }, "September package approved") === false) return; cv.toast(`September package approved. Fee basis locked at ${cvMoney(Math.round(pk.reconciled))}.`); }}>Approve package</Button></> : state === "dispute" ? null : <><Pill tone={state === "approved" ? "good" : "warn"} icon={state === "approved" ? "BadgeCheck" : "MessageSquareWarning"}>{state === "approved" ? `Approved ${pkg.at ? new Date(pkg.at).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : ""}` : "Dispute open"}</Pill><Button size="sm" variant="ghost" icon="Undo2" onClick={() => setPkg({ status: "open" }, "September package reopened")}>Reopen</Button></>} />
      {state === "dispute" && (
        <section className="cv-card">
          <label htmlFor="cv-dispute" className="cv-small" style={{ fontWeight: 600 }}>What doesn't match your books?</label>
          <textarea id="cv-dispute" rows={3} className="input" style={{ width: "100%", padding: 10, borderRadius: "var(--radius-md)", border: "1px solid var(--border-strong)", background: "var(--surface)", color: "var(--fg-1)", font: "inherit" }} placeholder="Which line, and what your books show for it" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
          <div className="cv-row"><Button size="sm" disabled={!note.trim()} onClick={() => { if (setPkg({ status: "disputed", note, period: "2026-09", at: new Date().toISOString() }, "Dispute sent on the September package") === false) return; setDisputing(false); cv.toast("Dispute sent. The line is frozen until it's resolved."); }}>Send dispute</Button><Button size="sm" variant="ghost" onClick={() => setDisputing(false)}>Cancel</Button></div>
        </section>
      )}
      <section className="cv-card">
        <div className="cv-card-head">
          <div className="cv-col" style={{ gap: 2 }}><span className="cv-h4">The bridge, for one claim</span><span className="cv-small cv-faint">{lead ? `${lead.room} · ${lead.claim} · September, ${lead.days} days` : 'No claim with a ledger figure this month'}</span></div>
          <span className="cv-small cv-muted">Every step subtracts. None may add.</span>
        </div>
        <div className="cv-bridge">
          {boxes.map((b) => (
            <div key={b.k} className={`cv-bbox ${b.minus ? "minus" : ""} ${b.final ? "final" : ""}`}>
              <span className="k">{b.k}</span>
              <span className="v">{cvMoney(b.v)}</span>
              <span className="rule">{b.rule}</span>
            </div>
          ))}
        </div>
        <span className="cv-small cv-muted">Fee basis for this claim: <b className="cv-num">≤ {lead ? cvMoney(Math.round(lead.rec)) : '$0'}</b>. If your books support less than our lower bound, the claim is capped at your figure and the gap is shown. We never argue with the books.</span>
      </section>
      <section className="cv-card flush">
        <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Scrollable table">
          <table className="cv-table">
            <thead><tr><th>Claim</th><th>Room</th><th>Account</th><th className="r">Operational</th><th className="r">Reconciled</th><th>Status</th></tr></thead>
            <tbody>
              {CV_RECON.map((r) => (
                <tr key={r.claim}>
                  <td style={{ fontWeight: 600 }}>{r.claim}</td>
                  <td>{r.room}</td>
                  <td className="cv-small">{r.acct}</td>
                  <td className="r">{r.op ? cvMoney(r.op) : "—"}</td>
                  <td className="r">{r.rec ? cvMoney(r.rec) : "—"}</td>
                  <td><Pill tone={r.tone} icon={r.icon}>{r.status}</Pill></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="cv-card">
        <div className="cv-card-head"><span className="cv-h4">One mapping needs you</span><Pill tone="warn" icon="TriangleAlert">Blocks reconciliation for 5010</Pill></div>
        <p className="cv-small cv-muted" style={{ lineHeight: 1.55, maxWidth: "75ch" }}>The new purchasing lever needs to know where vendor price changes land. The reconciliation agent proposes <b>5010 Food cost, proteins</b> for salmon and <b>5020 Food cost, produce</b> for romaine from your invoice history. An agent can propose a mapping. Only a named person can confirm it, once per mapping.</p>
        {mapping ? <Callout tone={mapping === "ok" ? "good" : ""} icon={mapping === "ok" ? "CircleCheck" : "Pencil"}>{mapping === "ok" ? "Mapping confirmed by you, version 3, effective Oct 1." : "Opened in the mapping editor."}</Callout> :
          <div className="cv-row"><Button size="sm" variant="secondary" icon="Check" onClick={() => setMapping("ok")}>Confirm mapping</Button><Button size="sm" variant="secondary" onClick={() => setMapping("edit")}>Change it</Button></div>}
      </section>
      <VerifiedRecordCard />
      <PeriodPnl />
    </div>
  );
}

export { CvAccountant };
