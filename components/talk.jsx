'use client';

import * as React from 'react';

import { consultantFor } from '../lib/ai/consult/index';
import { TALK_ROOMS, converse, readThread, talkFact, talkLog, talkMove } from '../lib/ai/converse';
import { SOUS } from '../lib/ai/sous';
import { groupFetch } from '../lib/client/backend.js';
import { money } from '../lib/data/model';
import { compareQuote, quoteRowsFrom } from '../lib/data/purchasing-scan';
import { CV_PAGES } from '../lib/pages';
import { useEngine, useSaved } from './engine';
import { Button, Icon } from './kit';
import { Claim, CV_D, Pill } from './screens/core';

/* A working session with Sous inside the Pass (docs/CONVERSATIONS.md): one
 * area's consultant talks a decision through. It reads the records, asks a
 * few questions with answers to tap, lays out the choices with what each is
 * worth and its catch, gets the email, sheet or screen ready, and checks back.
 *
 * It is one ticket at the top of the Pass, never a chat window: a step trail,
 * the current step in a sentence or two, and the rest behind "Show me why".
 * Signed in, every turn goes through POST /api/sous/converse (the server keeps
 * the thread and logs the choice); with no server, or if that call fails, the
 * same pure engine (lib/ai/converse.js) runs here. Nothing is sent, approved
 * or changed by Sous: the person does that. */

/** The steps a conversation walks, in the words the person sees. */
const STEPS = [['diagnose', 'What I see', 'ScanSearch'], ['ask', 'A few questions', 'CircleHelp'], ['options', 'Your options', 'ListOrdered'], ['plan', 'The plan', 'ClipboardList'], ['follow', 'Follow-up', 'RefreshCcw']];
const STEP_AT = { diagnose: 0, ask: 1, options: 2, plan: 3, follow: 4, done: 5 };
const RISK = { low: ['good', 'ShieldCheck'], medium: ['warn', 'TriangleAlert'], high: ['bad', 'TriangleAlert'] };
const CHECK = { worked: ['good', 'BadgeCheck', 'It worked'], waiting: ['neutral', 'Hourglass', 'Waiting on the data'], worse: ['bad', 'TriangleAlert', 'It got worse'], unknown: ['neutral', 'CircleDashed', 'I cannot tell yet'], 'quote-in': ['info', 'Upload', 'A quote came in'] };
const UNMATCHED = { 'no-match': 'not on your invoices', ambiguous: 'matches more than one item', unit: 'sold in a different unit', 'no-unit': 'no unit given, and the price is too far from yours to guess', price: 'no price I could read' };
const lowerFirst = (s) => String(s || '').charAt(0).toLowerCase() + String(s || '').slice(1);

/** Conversations kept in this browser while the Pass is closed, by room. Signed in, the server's copy is the real one. */
const TALK = new Map();
const LIVE = ['ask', 'options', 'plan', 'follow'];

/** Is there a conversation to pick up? */
export const talkLive = (thread) => !!thread && LIVE.includes(thread.stage);

/** The person's own words for an area: "supplier prices". */
export const talkName = (area) => consultantFor(area)?.name || '';

function voiceFor(area) {
  const p = CV_PAGES[consultantFor(area)?.page || ''];
  const name = p?.navTitle || p?.title;
  return name ? `${SOUS.name} · ${name}` : SOUS.name;
}

/** A stake from the engine (a number, its unit and claim), shown like a move's. */
function Stake({ s, size = '', pos = false }) {
  if (!s || !Number.isFinite(s.value)) return null;
  return (
    <span className={`cv-stake ${size}${pos ? ' pos' : ''}`}>
      <b>{money(Math.round(s.value))}</b>
      {s.unit && <span className="u">{s.unit}</span>}
      {s.claim && <Claim k={s.claim} />}
    </span>
  );
}

/** Keep the most recent rooms only, like the server does. */
function capRooms(m) {
  const rows = Object.entries(m || {}).sort((a, b) => String(b[1]?.at || '').localeCompare(String(a[1]?.at || '')));
  return Object.fromEntries(rows.slice(0, TALK_ROOMS));
}

/** What a quote matched on this room's invoices, with the lines that did not match spelled out. */
function quoteRead(d, vendor, rows) {
  try {
    const c = compareQuote(d, rows, { vendor });
    return { vendor: c.vendor || vendor, rows: rows.length, matched: c.lines.length, cheaper: c.cheaper.length, unmatched: c.unmatched.map((u) => ({ item: u.item, why: UNMATCHED[u.reason] || 'not matched' })) };
  } catch { return null; }
}

/**
 * The conversation for the room in view: its thread, the turn on screen and
 * the way to say the next thing. `send` takes what was typed, or a tap:
 * { answer }, { pick }, { quote: { vendor, rows } } or { reset: true }.
 */
export function useTalk({ server, page, local, role, voice, remember, tap, setActs, toast }) {
  const eng = useEngine();
  const roomId = CV_D.id;
  const [kept, setKept] = useSaved('sous.thread', {}, { person: true });
  const fresh = () => {
    const own = server ? null : kept?.[roomId];
    return { room: roomId, thread: readThread(own?.thread ?? null), turn: null, quotes: own?.quotes || [], read: null, saved: [], engine: 'builtin', note: '', seq: 0, tapped: false, offline: false };
  };
  const [st, setSt] = React.useState(() => TALK.get(roomId) || fresh());
  const [busy, setBusy] = React.useState(false);
  const cur = st.room === roomId ? st : (TALK.get(roomId) || fresh());
  React.useEffect(() => { if (st.room !== roomId) setSt(cur); }, [roomId]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { TALK.set(cur.room, cur); }, [cur]);

  // Signed in: the saved conversation, once, unless one is already on screen.
  React.useEffect(() => {
    if (!server || TALK.get(roomId)?.loaded) return undefined;
    let live = true;
    groupFetch(`/api/sous/converse?room=${encodeURIComponent(roomId)}`, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => { if (live && b) setSt((s) => (s.room !== roomId || s.seq ? { ...s, loaded: true } : { ...s, loaded: true, thread: readThread(b.thread ?? null), saved: b.quotes || [] })); })
      .catch(() => { /* nothing to pick up; a new conversation still works */ });
    return () => { live = false; };
  }, [server, roomId]);

  const ctxFor = (quotes) => {
    const saved = eng.actions?.[roomId] || {};
    return {
      facts: local.facts, notes: saved['sous.notes'] || [], quotes: (quotes || []).map((q) => ({ vendor: q.vendor, rows: q.rows })), role, voice, room: local.brief.room, page, now: Date.now(), move: local.agent.move,
      fences: saved.fences ?? null, approvals: saved.approvals ?? null, trials: saved['kitchen.trials'] ?? [], floor: saved['throughput.floor'] ?? [], waits: saved['throughput.waits'] ?? [],
    };
  };

  const send = async (input) => {
    if (busy) return;
    const tapped = typeof input !== 'string';
    const before = cur.thread;
    setBusy(true);
    let out = null;
    let read = cur.read;
    if (input?.quote) read = quoteRead(CV_D, input.quote.vendor, input.quote.rows);
    if (server) {
      try {
        const body = { roomId, page, ...(typeof input === 'string' ? { text: input } : input) };
        const res = await groupFetch('/api/sous/converse', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        if (res.ok) {
          const b = await res.json();
          out = { thread: readThread(b.thread ?? null), turn: b.turn, quotes: cur.quotes, saved: b.quotes || [], engine: b.engine || 'builtin', offline: false };
          if (b.saved?.note) toast?.(`I will remember: ${b.saved.note}`);
        }
      } catch { /* the built-in engine below answers */ }
    }
    if (!out) {
      // The same engine, here: the browser-only demo, or the server could not be reached.
      let quotes = cur.quotes;
      let said = input;
      if (input?.quote) {
        const vendor = String(input.quote.vendor || 'The quote').slice(0, 40);
        quotes = [{ vendor, at: new Date().toISOString(), rows: input.quote.rows }, ...quotes.filter((q) => q.vendor !== vendor)].slice(0, 2);
        said = { quote: true };
      } else if (input?.reset) said = 'start over';
      const r = converse(CV_D, before, said, ctxFor(quotes));
      out = { thread: r.thread, turn: r.turn, quotes, saved: quotes.map((q) => quoteRead(CV_D, q.vendor, q.rows)).filter(Boolean), engine: 'builtin', offline: server };
      if (!server) {
        // What the server does when signed in: lasting answers go to the notebook, a choice is logged like an acted move.
        const keep = [r.turn.note, r.turn.remember].filter((x) => typeof x === 'string' && x.trim().length >= 3);
        if (keep.length && remember(keep)) toast?.(`I will remember: ${keep[keep.length - 1]}`);
        const log = talkLog(before, r.thread, r.turn);
        if (log.move && log.tap) {
          tap(log.move, log.tap);
          if (log.learn) setActs((xs) => [{ ...log.learn, at: new Date().toISOString() }, ...(Array.isArray(xs) ? xs : [])].slice(0, 100), `Sous: chose ${log.move.title}`);
        }
        setKept((m) => capRooms({ ...(m || {}), [roomId]: { thread: r.thread, ...(quotes.length ? { quotes } : {}), at: new Date().toISOString() } }));
      }
    }
    setSt((s) => ({ ...s, ...out, room: roomId, read: input?.quote ? read : out.thread ? read : null, seq: s.seq + 1, tapped, loaded: true }));
    setBusy(false);
  };

  /**
   * Pick up a saved conversation: the step it is on, nothing sent or logged.
   * Signed in, the server works it out from everything it saved (the quotes
   * too), so it is the same turn the next message would get; in the browser
   * demo the same engine runs here with the quotes kept here.
   */
  const resume = async () => {
    if (!cur.thread || busy) return;
    let turn = null;
    let offline = false;
    if (server) {
      setBusy(true);
      try {
        const res = await groupFetch('/api/sous/converse', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ roomId, page, resume: true }) });
        if (res.ok) turn = (await res.json()).turn || null;
      } catch { /* shown below from what was saved */ }
      setBusy(false);
      if (!turn) {
        // No server: only what was last said, never a step worked out without the saved quotes.
        const last = [...(cur.thread.turns || [])].reverse().find((x) => x.by === 'sous');
        turn = { say: last?.say || 'I could not load our conversation. Try again in a moment.', stage: cur.thread.stage, area: cur.thread.area, cites: [], suggest: [] };
        offline = true;
      }
    } else turn = converse(CV_D, cur.thread, { resume: true }, ctxFor(cur.quotes)).turn;
    setSt((s) => ({ ...s, turn, offline, seq: s.seq + 1, tapped: true }));
  };

  /** Hide the turn and keep the thread (the board still offers to pick it up). */
  const hide = () => setSt((s) => ({ ...s, turn: null }));

  return { ...cur, busy, send, resume, hide, live: talkLive(cur.thread), fact: talkFact(cur.thread) };
}

/** The steps as a trail: done, now, next. A step already walked opens what was said there. */
function Trail({ stage, peek, onPeek }) {
  const at = STEP_AT[stage] ?? 0;
  return (
    <ol className="cv-loop cv-talk-trail" aria-label={`Step ${Math.min(at + 1, STEPS.length)} of ${STEPS.length}`}>
      {STEPS.map(([k, label, icon], i) => {
        const st = i < at ? 'clear' : i === at ? 'now' : 'next';
        return (
          <li key={k} className={`${st === 'clear' ? 'clear' : ''}${i === at || peek === k ? ' on' : ''}`}>
            <button type="button" disabled={st === 'next'} onClick={() => onPeek(st === 'clear' && peek !== k ? k : '')} aria-current={i === at ? 'step' : undefined} aria-pressed={st === 'clear' ? peek === k : undefined}>
              <span className="ic" aria-hidden="true"><Icon name={st === 'clear' ? 'CircleCheck' : icon} size={15} /></span>
              <span className="lb">{label}</span>
              <span className="st">{st === 'clear' ? 'Done' : st === 'now' ? 'Now' : 'Next'}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** An email the person sends themselves: they can change the words first. */
function Draft({ act, primary, onSend, saved }) {
  const [body, setBody] = React.useState(act.body || '');
  React.useEffect(() => { setBody(act.body || ''); }, [act.body]);
  const id = React.useId();
  return (
    <div className="cv-talk-draft">
      <div className="cv-sous-draft">
        <span className="cv-sous-fine">To {act.to}</span>
        <b>{act.subject}</b>
        <label className="sr-only" htmlFor={id}>The email. Change anything before you send it.</label>
        <textarea id={id} value={body} onChange={(e) => setBody(e.target.value)} rows={8} maxLength={5000} />
      </div>
      <div className="cv-sous-acts">
        <a className={`btn ${primary ? 'btn-primary' : 'btn-secondary'}`} onClick={() => onSend()} href={`mailto:?subject=${encodeURIComponent(act.subject || '')}&body=${encodeURIComponent(body)}`}><Icon name="Mail" size={17} />Open in email</a>
        <Button variant="secondary" icon="Copy" onClick={() => { onSend(); navigator.clipboard?.writeText(`${act.subject}\n\n${body}`).catch(() => {}); }}>Copy</Button>
      </div>
      <span className="cv-sous-fine">{act.private ? 'Only you see this draft. It is not saved anywhere.' : saved ? 'Nothing goes out until you send it. Saved to your drafts in Coversight.' : 'Nothing goes out until you send it.'}</span>
    </div>
  );
}

/** What the plan's button says. */
function actLabel(act) {
  if (act.kind === 'approve') return 'Review and approve';
  if (act.kind === 'check') return 'See the fix';
  const p = CV_PAGES[act.page === 'finding' ? 'plan' : act.page];
  return `Open ${(p?.title || 'it').replace(/^The /, 'the ')}`;
}
const pickLabel = (o) => (o.handoff ? 'Work on this' : o.act?.kind === 'email' ? 'Draft the email' : o.act?.kind === 'approve' ? 'Get the sheet ready' : 'Choose this');

/** One choice: what to do, what it is worth, its catch, how hard and how risky, and the one button. */
function Option({ o, rec, n, busy, onPick }) {
  const [more, setMore] = React.useState(false);
  const [tone, icon] = RISK[o.risk?.level] || RISK.medium;
  return (
    <li>
      <article className={`cv-ticket${rec ? ' open' : ' quiet'}`} aria-label={`Choice ${n}: ${o.title}`}>
        {rec && <span className="cv-talk-pick"><Icon name="Flag" size={14} />I&apos;d start here</span>}
        <p className="t">{o.title}</p>
        <Stake s={o.stake} size="sm" pos />
        {o.tradeoff && <p className="cv-ticket-learned skipped"><Icon name="Scale" size={14} />The catch: {o.tradeoff}</p>}
        <span className="cv-talk-tags">
          {o.effort && <Pill tone="neutral" icon="Clock">Takes {o.effort}</Pill>}
          {o.risk?.level && <Pill tone={tone} icon={icon} title={o.risk.why}>{o.risk.level === 'low' ? 'Low risk' : o.risk.level === 'high' ? 'High risk' : 'Some risk'}</Pill>}
        </span>
        {rec?.why && <p className="note">{rec.why}</p>}
        {more && (
          <div className="cv-ticket-why">
            {o.say && <p>{o.say}</p>}
            {o.risk?.why && <p>Risk: {o.risk.why}</p>}
            {o.proves && <p className="link"><Icon name="Eye" size={14} />How we will know: {o.proves}</p>}
          </div>
        )}
        <div className="cv-ticket-acts">
          <Button variant={rec ? 'primary' : 'secondary'} disabled={busy} icon={o.act?.kind === 'email' ? 'Mail' : o.act?.kind === 'approve' ? 'Check' : undefined} iconRight={o.act?.kind === 'email' || o.act?.kind === 'approve' ? undefined : 'ArrowRight'} onClick={() => onPick(o.id)}>{pickLabel(o)}</Button>
          <button type="button" className="cv-sous-more" onClick={() => setMore((x) => !x)} aria-expanded={more}>{more ? 'Less' : 'More about it'}</button>
        </div>
      </article>
    </li>
  );
}

/** A supplier's quote or price sheet, pasted or picked, compared with this room's invoices. */
function QuoteBox({ busy, onQuote, problem: dropped = '' }) {
  const [text, setText] = React.useState('');
  const [vendor, setVendor] = React.useState('');
  const [problem, setProblem] = React.useState(dropped);
  // A file dropped on the conversation that could not be read says why here, like one picked.
  React.useEffect(() => { if (dropped) setProblem(dropped); }, [dropped]);
  const id = React.useId();
  const read = async (file) => {
    setProblem('');
    try {
      const xlsx = /\.xlsx$/i.test(file?.name || '');
      const q = file ? quoteRowsFrom(xlsx ? { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) } : { name: file.name, text: await file.text() }) : quoteRowsFrom({ text });
      if (!q.rows.length) { setProblem(q.problem || 'I could not find an item column and a price column in that.'); return; }
      onQuote({ vendor: (vendor || q.vendor || 'The quote').slice(0, 40), rows: q.rows });
      setText('');
    } catch { setProblem('I could not read that file. Try a CSV or paste the rows.'); }
  };
  return (
    <form className="cv-talk-quote" onSubmit={(e) => { e.preventDefault(); if (text.trim()) read(null); }}>
      <p className="cv-sous-fine">Paste a supplier&apos;s price list or quote, or pick the file. It needs an item column and a price column. I compare it with your invoices and keep it with our conversation only.</p>
      <label className="sr-only" htmlFor={`${id}-v`}>Supplier name</label>
      <input id={`${id}-v`} className="input" value={vendor} onChange={(e) => setVendor(e.target.value)} maxLength={40} placeholder="Supplier name" autoComplete="off" />
      <label className="sr-only" htmlFor={`${id}-t`}>The quote, pasted</label>
      <textarea id={`${id}-t`} value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={20000} placeholder={'item, unit, price\nSalmon fillet, lb, 12.10'} />
      <span className="cv-sous-acts">
        <Button variant="secondary" type="submit" disabled={busy || !text.trim()}>Compare it</Button>
        <label className="btn btn-secondary cv-talk-file"><Icon name="Upload" size={17} />Pick a file<input type="file" accept=".csv,.tsv,.txt,.xlsx" onChange={(e) => { const f = e.target.files?.[0]; if (f) read(f); e.target.value = ''; }} /></label>
      </span>
      {problem && <p className="cv-ticket-learned skipped" role="alert"><Icon name="CircleAlert" size={14} />{problem}</p>}
    </form>
  );
}

/**
 * The working session, as one ticket: who is talking and about what, the step
 * trail, the step on screen (one or two sentences, then the question, the
 * choices or the plan), and what was said before, one line each.
 */
export function TalkTicket({ talk, onSend, onClear, onAct, onGo, onApproved, onMove, onRemember, moveFor, hear, inputRef }) {
  const { thread, turn, busy } = talk;
  const [why, setWhy] = React.useState(false);
  const [peek, setPeek] = React.useState('');
  const [log, setLog] = React.useState(false);
  const [quote, setQuote] = React.useState(false);
  const [nudge, setNudge] = React.useState(false);
  const [drop, setDrop] = React.useState(false);
  const [dropProblem, setDropProblem] = React.useState('');
  const [kept, setKept] = React.useState('');
  const sayRef = React.useRef(null);
  const area = thread?.area || (turn?.area !== 'general' ? turn?.area : '') || '';
  const name = talkName(area);
  const stage = thread?.stage || turn?.stage || 'done';
  const purchasing = area === 'purchasing';

  // Each new step: back to the top of the ticket, the details closed; a tap moves focus to what Sous said.
  React.useEffect(() => {
    setWhy(false); setPeek(''); setNudge(false); setDropProblem('');
    const el = sayRef.current;
    if (!el) return;
    if (talk.tapped) el.focus({ preventScroll: false });
    else el.scrollIntoView?.({ block: 'nearest' });
  }, [talk.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  // A plan's email is saved to the person's drafts by the server once, when the option is picked (never on a re-show); the turn says so.
  const saved = !!turn?.draftSaved;

  if (!turn) return null;
  const said = (k) => {
    const sous = (thread?.turns || []).filter((x) => x.by === 'sous');
    return k === 'diagnose' ? sous[0] : [...sous].reverse().find((x) => x.stage === k) || null;
  };
  const past = peek ? said(peek) : null;
  const recId = turn.recommend?.id;
  const opts = turn.options ? [...turn.options].sort((a, b) => (a.id === recId ? -1 : b.id === recId ? 1 : 0)) : [];
  const ask = turn.ask;
  const planAct = turn.stage === 'plan' ? turn.act : null;
  const move = turn.answer?.move?.id ? moveFor(turn.answer.move.id) : null;
  const cites = [...new Set(turn.cites || [])].filter((c) => CV_PAGES[c]);
  const detail = [turn.detail, turn.why && turn.why !== turn.detail && !String(turn.detail || '').includes(turn.why) ? turn.why : ''].filter(Boolean);
  const hasWhy = detail.length > 0 || cites.length > 0 || turn.needs?.length > 0;
  const check = turn.check ? CHECK[turn.check.status] : null;
  const chips = (turn.suggest || []).filter((q) => !/^(start over|why\??)$/i.test(q));
  const earlier = (thread?.turns || []).slice(0, -1);
  const sendTap = (x) => { if (!busy) onSend(x); };
  const approved = () => onApproved(thread, turn);

  const onDrop = async (e) => {
    e.preventDefault(); setDrop(false);
    const f = e.dataTransfer?.files?.[0];
    if (!f) return;
    setQuote(true);
    setDropProblem('');
    try {
      const xlsx = /\.xlsx$/i.test(f.name);
      const q = quoteRowsFrom(xlsx ? { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) } : { name: f.name, text: await f.text() });
      if (q.rows.length) sendTap({ quote: { vendor: (q.vendor || 'The quote').slice(0, 40), rows: q.rows } });
      else setDropProblem(q.problem || 'I could not find an item column and a price column in that.');
    } catch { setDropProblem('I could not read that file. Try a CSV or paste the rows.'); }
  };

  return (
    <section
      className={`cv-ticket answer cv-talk${drop ? ' drop' : ''}`}
      aria-label={name ? `Working on ${name} with ${SOUS.name}` : `${SOUS.name}'s answer`}
      onDragOver={purchasing ? (e) => { e.preventDefault(); setDrop(true); } : undefined}
      onDragLeave={purchasing ? () => setDrop(false) : undefined}
      onDrop={purchasing ? onDrop : undefined}
    >
      <div className="cv-ticket-h">
        <span className="who"><Icon name={CV_PAGES[consultantFor(area)?.page || '']?.icon || 'MessageSquare'} size={13} />{voiceFor(area)}</span>
        <span className="q">{name ? `Working on ${name}` : 'A fresh start'}</span>
        {thread ? <button type="button" className="cv-sous-more" onClick={() => sendTap({ reset: true })}>Start over</button>
          : <button type="button" className="cv-sous-more" onClick={onClear}>Clear</button>}
      </div>

      {thread && <Trail stage={stage} peek={peek} onPeek={setPeek} />}

      {past ? (
        <div className="a cv-talk-peek">
          <p className="cv-sous-fine">Earlier, at {lowerFirst(STEPS.find((s) => s[0] === peek)?.[1])}</p>
          <p className="short">{past.say}</p>
          {past.detail && <div className="cv-sous-why"><p>{past.detail}</p></div>}
          <button type="button" className="cv-sous-more" onClick={() => setPeek('')}>Back to now</button>
        </div>
      ) : (
        <div className="a" aria-live="polite" aria-busy={busy}>
          {busy && <p className="cv-pass-wait"><span className="cv-sous-dots" aria-hidden="true"><i /><i /><i /></span>Reading your records…</p>}
          {turn.handoff && <p className="cv-ticket-learned worked"><Icon name="ArrowRight" size={14} />{voiceFor(turn.handoff.area)} takes it from here.</p>}
          {talk.offline && <p className="cv-sous-fine">I could not reach the server, so this step was worked out in your browser and is not saved yet.</p>}
          <p className="short" ref={sayRef} tabIndex={-1}>{turn.say}</p>
          {turn.note && <p className="noted"><Icon name="NotebookPen" size={15} />{turn.note}</p>}
          {turn.suggestNote && onRemember && (
            kept === turn.suggestNote
              ? <p className="noted"><Icon name="NotebookPen" size={15} />Saved for the team: {turn.suggestNote}</p>
              : <button type="button" className="cv-sous-more" onClick={() => { if (onRemember(turn.suggestNote)) setKept(turn.suggestNote); }}>Remember this for the team</button>
          )}
          {turn.todo && <p className="todo"><b>Do this</b>{turn.todo}</p>}
          {check && <span className="cv-talk-tags"><Pill tone={check[0]} icon={check[1]}>{check[2]}</Pill></span>}
          {!opts.length && turn.stake && <Stake s={turn.stake} />}
          {!opts.length && !turn.stake && turn.claim && <span className="cv-sous-claim"><Claim k={turn.claim} /></span>}

          {talk.read && purchasing && (
            <div className="cv-talk-read">
              <p className="cv-ticket-learned worked"><Icon name="Upload" size={14} />{talk.read.vendor}: {talk.read.matched} of {talk.read.rows} lines matched your invoices, {talk.read.cheaper} cheaper than you pay now.</p>
              {talk.read.unmatched.length > 0 && (
                <ul className="cv-talk-unmatched" aria-label="Lines I could not match">
                  {talk.read.unmatched.slice(0, 8).map((u, i) => <li key={`${u.item}:${i}`}>{u.item}: {u.why}</li>)}
                  {talk.read.unmatched.length > 8 && <li>and {talk.read.unmatched.length - 8} more</li>}
                </ul>
              )}
            </div>
          )}

          {opts.length > 0 && (
            <ol className="cv-talk-opts" aria-label="Your options">
              {opts.map((o, i) => <Option key={o.id} o={o} n={i + 1} rec={o.id === recId ? turn.recommend : null} busy={busy} onPick={(id) => sendTap({ pick: id })} />)}
            </ol>
          )}

          {planAct?.kind === 'email' && <Draft act={planAct} primary onSend={approved} saved={saved && !planAct.private} />}
          {planAct && planAct.kind !== 'email' && (
            <div className="cv-sous-acts">
              <Button icon={planAct.kind === 'approve' ? 'Check' : planAct.kind === 'check' ? 'Wrench' : undefined} iconRight={planAct.kind === 'go' ? 'ArrowRight' : undefined} onClick={() => onAct(planAct, thread, turn)}>{actLabel(planAct)}</Button>
            </div>
          )}
          {planAct?.forManager && <p className="cv-sous-fine">A manager approves this. Open the screen and show them.</p>}

          {turn.stage !== 'plan' && turn.act && (
            turn.act.kind === 'email'
              ? (nudge ? <Draft act={turn.act} primary={false} onSend={approved} saved={false} /> : <div className="cv-sous-acts"><Button variant="secondary" icon="Mail" onClick={() => setNudge(true)}>Draft a short nudge</Button></div>)
              : <div className="cv-sous-acts"><Button variant="secondary" onClick={() => onAct(turn.act, thread, turn)}>{actLabel(turn.act)}</Button></div>
          )}

          {move && !opts.length && !planAct && <div className="cv-sous-acts"><Button variant="secondary" onClick={() => onMove(move)}>{actLabel(move.act)}</Button></div>}

          {ask && (
            <div className="cv-talk-q">
              <p className="ask">{ask.text}</p>
              <div className="cv-sous-chips big" role="group" aria-label={ask.text}>
                {ask.answers.map((a) => <button key={a.id} type="button" disabled={busy} onClick={() => sendTap({ answer: a.id })}>{a.label}</button>)}
              </div>
              {ask.free && <button type="button" className="cv-sous-more" onClick={() => inputRef?.current?.focus()}>Or tell me in your own words</button>}
            </div>
          )}

          {(hasWhy || ask?.why) && (
            <>
              <span className="cv-sous-tools">
                {hear([turn.say, turn.todo, ask?.text].filter(Boolean).join(' '))}
                <button type="button" className="cv-sous-more" onClick={() => setWhy((x) => !x)} aria-expanded={why}>{why ? 'Hide the details' : 'Show me why'}</button>
              </span>
              {why && (
                <div className="cv-sous-why">
                  {detail.map((p, i) => <p key={i}>{p}</p>)}
                  {ask?.why && !detail.includes(ask.why) && <p><b>Why I ask:</b> {ask.why}</p>}
                  {turn.needs?.length > 0 && <p><b>To look deeper I need:</b> {turn.needs.map((x) => String(x).charAt(0).toLowerCase() + String(x).slice(1)).join('; ')}.</p>}
                  {cites.length > 0 && (
                    <div className="cv-sous-cites">
                      <span className="cv-sous-cites-l">From your records</span>
                      {cites.map((c) => <button key={c} type="button" className="cv-sous-cite" onClick={() => onGo(c)}><Icon name={CV_PAGES[c]?.icon || 'Info'} size={13} />{CV_PAGES[c]?.title}</button>)}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {chips.length > 0 && (
            <div className="cv-sous-chips" aria-label="Say next">
              {chips.map((q) => <button key={q} type="button" disabled={busy} onClick={() => sendTap(q)}>{q}</button>)}
            </div>
          )}

          {purchasing && thread && ['ask', 'options', 'plan', 'follow'].includes(stage) && (
            quote ? <QuoteBox busy={busy} problem={dropProblem} onQuote={(q) => sendTap({ quote: q })} />
              : <button type="button" className="cv-sous-more" onClick={() => setQuote(true)}>Add a supplier&apos;s quote to compare</button>
          )}
        </div>
      )}

      {earlier.length > 0 && (
        <div className="cv-talk-log">
          <button type="button" className="cv-sous-more" onClick={() => setLog((x) => !x)} aria-expanded={log}>{log ? 'Hide what we said' : `What we said so far (${earlier.length})`}</button>
          {log && (
            <ol>
              {earlier.map((x, i) => <li key={i}><b>{x.by === 'you' ? 'You' : SOUS.name}</b>{x.by === 'you' ? x.text : x.say}</li>)}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}

/** The open conversation as a ticket on the board: what we are working on and the next step, with the way back in. */
export function TalkLaneTicket({ talk, primary, onResume, onReset }) {
  const f = talk.fact;
  if (!f) return null;
  const follow = talk.thread?.stage === 'follow';
  return (
    <article className={`cv-ticket${follow ? ' quiet' : ''}`}>
      <div className="cv-ticket-h"><span className="who"><Icon name="MessageSquare" size={13} />{voiceFor(talk.thread.area)}</span><span className="here">Our conversation</span></div>
      <p className="t">{f.say}</p>
      <div className="cv-ticket-acts">
        <Button variant={primary ? 'primary' : 'secondary'} icon="MessageSquare" onClick={onResume}>{follow ? 'Check if it worked' : 'Pick up where we left off'}</Button>
        <button type="button" className="cv-sous-more" onClick={onReset}>Start over</button>
      </div>
    </article>
  );
}

/** The move a conversation's step stands for, for the tap log ('approved' when the draft is taken to send or the sheet confirmed). */
export const talkTapMove = (thread, turn) => talkMove(thread, turn);
