'use client';

import * as React from 'react';
import { Button } from '../../kit';
import { useEngine, useSaved } from '../../engine';
import { useCv, cvMoney, CV_D, CV_NOW, CV_DS, CV_LOCS, Claim, Pill, Callout, PageHead } from '../core';
import { samplePackage } from '../../../lib/data/sample-close.js';
import { booksSplit, packageCsv, packageKey } from '../../../lib/data/billing.js';
import { can } from '../../../lib/auth/roles.js';
import { CALENDARS, periodPnl, pnlCsv } from '../../../lib/data/periods';
import { booksBridge } from '../../../lib/data/books-bridge';
import { groupFetch } from '../../../lib/client/backend';
import { pnlNow } from '../../../lib/data/pnl-now.js';
import { clockMinutes, tonight } from '../../../lib/data/page/today-brief';
import { useCovercastState } from '../covercast';
import { ClientList, VerifiedRecordCard } from '../brain-ui';
import { AsOf, Empty, Failed, SaveState, Waiting, fetchJson, useLoad } from '../states';

/* ================================================================ Accountant */
/** The sample's September claims, computed from its packets and books (lib/data/sample-close.js). */
function sampleRecon(pk) {
  const rows = pk.rows.map((r) => ({
    claim: r.claim, room: r.room, acct: r.gl || 'Unmapped', op: Math.round(r.op), rec: Math.round(r.rec),
    ...(!r.eligible ? { status: 'Not ready yet', tone: 'neutral', icon: 'Hourglass' } : r.timing ? { status: 'Matches your books, part lands next month', tone: 'good', icon: 'BadgeCheck' } : { status: 'Matches your books', tone: 'good', icon: 'BadgeCheck' }),
  }));
  rows.push({ claim: 'Supplier prices: which account?', room: 'Oakland', acct: '5010 or 5020?', op: 0, rec: 0, status: 'Needs an account', tone: 'warn', icon: 'TriangleAlert' });
  for (const r of pk.reversed) rows.push({ claim: `${r.claim} (${r.since.split(' ')[0] === 'Aug' ? 'August' : r.since.split(' ')[0]})`, room: r.room, acct: r.gl || 'Unmapped', op: -r.removed, rec: -r.removed, status: 'Removed before it was billed, so no fee and no credit', tone: 'bad', icon: 'Undo2' });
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
  // What the books support, from the month's own lines (a final invoice's are frozen): the server's split, the same one Billing and the ledger show.
  const bk = inv?.books ?? booksSplit(accr);
  const dirty = Object.keys(draftBooks).length > 0;
  const saveBooks = (values) => {
    const next = { ...month };
    for (const [id, v] of Object.entries(values)) { const n = Number(String(v).replace(/[$,\s]/g, '')); if (String(v).trim() !== '' && Number.isFinite(n) && n >= 0) next[id] = Math.round(n * 100); }
    if (setBooks((m) => ({ ...m, [period]: next }), `Books figures for ${mName(period)}`) === false) return;
    setDraftBooks({});
    setTimeout(load.retry, 700);
    cv.toast('Saved. We bill on whichever is lower: our figure or your books.');
  };
  const csv = () => {
    const by = forThis && pkg.status === 'approved' && pkg.by ? `Approved by ${pkg.by.name}${pkg.version ? `, version ${pkg.version}` : ''}${pkg.at ? `, ${pkg.at.slice(0, 10)}` : ''}` : 'Not approved';
    const text = packageCsv({ period, accruals: accr, lines: inv?.lines || [], approvedBy: by, accountOf: (a) => gl[winOf(a.windowId)?.lever]?.account });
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
        {state === 'open' && inv?.status !== 'final' && canWrite && <><Button variant="secondary" onClick={() => { setNote(''); setDisputing(true); }}>Dispute a line</Button><Button disabled={missing > 0 || dirty} title={missing ? `Enter what your books show for ${missing === 1 ? 'the 1 saving' : `all ${missing} savings`} first` : dirty ? 'Save the books figures first' : undefined} onClick={() => { /* false: the decision was held (the last refresh failed) or refused, and the engine says so; nothing is called approved. */ if (setPkg({ status: 'approved', period, at: new Date().toISOString() }, `${mName(period)} package approved`) === false) return; setTimeout(load.retry, 700); cv.toast(`${mName(period)} approved. The owner can now finalize the invoice.`); }}>Approve the month</Button></>}
        {state === 'approved' && <Pill tone="good" icon="BadgeCheck">Approved{pkg.by?.name ? ` by ${pkg.by.name}` : ''} {pkg.at ? new Date(pkg.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''}{pkg.version ? ` · version ${pkg.version}` : ''}</Pill>}
        {state === 'disputed' && <Pill tone="warn" icon="MessageSquareWarning">Dispute open</Pill>}
        {(state === 'approved' || state === 'disputed') && inv?.status !== 'final' && canWrite && <Button size="sm" variant="ghost" icon="Undo2" onClick={() => setPkg({ status: 'open', period }, `${mName(period)} package reopened`)}>Reopen</Button>}
        <Button size="sm" variant="secondary" icon="Download" onClick={csv}>CSV</Button>
      </div>
      <SaveState k="billing" what="the package decision" group />
      {state === 'open' && open && canWrite && missing > 0 && <span className="cv-small cv-muted" data-books-needed>To approve, type what your books show for {missing === 1 ? 'the 1 saving' : `all ${missing} savings`} below. We bill on whichever is lower.</span>}
      {state === 'approved' && open && inv && pkg.reconciledCents != null && (pkg.reconciledCents !== inv.reconciledCents || pkg.totalCents !== inv.totalCents) && <Callout tone="warn">The figures changed after this approval ({c$(pkg.reconciledCents)} then, {c$(inv.reconciledCents)} now). Approve again before the invoice can be finalized.</Callout>}
      {state === 'approved' && open && inv && pkg.reconciledCents === inv.reconciledCents && pkg.totalCents === inv.totalCents && pkg.lines && pkg.accruals && packageKey(pkg) !== packageKey(inv) && <Callout tone="warn">A line changed after this approval, though the total is the same. Approve again before the invoice can be finalized.</Callout>}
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
            <thead><tr><th>Verified saving</th><th>Room</th><th>Account</th><th className="r">Days</th><th className="r">We&apos;re sure we saved</th><th className="r">Your books show</th><th className="r">We bill on</th></tr></thead>
            <tbody>
              {!accr.length && <tr><td colSpan={7} className="cv-small cv-muted">No proven savings in {mName(period)}. Only changes that passed their 28-day test count.</td></tr>}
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
                    <td className="r" style={{ fontWeight: 600 }} data-books-state={a.booksCents == null ? 'awaiting' : 'checked'}>{a.booksCents == null
                      ? <><span className="cv-muted">Awaiting books</span><div className="cv-xs cv-muted">{c$(op)} once your books show it</div></>
                      : <>{c$(a.cents)}{a.booksCents < op && <div className="cv-xs cv-muted">{c$(op - a.cents)} not in your books</div>}</>}</td>
                  </tr>
                );
              })}
              {inv && <tr data-books-total="reconciled"><td colSpan={6} style={{ fontWeight: 700 }}>Reconciled with your books, {mName(period)}</td><td className="r" style={{ fontWeight: 700 }}>{c$(bk.confirmedReconciledCents)}</td></tr>}
              {inv && bk.pendingLines > 0 && <tr data-books-total="awaiting"><td colSpan={6}>Awaiting books ({bk.pendingLines === 1 ? '1 saving' : `${bk.pendingLines} savings`}): not reconciled until your books show it</td><td className="r">{c$(bk.pendingBooksCents)}</td></tr>}
              {inv && bk.unsupportedByBooksCents > 0 && <tr data-books-total="unsupported"><td colSpan={6}>Not supported by your books: never billed</td><td className="r">{c$(bk.unsupportedByBooksCents)}</td></tr>}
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
      <OutsideCheck period={period} approved={state === 'approved' && pkg.period === period} canWrite={canWrite} />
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

const ATTEST_WORDS = {
  requested: ['Waiting for them', 'neutral'],
  signed: ['Signed off', 'good'],
  declined: ['Declined', 'warn'],
  expired: ['Link expired', 'neutral'],
  superseded: ['No longer covers this month', 'warn'],
};

/**
 * The outside check (lib/data/attest.js): once the month is approved here, an accountant outside the group can
 * check the same statement and sign it, through a one-time link the group passes on itself. Coversight sends nothing.
 */
function OutsideCheck({ period, approved, canWrite }) {
  const cv = useCv();
  const eng = useEngine();
  const load = useLoad(() => fetchJson('/api/billing/attest'), [eng.org?.id, period]);
  const [made, setMade] = React.useState(/** @type {null | { period: string, link: string, code: string }} */ (null));
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(/** @type {string | null} */ (null));
  const checks = load.data?.checks ?? [];
  const c = checks.find((x) => x.period === period) ?? null;
  const link = made?.period === period ? `${window.location.origin}${made.link}` : null;
  const open = async () => {
    setBusy(true); setError(null);
    try {
      const b = await fetchJson('/api/billing/attest', { method: 'POST', body: JSON.stringify({ period }) });
      setMade({ period, link: b.link, code: b.code });
      load.retry();
    } catch (e) { setError(e instanceof Error ? e.message : 'That did not go through.'); }
    setBusy(false);
  };
  const copy = async () => { try { await navigator.clipboard.writeText(link); cv.toast('Link copied. Send it to your outside accountant.'); } catch { cv.toast('Select the link and copy it.'); } };
  const [word, tone] = c ? ATTEST_WORDS[c.state] ?? ATTEST_WORDS.requested : [null, null];
  const d = c?.decision;
  return (
    <section className="cv-card" data-outside-check={c?.state ?? 'none'}>
      <div className="cv-card-head">
        <div className="cv-col" style={{ gap: 2 }}><span className="cv-h4">Independent review</span><span className="cv-small cv-muted">An accountant outside the group checks {mName(period)} against your books and signs off, or says why not. A review, not an audit.</span></div>
        {word && <Pill tone={tone}>{word}</Pill>}
      </div>
      {load.failed && <Failed what="the outside checks" error={load.error} kept="Nothing is sent or changed until they load." onRetry={load.retry} />}
      {c?.state === 'signed' && d && <p className="cv-small" style={{ margin: 0 }}>Signed by <b>{d.name}</b>{d.firm ? `, ${d.firm}` : ''}{d.credential ? ` (${d.credential})` : ''} on {new Date(d.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}. Statement <span className="cv-num">{c.code}</span>.</p>}
      {c?.state === 'declined' && d && <Callout tone="warn">{d.name} declined: {d.note}</Callout>}
      {c?.state === 'superseded' && <span className="cv-small cv-muted">The month was approved again with different lines after this was sent, so it no longer covers {mName(period)}. Send the new statement.</span>}
      {c?.state === 'requested' && !link && <span className="cv-small cv-muted">Sent {new Date(c.requestedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, open until {new Date(c.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}. Statement <span className="cv-num">{c.code}</span>.</span>}
      {link && (
        <div className="cv-col" style={{ gap: 6 }} data-attest-link>
          <span className="cv-small" style={{ fontWeight: 600 }}>The link for your outside accountant. It is shown this once.</span>
          <div className="cv-row nowrap" style={{ gap: 8 }}>
            <input className="input" readOnly value={link} aria-label="Link for your outside accountant" onFocus={(e) => e.target.select()} style={{ flex: 1, minWidth: 0 }} />
            <Button size="sm" variant="secondary" onClick={copy}>Copy link</Button>
          </div>
          <span className="cv-xs cv-muted">It opens this month’s statement and nothing else. Coversight does not email it: you choose who gets it.</span>
        </div>
      )}
      {!approved && <span className="cv-small cv-muted" data-attest-needs="approval">Approve {mName(period)} first. Only an approved month goes out, exactly as approved.</span>}
      {approved && canWrite && c?.state !== 'signed' && !link && (
        <div className="cv-row"><Button variant="secondary" disabled={busy} onClick={open}>{busy ? 'Working…' : c ? 'Make a new link' : 'Ask an outside accountant to sign off'}</Button></div>
      )}
      {error && <Callout tone="warn">{error}</Callout>}
    </section>
  );
}

/**
 * The room's P&L lines by accounting period: sales, food, labor and prime
 * cost, summed from the same weekly figures every other page reads. The
 * group picks how it closes its books; the CSV drops into a P&L workbook.
 */
function PeriodPnl() {
  const cv = useCv();
  const eng = useEngine();
  const [cal, setCal] = useSaved('accountant.calendar', { calendar: 'month' }, { group: true });
  const real = eng.mode === 'server' && !!eng.org && !eng.org.sample;
  const rows = (CV_D.hist?.rows || []).filter((r) => !real || r.own);
  const periods = periodPnl(rows, cal.calendar).slice(-6).reverse();
  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  // This week so far: the same running read as Today's "Kept so far today" tile (lib/data/pnl-now.js), never booked.
  const { cc } = useCovercastState(CV_D.room, CV_D.id, eng.mode === 'server');
  const live = cc ? pnlNow(CV_D, { today: CV_NOW.iso, nowMin: clockMinutes(CV_NOW.time), cc, pace: tonight(CV_D, CV_NOW, { covercast: cc })?.pace ?? null }) : null;
  const wk = live?.week?.kept != null ? live.week : null;
  // The verified savings beside each month (lib/data/books-bridge.js), from the same record the Verified record card reads.
  const [record, setRecord] = React.useState(/** @type {any} */ (null));
  React.useEffect(() => {
    if (!real) return undefined;
    let on = true;
    groupFetch('/api/brain/verified?format=json', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).then((b) => { if (on && b?.record) setRecord(b.record); }).catch(() => {});
    return () => { on = false; };
  }, [real]);
  const allPeriods = periodPnl(rows, cal.calendar);
  const bridge = real ? booksBridge(record, allPeriods, { roomId: CV_D.id, calendar: cal.calendar }) : null;
  const bridged = !!bridge && Object.keys(bridge).length > 0;
  const download = () => {
    const blob = new Blob([pnlCsv(allPeriods, { room: CV_D.profile.name, bridge: bridged ? bridge : null })], { type: 'text/csv' });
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
          <span className="cv-small cv-muted">The same weeks as This week, grouped the way you close your books. Months of whole weeks put each week in the month its Monday falls in, so a month here has 4 or 5 weeks, not its exact days.</span>
        </div>
        <label className="cv-row" style={{ gap: 8 }}>
          <span className="cv-small" style={{ fontWeight: 600 }}>We close by</span>
          <select className="input" style={{ width: 'auto' }} value={cal.calendar} onChange={(e) => { if (setCal({ calendar: e.target.value }, `Books close by ${CALENDARS[e.target.value].label.toLowerCase()}`) === false) return; cv.toast(`Table regrouped by ${CALENDARS[e.target.value].label.toLowerCase()}.`); }}>
            {Object.entries(CALENDARS).map(([k, c]) => <option key={k} value={k}>{c.label}</option>)}
          </select>
        </label>
        <Button variant="secondary" icon="Download" disabled={!periods.length} onClick={download}>Download P&amp;L lines (CSV)</Button>
      </div>
      {periods.length ? (
        <div style={{ overflowX: 'auto', marginTop: 12 }}>
          <table className="cv-table">
            <thead><tr><th>Period</th><th className="r">Weeks</th><th className="r">Net sales</th><th className="r">Food cost</th><th className="r">Labor</th><th className="r">Prime cost</th><th className="r">Kept after food and labor</th>{bridged && <th className="r">Verified savings</th>}</tr></thead>
            <tbody>
              {wk && (
                <tr data-week-so-far>
                  <td>This week so far <span className="cv-xs cv-muted">· running read, not your books</span> <Claim k="mod" bare /></td>
                  <td className="r">{wk.days.length + 1} days</td>
                  <td className="r">{cvMoney(wk.net)}</td>
                  <td className="r">{cvMoney(wk.food)} <span className="cv-xs cv-muted">{pct(wk.food / wk.net)}</span></td>
                  <td className="r">{cvMoney(wk.labour)} <span className="cv-xs cv-muted">{pct(wk.labour / wk.net)}</span></td>
                  <td className="r" style={{ fontWeight: 700 }}>{pct(wk.prime)}</td>
                  <td className="r">{cvMoney(wk.kept)}</td>
                  {bridged && <td className="r cv-muted">—</td>}
                </tr>
              )}
              {periods.map((p) => (
                <tr key={p.id}>
                  <td>{p.label}{p.complete === false && <span className="cv-xs cv-muted"> · part period</span>}</td>
                  <td className="r">{p.weeks.length}</td>
                  <td className="r">{cvMoney(Math.round(p.net))}</td>
                  <td className="r">{cvMoney(Math.round(p.food))} <span className="cv-xs cv-muted">{pct(p.foodRate)}</span></td>
                  <td className="r">{cvMoney(Math.round(p.labour))} <span className="cv-xs cv-muted">{pct(p.labourRate)}</span></td>
                  <td className="r" style={{ fontWeight: 700 }}>{pct(p.prime)}</td>
                  <td className="r">{cvMoney(Math.round(p.earned))}</td>
                  {bridged && (bridge[p.id] ? (
                    <td className="r" data-bridge={p.id}>
                      <span style={{ fontWeight: 700, color: 'var(--money-up)' }}>{cvMoney(Math.round(bridge[p.id].totalCents / 100))}</span> <Claim k="book" bare />
                      <span className="cv-xs cv-muted" style={{ display: 'block' }}>without them, kept {cvMoney(Math.round(bridge[p.id].earnedWithout))}</span>
                    </td>
                  ) : <td className="r cv-muted">None verified</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty title="No closed week yet">This fills in once there is a week of your own sales. Add them on Data, or connect Toast.</Empty>}
      <SaveState k="accountant.calendar" what="how you close your books" group />
      <div className="cv-row" style={{ marginTop: 10, gap: 8 }}><Claim k="mod" /><span className="cv-xs cv-muted">Food cost is plates sold × recipe cost, not invoices. Rent and other costs are not included.{bridged && ' Verified savings are counted by calendar month, so a month’s edge can differ from its weeks by a few days.'}</span></div>
    </div>
  );
}

function CvAccountant() {
  const eng = useEngine();
  /* A real group's package is for the roles that read the books (lib/auth/roles.js); anyone else gets the sample's story, as the server would refuse them the books. */
  if (eng.mode === 'server' && eng.org && !eng.org.sample && can(eng.viewer?.role, 'books.view')) {
    return (
      <div className="cv-page wide" data-touch>
        <PageHead over={`For the group controller · ${eng.org.name}`} q="Check the month against your books"
          sub="Type what your books show for each saving, then approve or dispute." />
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
  const pk = React.useMemo(() => samplePackage(CV_DS, CV_DS.close?.period || '2026-09'), []);
  // One approval state with Billing: the sample's September package was approved on its close date until someone reopens it.
  const [pkg, setPkg] = useSaved("billing", pk.approvedOn ? { status: "approved", period: pk.period, at: `${pk.approvedOn}T12:00:00Z` } : { status: "open" }, { group: true });
  const [disputing, setDisputing] = React.useState(false);
  const CV_RECON = sampleRecon(pk);
  const lead = [...pk.rows].filter((r) => r.books != null).sort((a, b) => b.op - a.op)[0];
  const [note, setNote] = React.useState("");
  const state = disputing ? "dispute" : pkg.status;
  const [mapping, setMapping] = React.useState(null);
  const steps = lead ? [
    { k: "Our first guess", v: Math.round(lead.point), note: "not billed" },
    { k: "What we're sure we saved", v: Math.round(lead.op), note: "our careful figure" },
    { k: "What your books show", v: lead.books, note: `account ${String(lead.gl || '').split(' ')[0]}, September` },
    ...(lead.timing ? [{ k: "Lands in October instead", v: -lead.timing, note: "moved, not dropped", minus: true }] : []),
    ...(lead.variance ? [{ k: lead.varianceNote ? `Explained gap: ${lead.varianceNote}` : "Explained gap", v: -lead.variance, note: "taken off", minus: true }] : []),
    { k: "We bill on", v: Math.round(lead.rec), note: "the lower of the two", final: true },
  ] : [];
  const [showSteps, setShowSteps] = React.useState(false);
  const top = Math.max(1, ...steps.map((b) => Math.abs(b.v || 0)));
  return (
    <div className="cv-page wide" data-touch>
      <PageHead over="For the group controller · Rosewood Restaurant Group" q="September, checked against your books"
        sub="Approve it, or dispute a line."
        right={state === "open" ? <><Button variant="secondary" onClick={() => setDisputing(true)}>Dispute a line</Button><Button icon="Check" onClick={() => { if (setPkg({ status: "approved", period: "2026-09", at: new Date().toISOString() }, "September package approved") === false) return; cv.toast(`September package approved. Fee basis locked at ${cvMoney(Math.round(pk.reconciled))}.`); }}>Approve the month</Button></> : state === "dispute" ? null : <><Pill tone={state === "approved" ? "good" : "warn"} icon={state === "approved" ? "BadgeCheck" : "MessageSquareWarning"}>{state === "approved" ? `Approved ${pkg.at ? new Date(pkg.at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : ""}` : "Dispute open"}</Pill><Button size="sm" variant="ghost" icon="Undo2" onClick={() => setPkg({ status: "open" }, "September package reopened")}>Reopen</Button></>} />
      {state === "dispute" && (
        <section className="cv-card">
          <label htmlFor="cv-dispute" className="cv-small" style={{ fontWeight: 600 }}>What doesn't match your books?</label>
          <textarea id="cv-dispute" rows={3} className="input" style={{ width: "100%", padding: 10, borderRadius: "var(--radius-md)", border: "1px solid var(--border-strong)", background: "var(--surface)", color: "var(--fg-1)", font: "inherit" }} placeholder="Which line, and what your books show for it" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
          <div className="cv-row"><Button size="sm" disabled={!note.trim()} onClick={() => { if (setPkg({ status: "disputed", note, period: "2026-09", at: new Date().toISOString() }, "Dispute sent on the September package") === false) return; setDisputing(false); cv.toast("Dispute sent. The line is frozen until it's resolved."); }}>Send dispute</Button><Button size="sm" variant="ghost" onClick={() => setDisputing(false)}>Cancel</Button></div>
        </section>
      )}
      <section className="cv-card" data-bridge>
        <div className="cv-card-head">
          <div className="cv-col" style={{ gap: 2 }}><span className="cv-h4">How one saving is checked</span><span className="cv-small cv-faint">{lead ? `${lead.room} · ${lead.claim} · September` : 'No saving with a books figure this month'}</span></div>
          {lead && <Button size="sm" variant="secondary" aria-expanded={showSteps} onClick={() => setShowSteps(!showSteps)}>{showSteps ? 'Hide the steps' : 'Show the steps'}</Button>}
        </div>
        {lead && <span className="cv-small">We bill on <b className="cv-num">{cvMoney(Math.round(lead.rec))}</b>: the lower of what we&apos;re sure we saved and what your books show.</span>}
        {showSteps && (
          <div className="cv-col" style={{ gap: 8 }} role="list" aria-label="Each step can only lower the number">
            {steps.map((b) => (
              <div key={b.k} role="listitem" className="cv-row nowrap" style={{ gap: 10 }}>
                <span className="cv-small" style={{ width: 200, flexShrink: 0, fontWeight: b.final ? 700 : 400 }}>{b.k}</span>
                <span style={{ flex: 1, minWidth: 40, height: 14, borderRadius: 'var(--r-ctl)', background: 'var(--surface-sunken)' }}>
                  <span style={{ display: 'block', height: '100%', width: `${Math.round((Math.abs(b.v || 0) / top) * 100)}%`, borderRadius: 'var(--r-ctl)', background: b.minus ? 'var(--money-down)' : b.final ? 'var(--claim-book)' : 'var(--fg-3)' }} />
                </span>
                <span className="cv-num" style={{ width: 90, textAlign: 'right', fontWeight: 600 }}>{cvMoney(b.v)}</span>
                <span className="cv-xs cv-muted" style={{ width: 150 }}>{b.note}</span>
              </div>
            ))}
            <span className="cv-xs cv-muted">Each step can only lower the number, never raise it. If your books show less than we do, we bill on your books.</span>
          </div>
        )}
      </section>
      <section className="cv-card flush">
        <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Scrollable table">
          <table className="cv-table">
            <thead><tr><th>Saving</th><th>Room</th><th>Account</th><th className="r">We&apos;re sure we saved</th><th className="r">We bill on</th><th>Status</th></tr></thead>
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
        <div className="cv-card-head"><span className="cv-h4">One account to confirm</span><Pill tone="warn" icon="TriangleAlert">Holds 5010</Pill></div>
        <p className="cv-small cv-muted" style={{ lineHeight: 1.55, maxWidth: "75ch" }}>Supplier price changes: salmon to <b>5010 Food cost, proteins</b>, romaine to <b>5020 Food cost, produce</b>? Only a person can confirm.</p>
        {mapping ? <Callout tone={mapping === "ok" ? "good" : ""} icon={mapping === "ok" ? "CircleCheck" : "Pencil"}>{mapping === "ok" ? "Confirmed by you, from Oct 1." : "Type the account you want in its place."}</Callout> :
          <div className="cv-row"><Button variant="secondary" onClick={() => setMapping("ok")}>Confirm</Button><Button variant="secondary" onClick={() => setMapping("edit")}>Change it</Button></div>}
      </section>
      <section className="cv-card" data-outside-check="sample">
        <div className="cv-card-head"><div className="cv-col" style={{ gap: 2 }}><span className="cv-h4">Independent review</span><span className="cv-small cv-muted">Once a month is approved, an accountant outside the group can check the same statement and sign off, or say why not. A review, not an audit.</span></div></div>
        <span className="cv-small cv-muted">On your own data this sends a one-time link to the accountant you choose. The sample group’s figures are never sent for an outside check.</span>
      </section>
      <VerifiedRecordCard />
      <PeriodPnl />
    </div>
  );
}

export { CvAccountant };
