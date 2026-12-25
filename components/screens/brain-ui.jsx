'use client';

import * as React from 'react';

import { brainFor } from '../../lib/ai/brain';
import { CONSULTANTS, NETWORK } from '../../lib/ai/casebook';
import { EVIDENCE } from '../../lib/ai/evidence';
import { FORMAT_PROFILES, formatCalls, formatFact, formatProfile, hiddenPagesFor } from '../../lib/ai/formats';
import { rankerFact } from '../../lib/ai/ranker';
import { can } from '../../lib/auth/roles.js';
import { changingGroup, groupFetch, leaveFor } from '../../lib/client/backend.js';
import { buildInvoice } from '../../lib/data/billing';
import { GM_BONUS, GM_BONUS_BASIS, gmBonus, seesBonus, validBonus } from '../../lib/data/gm-bonus';
import { LEVER_METRIC, dailySeries, dataEnd } from '../../lib/data/readers';
import { shadowCompare, shadowReport, shadowWhyNot } from '../../lib/data/shadow';
import { MAX_WEEKS, MIN_PAIRS, MIN_WEEKS, SWITCHBACK_BILLABLE, SWITCHBACK_EXPLAIN, SWITCHBACK_LABEL, planSwitchback } from '../../lib/data/switchback';
import { SWITCHBACK_LEVERS, switchbackPower, switchbackTests } from '../../lib/data/switchback-room';
import { toCsv, toText, verifiedRecord } from '../../lib/data/verified-record';
import { sampleWindows } from '../../lib/data/sample-windows';
import { CV_PAGES } from '../../lib/pages';
import { engine, useEngine, useSaved } from '../engine';
import { Button, Icon } from '../kit';
import { useNetwork } from '../mise';
import { CV_D, CV_DS, CV_LOCS, CV_NOW, CV_ROOM, Callout, Claim, Interval, Pill, cvMoney, useCv } from './core';
import { useCovercastState } from './covercast';
import { GROUP_NAME } from './live';
import s from './brain-ui.module.css';

/* The brain on screen (docs/BRAIN.md). Each piece here is drawn inside a page
   that already exists: what Sous learned from taps and whether changes were
   really made (Consultants), the kind of place (Consultants), the
   alternating-day test (Proof), what we would have saved (Getting started and
   Proof before anything is verified), the verified record and the accountant's
   clients (Accountant) and the suggested GM bonus (Billing). Every figure comes
   from the pure modules under lib/, the same ones the server runs; nothing
   here starts a test, books or bills on its own. */

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const c$ = (cents) => cvMoney(cents / 100, { cents: true });
const AREA = Object.fromEntries(CONSULTANTS.map((c) => [c.lever, c.area.charAt(0).toUpperCase() + c.area.slice(1)]));

/** The role a screen should check: the signed-in person's, or the demo's role picker in the browser preview. */
function useRole() {
  const eng = useEngine();
  const cv = useCv();
  return eng.mode === 'server' ? eng.viewer?.role || '' : cv?.role || 'owner';
}

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

/* ================================================================ Learning from you (Consultants) */

const LESSON_ICON = { good: 'CircleCheck', quiet: 'CircleMinus', info: 'Pencil' };

/**
 * Restaurants like yours, in one line: whether the network is on yet, from
 * /api/network/status (owner and admin; counts and reasons only). Everyone
 * else, the sample and the browser preview read the floor and nothing more.
 */
function useNetworkStatus(eng, role) {
  const live = eng.mode === 'server' && !!eng.org && !eng.org.sample && can(role, 'group.manage');
  const [st, setSt] = React.useState(null);
  React.useEffect(() => {
    if (!live) return undefined;
    let on = true;
    groupFetch('/api/network/status', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).then((b) => { if (on && b) setSt(b); }).catch(() => { /* the plain floor stays on screen */ });
    return () => { on = false; };
  }, [live]);
  const sample = eng.mode !== 'server' || !!eng.org?.sample;
  if (sample) return { say: 'Off. Sample data never joins restaurants like yours.', models: null };
  // Only an owner or admin reads the status; anyone else is told where it is, never a guess at it.
  if (!can(role, 'group.manage')) return { say: 'Your owner or admin can see whether this is on.', models: null };
  if (!st) return { say: `Off until ${NETWORK.locations} restaurants from ${NETWORK.groups} groups share.`, models: null };
  return st;
}
const MODEL_SAY = { prior: 'Forecast help', ranker: 'Ordering suggestions' };

/** What the person's taps taught Sous, whether approved changes show in the data, and which ranking is in use. Counts only. */
export function LearningFromYou() {
  const eng = useEngine();
  const net = useNetworkStatus(eng, useRole());
  const saved = eng.actions?.[CV_D.id];
  const b = React.useMemo(() => brainFor(CV_D, saved || {}, { tasks: (eng.tasks || []).filter((t) => t.roomId === CV_D.id) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [saved, eng.tasks, eng.version, eng.room]);
  const ev = b.evidence.counts;
  const approved = ev.confirmed + ev.not_seen + ev.contradicted + ev.waiting + ev.unknown;
  const rank = rankerFact(b.ranker);
  const tally = [
    // The labels say what each state is in full (lib/ai/evidence.js EVIDENCE): nothing is left to a hover.
    ['confirmed', 'Shows in the data', 'CircleCheck', ev.confirmed],
    ['not_seen', EVIDENCE.not_seen, 'Hourglass', ev.not_seen],
    ['waiting', EVIDENCE.waiting, 'Clock', ev.waiting],
  ];
  return (
    <section className="cv-card" aria-labelledby="brain-learn" data-jump="Learning from you">
      <div className="cv-card-head">
        <h3 id="brain-learn" className={s.h}><Icon name="MousePointerClick" size={16} />Learning from you</h3>
        <span className="cv-small cv-faint">{b.signals.calls ? `${plural(b.signals.calls, 'call')} on record at ${CV_ROOM.short || CV_ROOM.name}` : `${CV_ROOM.short || CV_ROOM.name}`}</span>
      </div>
      <div className={s.learn}>
        <div className={s.block}>
          <span className={s.k}>What your answers taught Sous</span>
          {b.signals.lessons.length ? (
            <ul className={s.lessons}>
              {b.signals.lessons.map((l) => (
                <li key={l.key} className={s[l.tone]}>
                  <Icon name={LESSON_ICON[l.tone] || 'Info'} size={16} />
                  <span><b>{l.text}</b> {l.then}</span>
                </li>
              ))}
            </ul>
          ) : <p className={s.none}>Nothing yet. I learn from every call you approve or set aside.</p>}
        </div>
        <div className={s.block}>
          <span className={s.k}>Done or not</span>
          {approved ? (
            <>
              <div className={s.tally} role="list" aria-label="Approved changes, by whether the data shows them">
                {tally.map(([k, label, icon, n]) => (
                  <div key={k} role="listitem" className={k === 'confirmed' && n ? s.ok : ''}>
                    <span className={s.n}>{n}</span>
                    <span className={s.tk}><Icon name={icon} size={13} />{label}</span>
                  </div>
                ))}
              </div>
              {ev.contradicted > 0 && <p className={s.warn}><Icon name="TriangleAlert" size={14} />{ev.contradicted} marked done, but the data shows {ev.contradicted === 1 ? 'it was' : 'they were'} not made.</p>}
              {ev.unknown > 0 && <p className={s.fine}>{ev.unknown} marked done where no data can show it.</p>}
              {b.evidence.rate != null && <p className={s.fine}>{ev.confirmed} of {b.evidence.checked} changes that can be checked show in the data.</p>}
            </>
          ) : <p className={s.none}>No approved changes yet. Once you approve one, I check whether the data shows it was made.</p>}
        </div>
        <div className={s.block}>
          <span className={s.k}>How suggestions are ordered</span>
          <p className={s.rank}><Icon name="ListOrdered" size={16} /><span><b>{b.ranker.use ? 'Learned from your answers.' : 'Simple rules.'}</b> {rank.say}</span></p>
          <p className={s.fine}>Anything urgent always stays first. Your answers stay at this restaurant and are never shared.</p>
        </div>
        <div className={s.block}>
          <span className={s.k}>Restaurants like yours</span>
          <p className={s.rank}><Icon name="Network" size={16} /><span>{net.say}</span></p>
          {net.models && Object.entries(net.models).map(([k, m]) => m && (
            <p key={k} className={s.fine}>{MODEL_SAY[k] || k}: {m.simulated ? 'Simulated only, so not used.' : m.say || 'Not trained yet.'}</p>
          ))}
          <p className={s.fine}>Nothing from other restaurants is shown or used until enough of them share. It never counts as saved.</p>
        </div>
      </div>
    </section>
  );
}

/* ================================================================ What kind of place is this? (Consultants) */

const FORMAT_ICON = { full_service: 'UtensilsCrossed', bar: 'Wine', quick_service: 'Store', pizza: 'Pizza', cafe: 'Coffee' };
/* Picking a kind re-reads the room, which redraws the page: keep the keyboard on the choice just made. */
let refocusFormat = false;

/** The five kinds of place, the one this room is read as, and the calls that kind gets: each ready, or what it still needs. */
export function PlaceType() {
  const cv = useCv();
  const role = useRole();
  const canSet = can(role, 'policy.write');
  const [, setFmt] = useSaved('brain.format', null);
  const cur = formatProfile(CV_D.profile);
  const chosen = !!(CV_D.profile?.format && FORMAT_PROFILES[CV_D.profile.format]);
  const room = CV_ROOM.short || CV_ROOM.name;
  const box = React.useRef(/** @type {HTMLFieldSetElement | null} */ (null));
  React.useEffect(() => {
    if (!refocusFormat) return;
    refocusFormat = false;
    box.current?.querySelector('input:checked')?.focus({ preventScroll: true });
  }, []);
  const calls = formatCalls(CV_D);
  const fact = formatFact(CV_D);
  // Choosing a kind takes pages out of the sidebar for everyone at this room: say which, and how to get them back.
  const hides = hiddenPagesFor(cur.id).map((p) => CV_PAGES[p]?.title || p);
  const pick = (id) => {
    if (!canSet || id === cur.id && chosen) return;
    refocusFormat = true;
    setFmt({ format: id, at: new Date().toISOString() }, `${room}: kind of place set to ${FORMAT_PROFILES[id].label}`);
  };
  return (
    <section className="cv-card" aria-labelledby="brain-format" data-jump="Kind of place">
      <div className="cv-card-head">
        <h3 id="brain-format" className={s.h}><Icon name="Store" size={16} />What kind of place is this?</h3>
        <span className="cv-small cv-faint">{room}</span>
      </div>
      <fieldset className={s.kinds} ref={box} disabled={!canSet}>
        <legend className="sr-only">What kind of place is {room}?</legend>
        {Object.entries(FORMAT_PROFILES).map(([id, f]) => (
          <label key={id} className={`${s.kind} ${id === cur.id ? s.kindOn : ''}`}>
            <input type="radio" name="cv-format" value={id} checked={id === cur.id} onChange={() => pick(id)} />
            <span className={s.kindIc} aria-hidden="true"><Icon name={FORMAT_ICON[id] || 'Store'} size={18} /></span>
            <span className={s.kindT}><b>{f.label}</b><span>{f.blurb}</span></span>
          </label>
        ))}
      </fieldset>
      <p className={s.fine}>{!chosen && 'Nobody has chosen yet, so Sous reads it as full service. '}{fact.say}{!canSet && ' Only an owner, admin, regional manager or GM can change this.'}</p>
      {hides.length > 0 && <p className={s.note}><Icon name="EyeOff" size={14} /><span>This hides {hides.length === 1 ? hides[0] : `${hides.slice(0, -1).join(', ')} and ${hides.at(-1)}`} from the menu for everyone at {room}. Choose another kind to bring {hides.length === 1 ? 'it' : 'them'} back.</span></p>}
      <div className={s.block}>
        <span className={s.k}>The calls this kind of place gets</span>
        <ul className={s.calls}>
          {calls.map((c) => (
            <li key={c.id}>
              <span className={s.callT}><b>{c.title}</b><span>{AREA[c.lever] || c.lever}</span></span>
              {c.status === 'ready' ? <Pill tone="good" icon="CircleCheck">Ready</Pill> : (
                <span className={s.callNeed}>
                  <span><Icon name="CircleDashed" size={14} />{c.needs}</span>
                  <button type="button" className="cv-link" onClick={() => cv.go('inputs', c.add ? { kind: c.add } : undefined)}>Add it on Data<Icon name="ArrowRight" size={13} /></button>
                </span>
              )}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/* ================================================================ The alternating-day test (Proof) */

const WEEKDAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
const STATUS = { planned: ['Planned', 'CalendarClock', 'neutral'], running: ['Running', 'Play', 'info'], finished: ['Finished', 'CircleCheck', 'good'], stopped: ['Stopped', 'CircleStop', 'neutral'] };
const UNIT_WORD = { 'server-h/wk': 'idle server-hours' };
const addDay = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const dayNum = (iso) => Number(iso.slice(8, 10));
const localDay = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
const shortDate = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** The plan as a calendar: one row a week, one column a weekday, each day marked On or Off in words. */
function SwitchCal({ plan }) {
  if (!plan?.days?.length) return null;
  const cols = WEEKDAYS.filter(([wd]) => plan.days.some((d) => d.weekday === wd));
  const first = plan.days[0].date;
  const weeks = [];
  for (const d of plan.days) {
    const w = Math.floor((Date.parse(d.date) - Date.parse(first)) / (7 * 864e5));
    (weeks[w] ??= {})[d.weekday] = d;
  }
  const on = plan.days.filter((d) => d.arm === 'on').length;
  return (
    <figure className={s.cal}>
      <table>
        <caption className="sr-only">The planned days: {on} with the change, {plan.days.length - on} without</caption>
        <thead><tr><th scope="col"><span className="sr-only">Week</span></th>{cols.map(([wd, name]) => <th key={wd} scope="col">{name}</th>)}</tr></thead>
        <tbody>
          {weeks.map((wk, i) => (
            <tr key={i}>
              <th scope="row">Wk {i + 1}</th>
              {cols.map(([wd]) => {
                const d = wk?.[wd];
                if (!d) return <td key={wd} />;
                return <td key={wd}><span className={`${s.day} ${d.arm === 'on' ? s.dayOn : s.dayOff}`} title={`${shortDate(d.date)}: ${d.arm === 'on' ? 'the change runs' : 'no change'}`}><i>{dayNum(d.date)}</i><b>{d.arm === 'on' ? 'On' : 'Off'}</b></span></td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <figcaption className={s.calKey}>
        <span><span className={`${s.dot} ${s.dayOn}`} aria-hidden="true" /><b>On</b> the change runs</span>
        <span><span className={`${s.dot} ${s.dayOff}`} aria-hidden="true" /><b>Off</b> run the day as usual</span>
      </figcaption>
    </figure>
  );
}

/** "This test catches a change of X or more, 4 times in 5": worked out from the room's own past days, before anything changed. */
function CanSee({ power }) {
  if (!power) return <p className={s.fine}>Not enough past days by the day yet to say how small a change this test could see.</p>;
  return (
    <p className={s.see}>
      <Icon name="Eye" size={15} />
      <span>This test catches a change of <b>{power.weekly != null ? `${cvMoney(power.weekly)} a week` : `${power.perDay} ${UNIT_WORD[power.unit] || power.unit} a day`}</b> or more, 4 times in 5.{power.short ? " That is bigger than the change is expected to be, so it may miss it." : ""}</span>
      {power.weekly != null && <Claim k="mod" />}
    </p>
  );
}

function SwitchTest({ t, room, own, seedNow, canStart, onStop }) {
  const [more, setMore] = React.useState(false);
  const [label, icon, tone] = STATUS[t.status] || STATUS.planned;
  const p = t.plan;
  const power = React.useMemo(() => switchbackPower(room, { lever: t.lever, weeks: p.weeks, openDays: [...new Set(p.days.map((d) => d.weekday))], seedNow, own }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [room, t.id]);
  const r = t.result;
  return (
    <article className={s.test} aria-label={t.title}>
      <header className={s.testHead}>
        <span className={s.testT}><b>{t.title}</b><span>{p.days.length ? `${shortDate(p.days[0].date)} to ${shortDate(p.days.at(-1).date)} · ${plural(p.weeks, 'week')}` : 'No days planned'}</span></span>
        <Pill tone={tone} icon={icon}>{label}</Pill>
      </header>
      <SwitchCal plan={p} />
      {t.weekly ? (
        <div className={s.result}>
          <p className={s.resultLine}>
            <span className={`cv-fig md ${t.verdict === 'better' ? 'cv-up' : t.verdict === 'worse' ? 'cv-down' : ''}`}>{t.verdict === 'better' ? `At least ${cvMoney(t.weekly.low)}` : t.verdict === 'worse' ? `At least ${cvMoney(-t.weekly.high)}` : 'No clear change'}<span className={s.per}>{t.verdict === 'better' ? ' a week better' : t.verdict === 'worse' ? ' a week worse' : ''}</span></span>
            <Claim k="cau" />
            <span className="cv-small cv-muted">{t.label}</span>
          </p>
          {/* The range as measured: the low end is shown where it fell, below zero included. */}
          <Interval lo={t.weekly.low} pt={t.weekly.point} hi={t.weekly.high} min={Math.min(0, t.weekly.low * 1.08)} max={Math.max(t.weekly.high * 1.08, 1)} billedLabel="measured, not billed" />
        </div>
      ) : null}
      <p className={s.say}>{t.say}</p>
      {!r?.enough && t.readable && <CanSee power={power} />}
      {t.carryover?.suspected && <Callout tone="warn" icon="TriangleAlert">{t.carryover.note}</Callout>}
      {t.guests && t.weekly && (
        <p className="cv-small" data-guest-check={t.guests.clearDrop ? 'drop' : t.guests.ready ? 'held' : 'waiting'}>
          <b>Guest check: </b>{t.guests.note}{t.status === 'finished' || t.status === 'running' ? <> <span className="cv-muted">What can be billed: </span><b className="cv-num">{cvMoney(Math.round(t.bookableCents / 100))} a week</b> <Claim k="book" bare /></> : null}
        </p>
      )}
      <div className="cv-row" style={{ gap: 12 }}>
        <button type="button" className="cv-link" onClick={() => setMore((x) => !x)} aria-expanded={more}>{more ? 'Hide the details' : 'How this is measured'}<Icon name={more ? 'ChevronDown' : 'ChevronRight'} size={13} /></button>
        {canStart && (t.status === 'planned' || t.status === 'running') && <Button size="sm" variant="ghost" icon="CircleStop" onClick={onStop}>Stop this test</Button>}
      </div>
      {more && (
        <ul className={s.detail}>
          <li>{t.explain}</li>
          <li>It reads {LEVER_METRIC[t.lever]?.label?.toLowerCase() || 'the lever'}, day by day{t.dataThrough ? `, through ${shortDate(t.dataThrough)}` : ''}.</li>
          {r && <li>{plural(r.n, 'matched pair')} of days read out of {r.pairsPlanned} planned. It takes {MIN_PAIRS} before a result means anything.</li>}
          {r?.missing?.length > 0 && t.status !== 'planned' && <li>{plural(r.missing.length, 'planned day')} with no reading so far. A missing day is left out, never filled in.</li>}
          {t.carryover?.checked && !t.carryover.suspected && <li>{t.carryover.note}</li>}
          {t.guests && <li>Fewer staff can cost guests, so the guests the same hours seated are read on the same pairs of days. If the leaner days clearly seated fewer guests, nothing is booked.</li>}
          <li>{t.billable ? 'When the test finishes and its guardrails check out, its cautious end is booked like any verified test, and only that can reach a bill.' : 'This plan was saved before its rules were kept with it, so it is shown and never billed.'}</li>
        </ul>
      )}
    </article>
  );
}

/**
 * The alternating-day test for one room: the plans a person saved
 * ('brain.switchback'), each as a calendar with what the days show, and the
 * form to plan one. Planning or stopping is a person's tap; no agent does it.
 */
export function Switchback({ roomId }) {
  const eng = useEngine();
  const cv = useCv();
  const role = useRole();
  const canStart = can(role, 'policy.write');
  const own = eng.mode === 'server' && !!eng.org && !eng.org.sample;
  const room = CV_DS.rooms[roomId];
  const seedNow = CV_DS.now?.iso || CV_NOW.iso;
  const saved = eng.actions?.[roomId]?.['brain.switchback'];
  const plans = React.useMemo(() => (Array.isArray(saved) ? saved : []), [saved]);
  // Signed in, the server's reading is the one shown: it holds the days it kept as they landed, which the
  // data in this browser may have let go since. Until it answers (and in the preview) the same module reads here.
  const server = eng.mode === 'server';
  const [remote, setRemote] = React.useState(/** @type {{ roomId: string, tests: any[] } | null} */ (null));
  React.useEffect(() => {
    if (!server || !plans.length) return undefined;
    let live = true;
    // The save is sent a moment after the tap; read once it has landed.
    const t = setTimeout(() => {
      groupFetch(`/api/brain?room=${encodeURIComponent(roomId)}`, { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).then((b) => { if (live && Array.isArray(b?.switchback)) setRemote({ roomId, tests: b.switchback }); }).catch(() => { /* the local reading stays on screen */ });
    }, 900);
    return () => { live = false; clearTimeout(t); };
  }, [server, roomId, plans, eng.version]);
  const tests = React.useMemo(() => {
    const local = room ? switchbackTests(room, plans, { seedNow, own }) : [];
    const kept = remote?.roomId === roomId ? new Map(remote.tests.map((t) => [t.id, t])) : null;
    // A stop just tapped shows at once, ahead of the server's answer.
    return kept ? local.map((t) => { const r = kept.get(t.id); return r && (r.status === t.status || t.status !== 'stopped') ? r : t; }) : local;
  },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [room, plans, seedNow, own, remote]);
  const lever = SWITCHBACK_LEVERS[0];
  const spec = LEVER_METRIC[lever];
  // A test is planned ahead: it can never start on a day the data already holds, or on a day already gone
  // (the server refuses both). Today is read on this device's date and on UTC's, whichever is later.
  const end = room ? dataEnd(room, seedNow) : null;
  const today = [localDay(), new Date().toISOString().slice(0, 10)].sort()[1];
  const earliest = [end ? addDay(end, 1) : today, today].sort()[1];
  const usual = React.useMemo(() => {
    const seen = new Set((room && spec ? dailySeries(room, spec.metric, { seedNow, own }) : []).map((r) => new Date(`${r.date}T12:00:00Z`).getUTCDay()));
    return seen.size ? [...seen] : [0, 1, 2, 3, 4, 5, 6];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, seedNow, own]);
  const [form, setForm] = React.useState(/** @type {null | { title: string, weeks: number, start: string, openDays: number[], seed: string }} */ (null));
  const name = CV_LOCS.find((l) => l.id === roomId)?.short || room?.profile?.short || roomId;
  if (!room || !spec) return null;
  const save = (next, summary) => engine.act('brain.switchback', next, { room: roomId, summary });
  const open = () => setForm({ title: '', weeks: 4, start: earliest, openDays: usual, seed: `${roomId}-${Date.now().toString(36)}` });
  const valid = form && /^\d{4}-\d{2}-\d{2}$/.test(form.start) && form.start >= earliest && form.openDays.length > 0;
  const preview = form && valid ? planSwitchback({ start: form.start, weeks: form.weeks, openDays: form.openDays, seed: form.seed }) : null;
  const power = form && valid ? switchbackPower(room, { lever, weeks: form.weeks, openDays: form.openDays, seedNow, own }) : null;
  const start = () => {
    if (!valid || !canStart) return;
    const title = form.title.trim().slice(0, 120);
    const plan = { id: `sb-${Date.now().toString(36)}`, lever, ...(title ? { title } : {}), start: form.start, weeks: form.weeks, openDays: [...form.openDays].sort((a, b) => a - b), seed: form.seed, at: new Date().toISOString() };
    save([plan, ...plans].slice(0, 6), `${name}: alternating-day test planned${title ? `: ${title}` : ''}`);
    setForm(null);
    cv.toast('Plan saved. Run the change on the On days only.');
  };
  // Stopped on the restaurant's own day: an evening stop must not read as tomorrow's date.
  const stop = (id) => save(plans.map((p) => (p.id === id ? { ...p, stoppedAt: new Date().toISOString(), stoppedDay: localDay() } : p)), `${name}: alternating-day test stopped`);
  const full = plans.length >= 6;
  return (
    <section className="cv-card" aria-labelledby="brain-switch">
      <div className="cv-card-head">
        <div className="cv-col" style={{ gap: 2 }}>
          <h3 id="brain-switch" className={s.h}><Icon name="Repeat" size={16} />{SWITCHBACK_LABEL}</h3>
          <span className="cv-small cv-muted">{name} · no second location needed</span>
        </div>
        {!SWITCHBACK_BILLABLE && <Pill icon="Ban">Measured, not billed</Pill>}
        {SWITCHBACK_BILLABLE && <Pill tone="good">Billed only once proven</Pill>}
      </div>
      {tests.length === 0 && !form && (
        <p className={s.say}>{SWITCHBACK_EXPLAIN} Good for one restaurant that wants to know if a change worked before committing to it.</p>
      )}
      {tests.map((t) => <SwitchTest key={t.id} t={t} room={room} own={own} seedNow={seedNow} canStart={canStart} onStop={() => stop(t.id)} />)}
      {form && (
        <form className={s.form} onSubmit={(e) => { e.preventDefault(); start(); }} aria-label="Plan an alternating-day test">
          <div className={s.fields}>
            <label className={s.field} style={{ flex: '2 1 260px' }}>
              <span>The change you want to test</span>
              <input className="input" value={form.title} maxLength={120} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="One server fewer at weekday lunch" />
            </label>
            <label className={s.field}>
              <span>First day</span>
              <input className="input" type="date" min={earliest} value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} />
            </label>
            <label className={s.field}>
              <span>How long</span>
              <select className="input" value={form.weeks} onChange={(e) => setForm({ ...form, weeks: Number(e.target.value) })}>
                {Array.from({ length: (MAX_WEEKS - MIN_WEEKS) / 2 + 1 }, (_, i) => MIN_WEEKS + i * 2).map((w) => <option key={w} value={w}>{w} weeks</option>)}
              </select>
            </label>
          </div>
          <fieldset className={s.days}>
            <legend>Days you are open</legend>
            {WEEKDAYS.map(([wd, nm]) => (
              <label key={wd}><input type="checkbox" checked={form.openDays.includes(wd)} onChange={(e) => setForm({ ...form, openDays: e.target.checked ? [...form.openDays, wd] : form.openDays.filter((x) => x !== wd) })} />{nm}</label>
            ))}
          </fieldset>
          <p className={s.fine}>It reads {spec.label.toLowerCase()}, day by day. The On and Off days are picked now, before the test starts, so nobody can choose them later.</p>
          {form.start < earliest && <p className={s.warn} role="alert"><Icon name="TriangleAlert" size={14} />{end && addDay(end, 1) === earliest ? `Pick a first day after ${shortDate(end)}, the last day already in your data.` : `Pick ${shortDate(earliest)} or later. A test cannot start on a day that has already gone.`}</p>}
          {form.openDays.length === 0 && <p className={s.warn} role="alert"><Icon name="TriangleAlert" size={14} />Pick at least one day you are open.</p>}
          {preview && <SwitchCal plan={preview} />}
          {preview && <CanSee power={power} />}
          <div className="cv-row">
            <Button variant="secondary" icon="Check" type="submit" disabled={!valid}>Save this plan</Button>
            <Button variant="ghost" onClick={() => setForm(null)}>Cancel</Button>
          </div>
        </form>
      )}
      {!form && (canStart
        ? <div className="cv-row"><Button variant="secondary" icon="Plus" disabled={full} onClick={open}>Plan a test</Button>{full && <span className="cv-small cv-muted">Six plans is the most a room keeps.</span>}</div>
        : <p className={s.fine}>An owner, admin, regional manager or GM plans this test.</p>)}
    </section>
  );
}

/* ================================================================ What we would have saved */

/**
 * The shadow month for the room in view: what sizing servers from the forecast
 * would have cost against the usual rule on the room's own past days.
 * Simulated, never saved. The one cost it needs can be entered here.
 */
export function ShadowSaved() {
  const eng = useEngine();
  const cv = useCv();
  const server = eng.mode === 'server';
  const { cc, pending, failed } = useCovercastState(CV_D.room, CV_D.id, server);
  const net = useNetwork(eng, CV_D.id);
  const [dec, setDec] = useSaved('forecast.decisions', {});
  const [more, setMore] = React.useState(false);
  const [draft, setDraft] = React.useState('');
  const room = CV_ROOM.short || CV_ROOM.name;
  const short = Number(dec?.costs?.shortHour);
  const idle = Number(dec?.costs?.idleHour) > 0 ? Number(dec.costs.idleHour) : cc?.decisions?.costs?.idleHour ?? null;
  const report = React.useMemo(() => (cc ? shadowReport(CV_D, { forecast: cc, costs: short > 0 && idle > 0 ? { shortHour: short, idleHour: idle } : null }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cc, short, idle, eng.version]);
  const compare = report ? shadowCompare(report, net?.playbook) : null;
  const head = (
    <div className="cv-card-head">
      <h3 id="brain-shadow" className={s.h}><Icon name="History" size={16} />What we would have saved</h3>
      <span className="cv-small cv-faint">{room} · your own past days</span>
    </div>
  );
  if (pending) return <section className="cv-card" aria-labelledby="brain-shadow" aria-busy="true">{head}<span className="cv-skel cv-skel-line" style={{ display: 'block', width: 'min(360px, 100%)', height: 36 }} /><span className="cv-skel cv-skel-line" style={{ display: 'block', width: 'min(520px, 100%)' }} /></section>;
  // A forecast that could not be loaded is not a room with too little history: say which it is.
  if (!report && failed) return <section className="cv-card" aria-labelledby="brain-shadow">{head}<Callout tone="warn" icon="CircleX">This could not be loaded. Try again in a moment.</Callout></section>;
  if (!report) return <section className="cv-card" aria-labelledby="brain-shadow">{head}<p className={s.none}>Not enough history yet. This fills in on its own once there are about ten weeks of past days with covers by hour.</p></section>;
  const t = report.total;
  // Ask for the cost only when the cost is what is missing: not when the days show no saving, or there are no servers by hour.
  const whyNot = shadowWhyNot(report);
  const needsCost = whyNot === 'no_costs' && !(short > 0);
  const n = Number(draft);
  const saveCost = (e) => {
    e.preventDefault();
    if (!(n > 0) || n > 10_000) return;
    setDec((cur) => ({ ...(cur || {}), costs: { ...(cur?.costs || {}), shortHour: Math.round(n * 100) / 100 } }), `${room}: an hour short of a server costs ${cvMoney(n)}`);
    setDraft('');
  };
  return (
    <section className="cv-card" aria-labelledby="brain-shadow">
      {head}
      {t ? (
        <>
          <p className={s.big}>
            <span className="cv-fig lg cv-up">{t.weeklyLow > 0 && t.weeklyLow !== t.weeklyHigh ? `${cvMoney(t.weeklyLow)} to ${cvMoney(t.weeklyHigh)}` : `Up to ${cvMoney(t.weeklyHigh)}`}</span>
            <span className={s.per}>a week</span>
            <Claim k="sim" />
          </p>
          <p className={s.say}>{report.caveats[0]}</p>
        </>
      ) : <p className={s.say}>{!report.enough ? report.need : whyNot === 'no_saving' ? 'On your past days, sizing servers from the forecast did not cost less than your usual rule. There is no saving to show.' : whyNot === 'no_staffing' ? 'No figure yet. This needs covers and servers by hour for past services.' : 'No figure yet for your past days.'} {report.enough && report.caveats[0]}</p>}
      {whyNot === 'no_staffing' && <button type="button" className={`cv-link ${s.more}`} style={{ alignSelf: 'flex-start' }} onClick={() => cv.go('inputs', { kind: 'services' })}>Add guests by hour on Data<Icon name="ArrowRight" size={13} /></button>}
      {needsCost && (
        <form className={s.cost} onSubmit={saveCost}>
          <label htmlFor="brain-short">What does an hour short of a server cost you?</label>
          <span className="cv-row nowrap" style={{ gap: 6 }}>$<input id="brain-short" className="input" type="number" inputMode="decimal" min="1" step="1" style={{ width: 110 }} value={draft} onChange={(e) => setDraft(e.target.value)} aria-describedby="brain-short-why" /><Button variant="secondary" type="submit" disabled={!(n > 0)}>Work it out</Button></span>
          <span id="brain-short-why" className={s.fine}>Lost sales and slower tables when the floor is one short for an hour. Your best guess is enough, and you can change it.</span>
        </form>
      )}
      {report.enough && (
        <button type="button" className={`cv-link ${s.more}`} style={{ alignSelf: 'flex-start' }} onClick={() => setMore((x) => !x)} aria-expanded={more}>{more ? 'Hide the details' : t ? 'See it by lever' : 'What each lever needs'}<Icon name={more ? 'ChevronDown' : 'ChevronRight'} size={13} /></button>
      )}
      {more && report.enough && (
        <div className={s.block}>
          <ul className={s.levers}>
            {report.lines.map((l) => (
              <li key={l.lever}>
                <span className={s.callT}><b>{AREA[l.lever] || l.lever}: {l.title.toLowerCase()}</b><span>{l.basis}</span></span>
                <span className={s.leverV}><b className="cv-up">{l.weeklyLow > 0 && l.weeklyLow !== l.weeklyHigh ? `${cvMoney(l.weeklyLow)} to ${cvMoney(l.weeklyHigh)}` : `Up to ${cvMoney(l.weeklyHigh)}`}/wk</b><Claim k="sim" /></span>
              </li>
            ))}
            {report.cannotSay.map((c) => (
              <li key={c.lever}>
                <span className={s.callT}><b>{c.lever === 'Labour' ? `${AREA.Labour}: ${c.title.toLowerCase()}` : c.title}</b><span>{c.needs}</span></span>
                <span className={s.leverV}><span className="cv-faint">No figure yet</span></span>
              </li>
            ))}
          </ul>
          {short > 0 && <p className={s.fine}>Priced at {cvMoney(short)} for an hour short of a server{idle > 0 ? ` and ${cvMoney(idle, { cents: !Number.isInteger(idle) })} for an idle server-hour` : ''}. <button type="button" className="cv-link" onClick={() => setDec((cur) => ({ ...(cur || {}), costs: { ...(cur?.costs || {}), shortHour: null } }), `${room}: cleared the cost of an hour short`)}>Change it</button></p>}
          {report.caveats.slice(1).map((c) => <p key={c} className={s.fine}>{c}</p>)}
          {compare && (
            <div className={s.block}>
              <span className={s.k}>Restaurants like yours</span>
              <ul className={s.detail}>{compare.lines.map((l) => <li key={l.lever}><b>{AREA[l.lever] || l.lever}.</b> {l.text}</li>)}</ul>
              <p className={s.fine}>{compare.note}</p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/* ================================================================ Verified record and clients (Accountant) */

/** The verified record to hand a lender, a landlord or a buyer: totals on screen, the file as CSV or text. */
export function VerifiedRecordCard() {
  const eng = useEngine();
  const role = useRole();
  const server = eng.mode === 'server';
  const sample = !server || !!eng.org?.sample;
  const [remote, setRemote] = React.useState(/** @type {any} */ (null));
  const [err, setErr] = React.useState(false);
  const allowed = can(role, 'books.view');
  React.useEffect(() => {
    if (!server || !allowed) return undefined;
    let live = true;
    groupFetch('/api/brain/verified?format=json', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))).then((b) => { if (live) setRemote(b.record); }).catch(() => { if (live) setErr(true); });
    return () => { live = false; };
  }, [server, allowed]);
  // The browser preview builds the same record from the same module, stamped as sample data.
  const local = React.useMemo(() => (server ? null : verifiedRecord({
    group: { name: GROUP_NAME }, rooms: CV_LOCS.filter((l) => l.id !== 'all').map((l) => ({ id: l.id, name: l.name || l.short })),
    windows: [...sampleWindows(CV_DS?.proof ?? [], CV_NOW.iso), ...(eng.windows || [])], asOf: CV_NOW.iso, sample: true,
  })), [server, eng.windows]);
  if (!allowed) return null;
  const rec = server ? remote : local;
  const get = (format) => {
    if (server) { const a = document.createElement('a'); a.href = `/api/brain/verified?format=${format}`; a.download = ''; a.click(); return; }
    download(`coversight-verified-record-${local.asOf}.${format === 'csv' ? 'csv' : 'txt'}`, format === 'csv' ? toCsv(local) : toText(local), format === 'csv' ? 'text/csv' : 'text/plain');
  };
  return (
    <section className="cv-card" aria-labelledby="brain-record">
      <div className="cv-card-head">
        <div className="cv-col" style={{ gap: 2 }}>
          <h3 id="brain-record" className={s.h}><Icon name="FileCheck" size={16} />Verified record</h3>
          <span className="cv-small cv-muted">For a lender, a landlord or a buyer: only results a test verified.</span>
        </div>
        {sample && <Pill tone="warn" icon="FlaskConical">Sample data</Pill>}
      </div>
      {err ? <Callout tone="warn" icon="CircleX">The record could not be loaded. Try again in a moment.</Callout>
        : !rec ? <span className="cv-skel cv-skel-line" role="status" aria-label="Loading the record" style={{ display: 'block', width: 'min(360px, 100%)' }} /> : (
          <>
            <div className={s.tally} role="list" aria-label="The verified record in brief">
              <div role="listitem" className={rec.totals.stillSavingWeeklyCents > 0 ? s.ok : ''}><span className={s.n}>{c$(rec.totals.stillSavingWeeklyCents)}</span><span className={s.tk}>A week, still saving you <Claim k="book" /></span></div>
              <div role="listitem" className={rec.totals.weeklyCents > 0 ? s.ok : ''}><span className={s.n}>{c$(rec.totals.weeklyCents)}</span><span className={s.tk}>New this year <Claim k="book" /></span></div>
              {rec.totals.keptCount > 0 && <div role="listitem" className={s.ok}><span className={s.n}>{c$(rec.totals.keptWeeklyCents)}</span><span className={s.tk}>Kept from earlier years <Claim k="book" /></span></div>}
              <div role="listitem"><span className={s.n}>{rec.totals.holdingCount}</span><span className={s.tk}><Icon name="CircleCheck" size={13} />Holding</span></div>
              <div role="listitem"><span className={s.n}>{rec.totals.reversedCount}</span><span className={s.tk}><Icon name="Undo2" size={13} />Reversed</span></div>
            </div>
            {rec.rows.length === 0 && <p className={s.fine}>No test has verified yet. The record fills in when the first one does.</p>}
            <p className={s.fine}>{rec.statement}</p>
            <div className="cv-row">
              <Button variant="secondary" icon="Download" onClick={() => get('csv')}>Download verified record (CSV)</Button>
              <Button variant="secondary" icon="Download" onClick={() => get('text')}>As text</Button>
            </div>
          </>
        )}
    </section>
  );
}

/** For a person who keeps the books of more than one group: each group's verified total, from their own memberships only. */
export function ClientList() {
  const eng = useEngine();
  const server = eng.mode === 'server';
  const cv = useCv();
  const [data, setData] = React.useState(/** @type {{ asOf: string, clients: any[] } | null} */ (null));
  React.useEffect(() => {
    if (!server) return undefined;
    let live = true;
    groupFetch('/api/brain/clients', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).then((b) => { if (live && b?.clients) setData(b); }).catch(() => {});
    return () => { live = false; };
  }, [server]);
  if (!data || data.clients.length < 2) return null;
  const month = new Date(`${data.asOf.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' });
  const go = async (id) => {
    /* The one request whose job is to change group, so it is sent without this tab's group. Until it answers, "you are in another group" on some other request is expected and must not replace the way to the books. */
    const failed = changingGroup();
    const r = await fetch('/api/orgs/switch', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orgId: id }) }).catch(() => null);
    if (r?.ok) leaveFor('/accountant/');
    else { failed(); cv.toast('That group could not be opened. Try again in a moment.'); }
  };
  return (
    <section className="cv-card flush" aria-labelledby="brain-clients">
      <div className={s.flushHead}><h3 id="brain-clients" className={s.h}><Icon name="Building2" size={16} />Your clients</h3><span className="cv-small cv-faint">Verified savings only <Claim k="book" /></span></div>
      <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Your clients">
        <table className="cv-table">
          <thead><tr><th>Group</th><th className="r">Verified a week</th><th className="r">{month} so far</th><th className="r">Holding</th><th /></tr></thead>
          <tbody>
            {data.clients.map((c) => (
              <tr key={c.id}>
                <td style={{ fontWeight: 600 }}>{c.name}{c.stamp && <span className="cv-xs cv-muted"> · {c.stamp}</span>}</td>
                {/* A group whose own sign-in rules this session has not met: named, with none of its figures. */}
                {c.locked ? <td className="r cv-small cv-muted" colSpan={3}>Open this group and finish its sign-in to see its record.</td> : (
                  <>
                    <td className="r">{c$(c.weeklyCents)}</td>
                    <td className="r">{c$(c.monthCents)}</td>
                    <td className="r">{c.holding}</td>
                  </>
                )}
                <td className="r">{c.id === eng.org?.id ? <span className="cv-small cv-faint">In view</span> : <button type="button" className="cv-link" onClick={() => go(c.id)}>Open<Icon name="ArrowRight" size={13} /></button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/* ================================================================ Suggested GM bonus (Billing) */

/**
 * The optional GM bonus: a share of the month's verified savings, by room.
 * Only the owner sets it ('brain.bonus'); it is a suggestion the owner pays
 * themselves. Nothing here pays anyone or changes an invoice.
 */
export function GmBonus() {
  const eng = useEngine();
  const role = useRole();
  const server = eng.mode === 'server';
  const sample = !server || !!eng.org?.sample;
  const isOwner = can(role, 'bonus.set');
  const [set, setSet] = useSaved('brain.bonus', null, { group: true });
  const pct = validBonus(set) ? set.pct : 0;
  const [draft, setDraft] = React.useState(/** @type {string | null} */ (null));
  const [remote, setRemote] = React.useState(/** @type {any} */ (null));
  const [err, setErr] = React.useState(false);
  // The bonus is pay about one person, the GM: for a role that reads the books and is given people's pay (the owner, an admin), never the accountant.
  const allowed = seesBonus(role);
  React.useEffect(() => {
    if (!server || !allowed) return undefined;
    let live = true;
    setErr(false);
    // The save is sent a moment after the tap; read the month once it has landed.
    const t = setTimeout(() => {
      groupFetch('/api/brain/verified?format=json', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))).then((b) => { if (live) setRemote(b.bonus || { rooms: [] }); }).catch(() => { if (live) setErr(true); });
    }, 900);
    return () => { live = false; clearTimeout(t); };
  }, [server, allowed, pct]);
  // The browser preview works the same sum from the same modules: this month's invoice from the group's verified test
  // windows, cut at today (gmBonus `asOf`), since the invoice itself accrues to the end of the month.
  const local = React.useMemo(() => {
    if (server) return null;
    const period = CV_NOW.iso.slice(0, 7);
    const rooms = CV_LOCS.filter((l) => l.id !== 'all');
    const windows = eng.windows || [];
    const invoice = buildInvoice({ period, rooms: rooms.length, windows });
    return { period, rooms: rooms.map((r) => ({ room: r.short || r.name, ...gmBonus({ invoice, windows, pct, roomId: r.id, asOf: CV_NOW.iso }) })) };
  }, [server, eng.windows, pct]);
  if (!allowed) return null;
  const month = server ? remote : local;
  const rows = pct > 0 ? month?.rooms || [] : [];
  const total = rows.reduce((t, r) => t + (r.bonusCents || 0), 0);
  const shown = draft ?? String(pct);
  const n = Number(shown);
  const ok = shown !== '' && Number.isFinite(n) && n >= 0 && n <= GM_BONUS.maxPct;
  const save = (e) => {
    e.preventDefault();
    if (!isOwner || !ok) return;
    setSet({ pct: Math.round(n * 10) / 10, at: new Date().toISOString() }, n > 0 ? `Suggested GM bonus set to ${n}% of verified savings` : 'Suggested GM bonus turned off');
    setDraft(null);
  };
  const name = month?.period ? new Date(`${month.period}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' }) : 'this month';
  return (
    <section className="cv-card" aria-labelledby="brain-bonus">
      <div className="cv-card-head">
        <h3 id="brain-bonus" className={s.h}><Icon name="Gift" size={16} />Suggested GM bonus</h3>
        {sample ? <Pill tone="warn" icon="FlaskConical">Sample data</Pill> : <span className="cv-small cv-faint">Optional</span>}
      </div>
      <p className={s.say}>{GM_BONUS_BASIS} It is a share of what a test verified at the GM&apos;s own restaurant that month, never of an estimate.</p>
      {isOwner ? (
        <form className="cv-row" onSubmit={save} style={{ gap: 8 }}>
          <label htmlFor="brain-bonus-pct" className="cv-small" style={{ fontWeight: 600 }}>Share of verified savings</label>
          <span className="cv-row nowrap" style={{ gap: 6 }}><input id="brain-bonus-pct" className="input" type="number" inputMode="decimal" min="0" max={GM_BONUS.maxPct} step="0.5" style={{ width: 96 }} value={shown} onChange={(e) => setDraft(e.target.value)} aria-describedby="brain-bonus-range" />%</span>
          <Button variant="secondary" type="submit" disabled={!ok || draft == null || n === pct}>Save</Button>
          <span id="brain-bonus-range" className={`cv-small ${ok ? 'cv-faint' : s.warnText}`}>0 to {GM_BONUS.maxPct}. 0 turns it off.</span>
        </form>
      ) : <p className={s.fine}>{pct > 0 ? `The owner set this to ${pct}%.` : 'The owner has not set a share.'} Only an owner can change it.</p>}
      {pct > 0 && (err && !rows.length ? <Callout tone="warn" icon="CircleX">The suggested bonus could not be loaded. Try again in a moment.</Callout> : rows.length ? (
        <>
          <ul className={s.levers}>
            {rows.map((r) => (
              <li key={r.room}>
                <span className={s.callT}><b>{r.room}</b><span>{r.monthCents > 0 ? `${pct}% of ${c$(r.monthCents)} verified in ${name} so far` : `Nothing verified in ${name} so far`}</span></span>
                <span className={s.leverV}><b className={r.bonusCents > 0 ? 'cv-up' : ''}>{c$(r.bonusCents || 0)}</b><Claim k="book" /></span>
              </li>
            ))}
          </ul>
          <p className={s.fine}>Suggested for {name} so far: {c$(total)} in all. The month is not over, so this can still move, and a reversed result takes its share back out.</p>
        </>
      ) : month ? <p className={s.fine}>No invoice for {name} yet, so there is nothing to suggest.</p> : <span className="cv-skel cv-skel-line" role="status" aria-label="Working it out" style={{ display: 'block', width: 'min(320px, 100%)' }} />)}
    </section>
  );
}
