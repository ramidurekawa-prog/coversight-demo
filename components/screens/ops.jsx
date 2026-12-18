'use client';

import * as React from 'react';

import { Button, Icon } from '../kit';
import { CV_D, CV_NOW, CV_ROOM, Claim, cvMoney, useCv } from './core';
import { useEngine, useSaved } from '../engine';
import { useCovercastState } from './covercast';
import { Panel } from './pages/today.review';
import { useRole } from './states';
import { can } from '../../lib/auth/roles.js';
import { orderDraft, REORDER_DAYS } from '../../lib/data/stock-now.js';
import { prepCsv, prepList } from '../../lib/data/page/prep.js';
import { buildRoster, rosterCsv } from '../../lib/data/page/roster.js';
import s from './ops.module.css';

/* ================================================================ Running the day
 * Four things a manager does every day, each folded into the page that owns
 * it (no page of their own): what is on the shelf now (Food & drink used),
 * what to prep (Kitchen speed), next week's schedule (Labor) and the P&L so
 * far (Today's tiles, Month-end books). Every figure comes from a pure reader
 * in lib/data; nothing here is sent, ordered or booked by Coversight. */

/** Minutes after midnight as "11 am" or "5:30 pm". */
const clock = (min) => { const h = Math.floor(min / 60) % 24, m = min % 60; return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`; };
const fmtDay = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const num = (v) => (v == null ? '—' : (+(+v).toFixed(v >= 100 ? 0 : 1)).toLocaleString('en-US'));
const unitWord = (u, n = 2) => (u === 'oz' ? 'oz' : u === 'lb' ? 'lb' : u === 'each' ? (n === 1 ? 'item' : 'items') : n === 1 ? u : `${u}s`);

function download(name, text) {
  const blob = new Blob([text], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------------------------------------------------------------- what's on the shelf now */

const STATE = {
  out: { chip: s.chipBad, fill: s.fillOut, say: 'May be out' },
  low: { chip: s.chipWarn, fill: s.fillLow, say: 'Order now' },
  ok: { chip: s.chipGood, fill: '', say: 'Enough' },
  needs: { chip: '', fill: '', say: 'Needs a count' },
};

/**
 * On the shelf now, on Food & drink used: each counted item's amount and how
 * many days it lasts, the low ones first, with an order draft per supplier.
 */
export function StockNow() {
  const cv = useCv();
  const role = useRole();
  const canWrite = role != null && can(role, 'room.write');
  const st = CV_D.stock;
  const [marked, setMarked] = useSaved('stock.order', {});
  const [all, setAll] = React.useState(false);
  const [copied, setCopied] = React.useState(null);
  if (!st) return null;
  const enterCount = () => cv.go('inputs', { kind: 'counts' });
  if (!st.ready) {
    return (
      <section className={s.card} aria-label="On the shelf now">
        <div className={s.head}><div className={s.headText}><h3 className={s.title}>On the shelf now</h3><span className={s.sub}>{st.needs}</span></div></div>
        <p className={s.body}>{st.countDate ? `Your last count was ${fmtDay(st.countDate)}, too long ago to work forward from.` : 'Count your top items once and Coversight keeps track of what’s left between counts.'}</p>
        {canWrite && <div className={s.row}><Button variant="secondary" onClick={enterCount}>Enter a count</Button></div>}
      </section>
    );
  }
  const max = 14;
  const rows = all ? st.rows : st.rows.slice(0, 6);
  const drafts = orderDraft(st, { room: CV_ROOM.short || CV_ROOM.name, marked: marked || {} });
  const ordered = st.low.filter((r) => marked?.[r.item]?.state === 'ordered');
  const markOrdered = (items) => setMarked((m) => ({ ...(m || {}), ...Object.fromEntries(items.map((x) => [x.item, { state: 'ordered', at: new Date().toISOString() }])) }), `Marked ordered: ${items.map((x) => x.label).join(', ')}`);
  const copy = (dr) => { navigator.clipboard?.writeText(`${dr.subject}\n\n${dr.body}`).then(() => setCopied(dr.vendor), () => setCopied(null)); };
  return (
    <section className={s.card} aria-label="On the shelf now" id="stock-now">
      <div className={s.head}>
        <div className={s.headText}>
          <h3 className={s.title}>On the shelf now</h3>
          <span className={s.sub}>Counted {fmtDay(st.countDate)}, worked forward to today at the rate that count showed</span>
        </div>
        <Claim k="mod" />
      </div>
      <div className={s.big}>
        <span className={`${s.fig} ${st.low.length ? s.figBad : s.figGood}`}>{st.low.length || 'All'}</span>
        <span className={s.sub}>{st.low.length ? `${st.low.length === 1 ? 'item runs' : 'items run'} out in under ${REORDER_DAYS} days` : 'counted items last at least 3 days'}</span>
      </div>
      <ul className={s.list} aria-label="Days each item lasts">
        {rows.map((r) => {
          const k = STATE[r.state];
          const isMarked = marked?.[r.item]?.state === 'ordered';
          return (
            <li key={r.item} className={s.item}>
              <span className={s.name}>{r.label}<small>{r.onHand == null ? r.needs : `About ${num(r.onHand)} ${unitWord(r.unit, r.onHand)} left`}</small></span>
              <span className={s.track} role="img" aria-label={r.daysLeft == null ? `${r.label}: ${r.needs}` : `${r.label}: about ${num(r.daysLeft)} days left`}>
                {r.daysLeft != null && <i className={`${s.fill} ${k.fill}`} style={{ width: `${Math.min(100, (r.daysLeft / max) * 100)}%` }} />}
                <i className={s.mark} style={{ left: `${(REORDER_DAYS / max) * 100}%` }} aria-hidden="true" />
              </span>
              <span className={s.val}>{r.daysLeft == null ? <span className={s.chip}>{k.say}</span> : isMarked ? <span className={`${s.chip} ${s.chipGood}`}>Ordered</span> : <span className={`${s.chip} ${k.chip}`}>{r.state === 'ok' ? `${num(r.daysLeft)} days` : k.say}</span>}</span>
            </li>
          );
        })}
      </ul>
      {st.rows.length > 6 && <button type="button" className="cv-link" onClick={() => setAll((x) => !x)} aria-expanded={all}>{all ? 'Show fewer' : `Show all ${st.rows.length} items`}</button>}
      {drafts.length > 0 && canWrite && (
        <div className={s.drafts}>
          <span className={s.sub}>Order drafts, one per supplier. Coversight never sends them: open one in your email or copy it.</span>
          {drafts.map((dr) => (
            <details key={dr.vendor} className={s.draft}>
              <summary><span>{dr.vendor}: {dr.items.map((x) => `${x.qty} ${unitWord(x.unit, x.qty)} ${x.label.toLowerCase()}`).join(', ')}</span><span className={s.small}>about {cvMoney(dr.value)} <Claim k="mod" bare /></span></summary>
              <pre>{dr.body}</pre>
              <div className={s.row}>
                <a className="btn btn-secondary btn-sm" href={`mailto:?subject=${encodeURIComponent(dr.subject)}&body=${encodeURIComponent(dr.body)}`}>Open in your email</a>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => copy(dr)}>{copied === dr.vendor ? 'Copied' : 'Copy'}</button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => markOrdered(dr.items)}>Mark ordered</button>
              </div>
            </details>
          ))}
        </div>
      )}
      <p className={s.small}>
        Days left use what the last count showed you go through in a day. Orders cover {[...new Set(st.low.map((r) => r.cycle))].join(' or ') || 7} days plus {REORDER_DAYS} spare{st.low.some((r) => r.cycleFrom === 'assumed') ? ', a week where two deliveries of an item aren’t on file yet' : ''}.
        {ordered.length > 0 && ` ${ordered.length} marked ordered.`}
        {canWrite && <> <button type="button" className="cv-link" onClick={enterCount}>Enter a count</button></>}
      </p>
    </section>
  );
}

/* ---------------------------------------------------------------- the prep list */

/**
 * Prep, dish by dish, on Kitchen speed: Covercast's sized prep for today (or
 * tomorrow), each dish ticked off as it's done, short ingredients first.
 */
export function PrepToday() {
  const eng = useEngine();
  const role = useRole();
  const canWrite = role != null && can(role, 'room.write');
  const { cc, pending, failed, retry } = useCovercastState(CV_D.room, CV_D.id, eng.mode === 'server');
  const [pick, setPick] = React.useState(null);
  const [saved, setSaved] = useSaved('prep.done', { date: null, done: {} });
  React.useEffect(() => { setPick(null); }, [CV_D.id]);
  const day = pick || CV_NOW.iso;
  const done = saved?.date === day ? saved.done || {} : {};
  const list0 = prepList(CV_D, { cc, iso: day, done });
  // Only today and the days after it: a forecast day already gone by is not a prep list.
  const list = { ...list0, days: (list0.days || []).filter((x) => x.iso >= CV_NOW.iso) };
  const [all, setAll] = React.useState(false);
  const head = (sub) => (
    <div className={s.head}>
      <div className={s.headText}><h3 className={s.title}>Prep list</h3>{sub && <span className={s.sub}>{sub}</span>}</div>
      {list.ready && <Claim k="mod" />}
    </div>
  );
  if (pending) return <section className={s.card} aria-label="Prep list" aria-busy="true">{head('Working out today’s prep from the forecast…')}</section>;
  if (failed) return <section className={s.card} aria-label="Prep list">{head('The forecast didn’t load, so there’s no prep list yet.')}<div className={s.row}><Button variant="secondary" onClick={retry}>Try again</Button></div></section>;
  if (!list.ready) return <section className={s.card} aria-label="Prep list">{head(`Needs ${list.needs.charAt(0).toLowerCase()}${list.needs.slice(1)}`)}<p className={s.body}>Once Coversight can see which dishes sell on which days, it lists how many of each to prep for the guests it expects.</p></section>;
  const toggle = (item) => setSaved((cur) => {
    const base = cur?.date === list.iso ? { ...(cur.done || {}) } : {};
    if (base[item]) delete base[item]; else base[item] = { at: new Date().toISOString() };
    return { date: list.iso, done: base };
  }, `Prep ${done[item] ? 'not done' : 'done'}: ${item}`);
  const label = list.iso === CV_NOW.iso ? 'Today' : fmtDay(list.iso);
  return (
    <section className={s.card} aria-label="Prep list" id="prep-list">
      {head(`${label} · ${num(list.covers)} guests forecast · prep a little over the forecast so you don’t run out`)}
      <div className={s.row}>
        {list.days.length > 1 && (
          <div className={s.seg} role="group" aria-label="Which day">
            {list.days.slice(0, 2).map((x) => <button key={x.iso} type="button" className={`${s.segBtn} ${x.iso === list.iso ? s.segOn : ''}`} aria-pressed={x.iso === list.iso} onClick={() => setPick(x.iso)}>{x.iso === CV_NOW.iso ? 'Today' : fmtDay(x.iso)}</button>)}
          </div>
        )}
        <span className={s.big}><span className={s.fig}>{list.left}</span><span className={s.sub}>of {list.rows.length} dishes left to prep</span></span>
      </div>
      {list.short.length > 0 && (
        <p className={s.body}><b>Short before you start:</b> {list.short.map((p) => `${p.sku.toLowerCase()} (need ${num(p.need)} ${unitWord(p.unit, p.need)}, about ${num(p.onHand)} on the shelf)`).join('; ')}. Check the walk-in before you start.</p>
      )}
      <ul className={s.prep} aria-label="Dishes to prep">
        {(all ? list.rows : list.rows.slice(0, 12)).map((r) => (
          <li key={r.item} className={`${s.dish} ${r.done ? s.dishDone : ''}`}>
            <span className={s.dishNum}>{r.prep}</span>
            <span className={s.dishText}>
              <span className={s.dishName}>{r.item}</span>
              <span className={s.small}>{r.forecast} forecast{r.pulls.length ? ` · ${r.pulls.map((p) => `${num(p.qty)} ${p.unit ? unitWord(p.unit, p.qty) : ''} ${p.sku.toLowerCase().split(',')[0]}`).join(', ')}` : ''}</span>
              {r.short.length > 0 && <span className={s.dishShort}>Not enough {r.short.map((x) => x.toLowerCase().split(',')[0]).join(', ')}</span>}
            </span>
            {canWrite && <button type="button" className={`${s.tick} ${r.done ? s.tickOn : ''}`} aria-pressed={!!r.done} aria-label={`${r.item}: ${r.done ? 'prepped, tap to undo' : 'mark prepped'}`} onClick={() => toggle(r.item)}>{r.done && <Icon name="Check" size={20} />}</button>}
          </li>
        ))}
      </ul>
      {list.rows.length > 12 && <button type="button" className="cv-link" aria-expanded={all} onClick={() => setAll((x) => !x)}>{all ? 'Show fewer' : `Show all ${list.rows.length} dishes`}</button>}
      <p className={s.small}>
        Sized from Covercast’s guest forecast and each dish’s share of recent sales. {list.measured ? 'Extra is set by what a wasted plate costs against a missed sale.' : 'Extra is a set margin until Covercast has 20 days of dish forecasts to measure its misses.'}
        {list.noRecipe.length > 0 && ` ${list.noRecipe.length} ${list.noRecipe.length === 1 ? 'dish has' : 'dishes have'} no recipe amounts, so their ingredients aren’t listed.`}
        {' '}<button type="button" className="cv-link" onClick={() => download(`prep-${list.iso}.csv`, prepCsv(list, { room: CV_ROOM.short || CV_ROOM.name }))}>Download the prep sheet</button>
      </p>
    </section>
  );
}

/* ---------------------------------------------------------------- next week's schedule */

/**
 * Next week's schedule, built: a 7-day grid of who works when, sized to the
 * forecast, with every warning. A person changes any shift's name, then
 * approves; the approved week exports for 7shifts. Nothing is sent.
 * @param {{ days: { iso: string, weekday?: string, hours: { hour: number, need: number }[] }[], canApprove: boolean, onClose: () => void }} props
 */
export function RosterPanel({ days, canApprove, onClose }) {
  const room = CV_D.room;
  const [saved, setSaved] = useSaved('labour.roster', { week: null, edits: {}, approvedAt: null });
  const start = days?.[0]?.iso ?? null;
  const mine = saved?.week === start ? saved : { week: start, edits: {}, approvedAt: null };
  const roster = buildRoster({ days, room, edits: mine.edits || {} });
  const [on, setOn] = React.useState(null);
  const names = (room.staff || []).filter((p) => /server/i.test(p.role) && p.rate > 0).map((p) => p.name);
  const edit = (id, name) => setSaved({ week: start, edits: { ...(mine.edits || {}), [id]: { name: name || null } }, approvedAt: null }, 'Schedule changed');
  const approve = () => setSaved({ ...mine, week: start, approvedAt: new Date().toISOString() }, `Schedule approved for the week of ${fmtDay(start)}`);
  const warnCount = roster.warnings?.length || 0;
  const day = roster.ready ? roster.days.find((x) => x.iso === on) || roster.days.find((x) => x.short) || roster.days[0] : null;
  // The day's shifts, grouped by their hours: "11:00 to 17:00 · 3 servers".
  const groups = day ? [...roster.shifts.filter((sh) => sh.date === day.iso).reduce((m, sh) => { const k = `${sh.role}|${sh.start}|${sh.end}`; (m.get(k) ?? m.set(k, []).get(k)).push(sh); return m; }, new Map()).values()] : [];
  const short = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  return (
    <Panel label="Next week’s schedule" wide onClose={onClose}>
      <div className={s.panelHead}>
        <div className={s.headText}>
          <h2 className={s.title} tabIndex={-1} data-autofocus>Next week’s schedule, built for you</h2>
          {roster.ready && <span className={s.sub}>{fmtDay(roster.week.start)} to {fmtDay(roster.week.end)} · Servers sized to the guest forecast, filled from your team</span>}
        </div>
        <button type="button" className="btn btn-ghost btn-icon" aria-label="Close" onClick={onClose}><Icon name="X" size={18} /></button>
      </div>
      <div className={s.panelBody}>
        {!roster.ready ? <p className={s.body}>Needs {roster.needs.charAt(0).toLowerCase()}{roster.needs.slice(1)}.</p> : (
          <>
            <div className={s.big}><span className={s.fig}>{num(roster.serverHours)}</span><span className={s.sub}>server-hours · about {cvMoney(roster.cost)} in pay <Claim k="mod" bare /></span></div>
            <div className={s.row}>
              {roster.change && roster.change.hours !== 0 && (
                <span className={`${s.chip} ${roster.change.hours < 0 ? s.chipGood : s.chipWarn}`}>
                  {roster.change.hours < 0 ? `${num(-roster.change.hours)} fewer dinner hours than now, about ${cvMoney(-roster.change.value)} potential` : `${num(roster.change.hours)} more dinner hours than now, about ${cvMoney(roster.change.value)}`} <Claim k="est" bare />
                </span>
              )}
              {roster.unfilled > 0 && <span className={`${s.chip} ${s.chipBad}`}>{roster.unfilled} open {roster.unfilled === 1 ? 'shift' : 'shifts'}</span>}
              {mine.approvedAt && <span className={`${s.chip} ${s.chipGood}`}>Approved</span>}
            </div>
            <div className={s.days7} role="group" aria-label="Day">
              {roster.days.map((x) => (
                <button key={x.iso} type="button" className={`${s.dayBtn} ${x.iso === day.iso ? s.dayOn : ''}`} aria-pressed={x.iso === day.iso} onClick={() => setOn(x.iso)}>
                  <b>{short(x.iso)}</b><small className={x.short ? s.dishShort : undefined}>{x.short ? `${x.short} h short` : `${num(x.serverHours)} h`}</small>
                </button>
              ))}
            </div>
            <ul className={s.groups} aria-label={`${fmtDay(day.iso)} shifts`}>
              {groups.map((g) => (
                <li key={g[0].id} className={s.group}>
                  <span className={s.groupHead}>{clock(g[0].start)} to {clock(g[0].end)}<small>{g.length} {g[0].role === 'Server' ? (g.length === 1 ? 'server' : 'servers') : g[0].role.toLowerCase()}{g.some((x) => !x.name) ? ` · ${g.filter((x) => !x.name).length} open` : ''}</small></span>
                  <span className={s.people}>
                    {g.map((sh) => (canApprove && sh.role === 'Server' ? (
                      <select key={sh.id} className={!sh.name ? s.selOpen : undefined} aria-label={`${fmtDay(day.iso)} ${clock(sh.start)} to ${clock(sh.end)}: who works it`} value={sh.name || ''} onChange={(e) => edit(sh.id, e.target.value)}>
                        <option value="">Open shift</option>
                        {names.map((n) => <option key={n} value={n}>{n}</option>)}
                      </select>
                    ) : <span key={sh.id} className={`${s.chip} ${!sh.name ? s.chipBad : ''}`}>{sh.name || 'Open shift'}</span>))}
                  </span>
                </li>
              ))}
            </ul>
            {warnCount > 0 && (
              <details className={s.draft}>
                <summary>{warnCount} {warnCount === 1 ? 'thing' : 'things'} to check before you approve</summary>
                <ul className={s.warns}>{roster.warnings.slice(0, 30).map((w, i) => <li key={i}>{w.say}</li>)}</ul>
              </details>
            )}
            <p className={s.small}>
              Pay rules for {roster.law.where}: overtime after {roster.law.weekly} hours a week{roster.law.daily ? ` or ${roster.law.daily} in a day` : ''}. A summary to confirm with your payroll provider. Other roles keep last week’s shifts when your schedule has them. Pay is planned hours × each person’s rate. The change is against the dinner hours you schedule now.
            </p>
          </>
        )}
      </div>
      {roster.ready && (
        <div className={s.panelFoot}>
          {canApprove && !mine.approvedAt && <Button onClick={approve}>Approve schedule</Button>}
          <Button variant="secondary" onClick={() => download(`schedule-${roster.week.start}.csv`, rosterCsv(roster, { room: CV_ROOM.short || CV_ROOM.name }))}>Download for 7shifts</Button>
          {!canApprove && <span className={s.small}>The GM or the owner approves the schedule.</span>}
        </div>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------- the P&L so far */

/** Now, Coversight's call for the whole day, and the target: three labelled bars of what is kept. */
export function KeptBars({ p }) {
  const rows = [
    ['So far', p.now.kept, s.fill, 'now'],
    ['Coversight’s call, full day', p.call.kept, `${s.fill} ${s.fillCall}`, 'call'],
    ['Target, full day', p.target?.kept ?? null, `${s.fill} ${s.fillTarget}`, 'target'],
  ].filter((r) => r[1] != null);
  const top = Math.max(1, ...rows.map((r) => r[1]));
  return (
    <span className={s.bars3} role="img" aria-label={rows.map((r) => `${r[0]}: ${cvMoney(r[1])}`).join('; ')}>
      {rows.map(([label, v, cls, k]) => (
        <span key={k} className={s.bar3}><span>{label}</span><b className={s.val}>{cvMoney(v)}</b><span className={s.track}><i className={cls} style={{ width: `${Math.max(0, (v / top) * 100)}%` }} /></span></span>
      ))}
    </span>
  );
}
