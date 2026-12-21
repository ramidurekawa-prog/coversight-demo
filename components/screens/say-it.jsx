'use client';

/* Say it: talk, and the figures land in the review table. Built to feel
 * like good dictation (Wispr Flow is the bar): hold the mic, talk, let go,
 * and it reads at once; a tap keeps it listening hands-free until the next
 * tap. While you talk it shows what it has understood so far. It hears with
 * a speech service told the room's own names when the server has one
 * (server/hear.ts), else the browser's own speech-to-text; where neither can
 * listen, the same box takes typing. What was said is read into rows
 * (lib/data/speak.js, and with the server's AI key, Claude too, held to the
 * figures said), settled against the room's own usual where it can be
 * (lib/data/speak-ask.js), and only what truly needs a person is asked.
 * Nothing is saved until the person saves the review. */

import * as React from 'react';

import { Button, Icon } from '../kit';
import { CV_D, CV_DS, Callout, useCv } from './core';
import { readSpoken, SAY_EXAMPLES, SPOKEN_KINDS } from '../../lib/data/speak';
import { applyAnswer, questionsFor, questionWords, sharpen } from '../../lib/data/speak-ask';
import { canListen, canSpeak, listenError, listenOnce, Recognition, sayAloud, stopSpeaking } from './voice';
import { roomNow } from '../../lib/data/room-clock';
import { coversFor, coverWords } from '../../lib/data/stock-cover';
import { useCovercast } from './covercast';
import { dayWords } from '../../lib/data/speak-ask';
import { jfetch } from './pages/inputs-data';
import s from './pages/inputs.module.css';

const KIND_LABEL = { days: 'Sales and labor', invoices: 'Invoice', counts: 'Count', waste: 'Waste' };
const FIELD = { sales: 'Net sales', covers: 'Guests', labor_cost: 'Labor', labor_hours: 'Labor hours', food_cost: 'Food cost', overtime_minutes: 'Overtime min', voids_comps: 'Comps and voids', turn_minutes: 'Turn time' };
const MONEY = new Set(['sales', 'labor_cost', 'food_cost', 'voids_comps']);
/* Held for longer than this, the mic is push-to-talk: letting go reads it. A quicker press is a tap: it keeps listening until the next tap. */
const HOLD_MS = 350;

/** The room's own names, so "salmon" reads as the item already on its list. */
export function knownNames() {
  const room = CV_DS.rooms[CV_D.id];
  return {
    items: [...new Set((room?.counts || []).map((c) => c.label || c.item).filter(Boolean))],
    invoiceItems: [...new Set((room?.invoices || []).map((x) => x.item).filter(Boolean))],
    vendors: [...new Set((room?.invoices || []).map((x) => x.vendor).filter(Boolean))],
    // The unit each item is counted in, so "12 cases of 30" lands as cans where the room counts cans.
    units: Object.fromEntries((room?.counts || []).filter((c) => c.unit && (c.label || c.item)).map((c) => [String(c.label || c.item).toLowerCase(), String(c.unit)])),
  };
}

/**
 * A usual day in this room and the last price paid per item, from its own
 * records: what a figure said is checked against. A day's usual is the
 * median of the same weekday's entered days when there are three, else the
 * week's figure over seven.
 */
export function sayContext() {
  const today = roomNow(CV_D.room).date;
  const room = CV_D.room || {};
  const wd = new Date(`${today}T12:00:00Z`).getUTCDay();
  const days = (room.days || []).filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(String(r.date)) && new Date(`${r.date}T12:00:00Z`).getUTCDay() === wd);
  const median = (k) => { const v = days.map((r) => Number(r[k])).filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b); return v.length >= 3 ? v[Math.floor(v.length / 2)] : null; };
  const wk = CV_D.week || {};
  const per = (v) => (Number.isFinite(v) && v > 0 ? v / 7 : null);
  const usual = {
    sales: median('sales') ?? (CV_D.blank ? null : per(wk.net)),
    covers: median('covers') ?? (CV_D.blank ? null : per(wk.covers)),
    labor_cost: median('labor_cost') ?? (CV_D.blank ? null : per(wk.labour)),
    labor_hours: median('labor_hours'),
  };
  const lastPrices = {};
  (room.invoices || []).forEach((x) => { const p = Number(x.p1 ?? x.unit_price ?? x.p0); if (x.item && p > 0) lastPrices[String(x.item).toLowerCase()] = { price: p, unit: x.unit || undefined }; });
  return { today, known: knownNames(), usual, lastPrices };
}

/**
 * Read loose words into rows: the server (with its AI when it has a key),
 * else, or when it doesn't answer, the built-in reader on this device. Then
 * settled against the room's usual where that settles it.
 * @returns {Promise<{ kind: string|null, rows: any[], unsure: any[], unused: string[], heard: string, engine: string }>}
 */
export async function readWords({ server, text, kind = null }) {
  const c = sayContext();
  const words = String(text || '').trim().slice(0, 4000);
  let r = null;
  if (server) {
    try { r = await jfetch('/api/inputs/speak', { method: 'POST', body: JSON.stringify({ text: words, kind, today: c.today, known: c.known }) }); } catch { /* the built-in reader below */ }
  }
  if (!r) r = { ...readSpoken(words, { kind, today: c.today, known: c.known }), engine: 'rules' };
  return sharpen(r, c);
}

/** The review's seed for rows read from words. */
export const wordsSeed = (r, via = 'voice') => ({ kind: r.kind, rows: r.rows, unsure: r.unsure, unused: r.unused, heard: r.heard, engine: r.engine, source: via === 'paste' ? 'your paste' : 'what you said', via, id: `${via}-${Date.now()}` });

/** Of the browser's guesses for a stretch of speech, the one that holds the most figures and the room's own names. */
function bestGuess(res, names) {
  let best = res[0]?.transcript || '', top = -1;
  for (let i = 0; i < res.length; i++) {
    const t = String(res[i]?.transcript || '');
    const low = t.toLowerCase();
    const score = (t.match(/\d+/g) || []).length * 2 + names.filter((n) => low.includes(n)).length * 3 + (res[i]?.confidence || 0);
    if (score > top) { top = score; best = t; }
  }
  return best;
}

const toBase64 = (blob) => new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(String(f.result).split(',')[1] || ''); f.onerror = no; f.readAsDataURL(blob); });

/**
 * The microphone: the browser's speech-to-text for the words as they come,
 * a level meter so you can see it hearing you, and, when the server can
 * hear, a recording sent there when you stop for the sharper words.
 * @param {{ onWords: (s: string) => void, hear: boolean, terms: string[] }} o
 */
function useMic({ onWords, hear, terms }) {
  const [state, setState] = React.useState(/** @type {'idle'|'listening'|'off'} */ ('idle'));
  const [interim, setInterim] = React.useState('');
  const [level, setLevel] = React.useState(0);
  const [err, setErr] = React.useState(/** @type {string|null} */ (null));
  const parts = React.useRef(/** @type {any} */ ({}));
  const cb = React.useRef(onWords);
  cb.current = onWords;
  const media = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof window !== 'undefined' && typeof window.MediaRecorder === 'function';
  React.useEffect(() => { if (!Recognition() && !(hear && media)) setState('off'); else setState((x) => (x === 'off' ? 'idle' : x)); }, [hear, media]);
  const quit = () => {
    const p = parts.current;
    try { p.rec?.abort(); } catch { /* already stopped */ }
    try { if (p.recorder?.state === 'recording') p.recorder.stop(); } catch { /* already stopped */ }
    p.stream?.getTracks().forEach((t) => t.stop());
    if (p.raf) cancelAnimationFrame(p.raf);
    try { p.ctx?.close(); } catch { /* closed */ }
    parts.current = {};
  };
  React.useEffect(() => () => quit(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    setErr(null); setInterim('');
    const p = { chunks: [], names: terms.map((t) => t.toLowerCase()) };
    parts.current = p;
    const R = Recognition();
    if (R) {
      const r = new R();
      r.continuous = true;
      r.interimResults = true;
      r.maxAlternatives = 3;
      r.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
      // Where the browser takes a list of words to expect, give it the room's own names.
      try { if ('phrases' in r && typeof window.SpeechRecognitionPhrase === 'function') r.phrases = terms.slice(0, 50).map((t) => new window.SpeechRecognitionPhrase(t, 3)); } catch { /* not this browser */ }
      r.onresult = (e) => {
        let live = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const res = e.results[i];
          if (res.isFinal) cb.current(bestGuess(res, p.names)); else live += res[0].transcript;
        }
        setInterim(live);
      };
      r.onerror = (e) => { const m = listenError(e.error); if (m && !(e.error === 'network' && hear)) setErr(m); };
      // Some browsers stop after a pause: carry on while the person still holds or hasn't tapped stop.
      r.onend = () => { if (parts.current === p && p.on) { try { r.start(); } catch { /* ended */ } } };
      p.rec = r;
    }
    if (media) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        if (parts.current !== p) { stream.getTracks().forEach((t) => t.stop()); return; }
        p.stream = stream;
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) {
          const ctx = new AC(); const an = ctx.createAnalyser(); an.fftSize = 256;
          ctx.createMediaStreamSource(stream).connect(an);
          const buf = new Uint8Array(an.frequencyBinCount);
          const tick = () => { an.getByteTimeDomainData(buf); let peak = 0; for (const b of buf) peak = Math.max(peak, Math.abs(b - 128)); setLevel(Math.min(1, peak / 64)); p.raf = requestAnimationFrame(tick); };
          p.ctx = ctx; tick();
        }
        if (hear) {
          const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((t) => window.MediaRecorder.isTypeSupported?.(t)) || '';
          const rec = new window.MediaRecorder(stream, type ? { mimeType: type } : undefined);
          rec.ondataavailable = (ev) => { if (ev.data?.size) p.chunks.push(ev.data); };
          rec.start(250);
          p.recorder = rec;
        }
      } catch (e) {
        if (!R) { setErr(listenError(e?.name === 'NotAllowedError' ? 'not-allowed' : 'other')); parts.current = {}; return; }
      }
    }
    p.on = true;
    try { p.rec?.start(); } catch { /* already started */ }
    setState('listening');
  };

  /** Stop listening. Resolves with the recording, when there is one, once its last piece is in. */
  const stop = () => new Promise((done) => {
    const p = parts.current;
    p.on = false;
    try { p.rec?.stop(); } catch { /* already stopped */ }
    setInterim(''); setLevel(0); setState('idle');
    const end = () => { p.stream?.getTracks().forEach((t) => t.stop()); if (p.raf) cancelAnimationFrame(p.raf); try { p.ctx?.close(); } catch { /* closed */ } parts.current = {}; done(p.chunks?.length ? new Blob(p.chunks, { type: p.recorder?.mimeType || 'audio/webm' }) : null); };
    // The browser's last words come in just after stop: give them a moment.
    if (p.recorder?.state === 'recording') { p.recorder.onstop = () => setTimeout(end, 150); try { p.recorder.stop(); } catch { end(); } }
    else setTimeout(end, 250);
  });
  const cancel = () => { quit(); setInterim(''); setLevel(0); setState('idle'); };
  return { state, interim, level, err, start, stop, cancel };
}

/** What has been understood so far, filled in as you talk. */
function LiveRead({ words, kind, ctx }) {
  const r = React.useMemo(() => (words.trim() ? readSpoken(words, { kind, today: ctx.today, known: ctx.known }) : null), [words, kind, ctx]);
  if (!r?.kind || !r.rows.length) return null;
  const chips = r.kind === 'days'
    ? r.rows.flatMap((row) => Object.entries(FIELD).filter(([k]) => row[k]).map(([k, l]) => `${l} ${MONEY.has(k) ? '$' : ''}${Number(row[k]).toLocaleString('en-US')}`))
    : r.rows.map((row) => [row.item, row.qty || row.close, row.unit, row.unit_price ? `at ${row.unit_price}` : '', row.reason].filter(Boolean).join(' '));
  if (!chips.length) return null;
  return (
    <div className={s.sayLive} aria-live="polite">
      <span className={s.sayLiveLabel}>Got so far</span>
      {chips.slice(0, 8).map((c, i) => <span key={i} className={s.sayLiveChip}>{c}</span>)}
    </div>
  );
}

/**
 * The Say it panel body: words in, then only the questions that truly need
 * you, then the review table.
 * @param {{ server: boolean, onReview: (seed: any) => void, kinds?: string[], start?: string|null, hold?: boolean|null, first?: string }} p
 *   kinds: the kinds this page takes (all four by default); start: the one picked to begin with;
 *   first: words already said somewhere else (to Sous), read as soon as this opens;
 *   hold: a held key outside the panel (Alt): true starts listening, back to false reads it.
 */
export function SayIt({ server, onReview, kinds = SPOKEN_KINDS, start = null, hold = null, first = '' }) {
  const cv = useCv();
  const [text, setText] = React.useState(first);
  const [kind, setKind] = React.useState(/** @type {string|null} */ (start));
  const [asking, setAsking] = React.useState(/** @type {null|{ read: any, asked: string[], again?: string|null }} */ (null));
  const [talked, setTalked] = React.useState(false);
  const [busy, setBusy] = React.useState(/** @type {false|'hearing'|'reading'} */ (false));
  const [problem, setProblem] = React.useState(/** @type {null|{ msg: string, ask?: boolean }} */ (null));
  const [ai, setAi] = React.useState({ ai: false, hear: false });
  const ctx = React.useMemo(() => sayContext(), []);
  // Counts are said back as plates: Covercast's call for the day is what they're held against.
  const cc = useCovercast(CV_D.room, CV_D.id, server, kinds.includes('counts'));
  const terms = React.useMemo(() => [...ctx.known.items, ...ctx.known.invoiceItems, ...ctx.known.vendors].filter((t, i, a) => a.indexOf(t) === i), [ctx]);
  const textRef = React.useRef('');
  textRef.current = text;
  const before = React.useRef('');
  const mic = useMic({ onWords: (words) => setText((t) => `${t}${t && !/\s$/.test(t) ? ' ' : ''}${words.trim()}`), hear: server && ai.hear, terms });
  React.useEffect(() => {
    if (!server) return;
    jfetch('/api/inputs/speak').then((j) => setAi({ ai: !!j.ai, hear: !!j.hear })).catch(() => setAi({ ai: false, hear: false }));
  }, [server]);

  const read = async (given) => {
    const words = String(given ?? textRef.current).trim();
    if (!words) { setProblem({ msg: 'Say or type the figures first.' }); return; }
    setBusy('reading'); setProblem(null);
    const r = await readWords({ server, text: words, kind });
    setBusy(false);
    if (!r.kind) { setProblem({ msg: 'Which is it? Pick one above and say it again.', ask: true }); return; }
    if (!r.rows.length) { setProblem({ msg: `I didn’t catch any figures for ${KIND_LABEL[r.kind].toLowerCase()}. Try something like: “${SAY_EXAMPLES[r.kind]}”` }); setKind(r.kind); return; }
    if (!kinds.includes(r.kind)) { setProblem({ msg: `That sounds like ${KIND_LABEL[r.kind].toLowerCase()}, which isn’t entered here. Pick one above, or enter it on the Data page.`, ask: true }); return; }
    if (questionsFor(r, ctx).length) { setAsking({ read: r, asked: [] }); return; }
    finish(r);
  };

  const opened = React.useRef(false);
  React.useEffect(() => {
    if (opened.current || !first) return;
    opened.current = true;
    read(first);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Talking: hold to talk and let go to read, or tap to start and tap to stop.
  const press = React.useRef({ at: 0, mode: '' });
  const begin = () => { setTalked(true); setProblem(null); before.current = textRef.current; mic.start(); };
  const done = async () => {
    const audio = await mic.stop();
    let words = textRef.current;
    if (audio && server && ai.hear) {
      setBusy('hearing');
      try {
        const j = await jfetch('/api/inputs/hear', { method: 'POST', body: JSON.stringify({ audio: await toBase64(audio), mime: audio.type || 'audio/webm', terms }) });
        if (j?.text) { words = `${before.current}${before.current && !/\s$/.test(before.current) ? ' ' : ''}${j.text}`; setText(words); }
      } catch { /* the browser's words stand */ }
      setBusy(false);
    }
    if (words.trim() && words.trim() !== before.current.trim()) read(words);
    else if (!words.trim()) setProblem({ msg: 'I didn’t hear anything. Hold the mic and talk, a little closer.' });
  };
  const on = mic.state === 'listening';
  const down = (e) => {
    if (e.button != null && e.button !== 0) return;
    if (on) { press.current.mode = ''; done(); return; }
    press.current = { at: Date.now(), mode: 'hold' };
    begin();
  };
  const up = () => {
    if (press.current.mode !== 'hold') return;
    if (Date.now() - press.current.at >= HOLD_MS) { press.current.mode = ''; done(); } else press.current.mode = 'tap';
  };
  // A held key outside the panel (Alt) works the same as holding the mic.
  const held = React.useRef(false);
  React.useEffect(() => {
    if (hold && !on && !held.current) { held.current = true; begin(); }
    else if (hold === false && held.current) { held.current = false; done(); }
  }, [hold]); // eslint-disable-line react-hooks/exhaustive-deps

  const finish = (r) => {
    stopSpeaking();
    setAsking(null);
    const seed = wordsSeed(r);
    if (r.kind === 'counts') {
      const room = CV_D.room || {};
      const day = cc?.covers?.days?.[0]?.iso || null;
      const on = day ? (day === ctx.today ? 'tonight' : `for ${dayWords(day, '').split(',')[0]}`) : null;
      seed.covers = coversFor(r.rows, { counts: room.counts || [], menu: room.menu || [], recipes: CV_DS.recipes || {}, prep: cc?.prep || [] })
        .map((c) => ({ ...c, ...coverWords(c, on) }));
      // Said aloud too, when they talked: the one line that matters most (a shortfall first).
      const lead = seed.covers.find((c) => c.tone === 'short') || seed.covers.find((c) => c.tone === 'ok');
      if (talked && lead && canSpeak()) sayAloud(lead.say);
    }
    onReview(seed);
    cv.toast(`Read ${r.rows.length} ${r.rows.length === 1 ? 'line' : 'lines'}. Check the figures before you save.`);
  };
  // The question still to ask: worked out again after every answer, so a later one reads the rows as they are now.
  const nextQ = (a) => questionsFor(a.read, ctx).find((q) => !a.asked.includes(q.id)) || null;
  const answer = (ans) => {
    const q = nextQ(asking);
    if (!q) { finish(asking.read); return; }
    if (ans === null) { step({ ...asking, asked: [...asking.asked, q.id] }); return; }
    const out = applyAnswer(asking.read, q, ans, ctx);
    if (out.again) { setAsking({ ...asking, again: out.again }); return; }
    step({ read: out.read, asked: [...asking.asked, q.id] });
  };
  const step = (a) => { if (nextQ(a)) setAsking({ ...a, again: null }); else finish(a.read); };

  if (asking) {
    const q = nextQ(asking);
    const left = questionsFor(asking.read, ctx).filter((x) => !asking.asked.includes(x.id)).length;
    if (q) return <Ask key={`${q.id}-${asking.again || ''}`} q={q} n={asking.asked.length + 1} of={asking.asked.length + left} again={asking.again || null} talk={talked} onAnswer={answer} onDone={() => finish(asking.read)} onBack={() => { stopSpeaking(); setAsking(null); }} />;
  }

  const ex = SAY_EXAMPLES[kind || kinds[0] || 'days'];
  const bars = [0.55, 0.8, 1, 0.8, 0.55];
  return (
    <div className={s.say}>
      {kinds.length > 1 && (
        <div className={s.sayKinds} role="radiogroup" aria-label="What are you entering?">
          {[null, ...kinds].map((k) => (
            <button key={k ?? 'auto'} type="button" role="radio" aria-checked={kind === k} className={`${s.sayKind} ${kind === k ? s.sayKindOn : ''}`} onClick={() => { setKind(k); if (problem?.ask) setProblem(null); }}>
              {k ? KIND_LABEL[k] : 'Work it out'}
            </button>
          ))}
        </div>
      )}

      {mic.state !== 'off' && (
        <div className={s.sayMicRow}>
          <button type="button" className={`${s.sayMic} ${on ? s.sayMicOn : text ? s.sayMicQuiet : ''}`}
            onPointerDown={down} onPointerUp={up} onPointerCancel={up} onContextMenu={(e) => e.preventDefault()}
            onClick={(e) => { if (e.detail === 0) (on ? done() : begin()); }}
            aria-pressed={on} aria-label={on ? 'Stop and read it' : 'Hold to talk, or tap to start'} disabled={!!busy}>
            {on
              ? <span className={s.sayBars} aria-hidden="true">{bars.map((b, i) => <i key={i} style={{ transform: `scaleY(${0.18 + Math.min(1, mic.level * 1.6) * b * 0.82})` }} />)}</span>
              : <Icon name="Mic" size={28} keep />}
          </button>
          <span className={s.sayMicText} aria-live="polite">
            <b>{busy === 'hearing' ? 'Hearing it…' : busy === 'reading' ? 'Reading it…' : on ? (press.current.mode === 'tap' ? 'Listening. Tap when you’re done.' : 'Listening. Let go when you’re done.') : text ? 'Hold to add more' : 'Hold and talk'}</b>
            <span>{on ? 'Just talk the way you would to a manager.' : `Like: “${ex}”`}</span>
          </span>
        </div>
      )}
      {mic.state === 'off' && (
        <p className={s.blockText}>This browser can’t listen. Type it the way you’d say it, or tap the mic on your phone’s keyboard. Like: “{ex}”</p>
      )}
      {mic.err && <Callout tone="warn" icon="TriangleAlert">{mic.err}</Callout>}

      <LiveRead words={`${text} ${mic.interim}`} kind={kind} ctx={ctx} />

      <label className={s.sayLabel} htmlFor="say-text">{mic.state === 'off' ? 'What to enter' : 'What I heard. Fix any words here.'}</label>
      <textarea id="say-text" className={`input ${s.sayText}`} rows={4} value={text + (mic.interim ? `${text ? ' ' : ''}${mic.interim}` : '')}
        onChange={(e) => { if (!on) setText(e.target.value); }} readOnly={on}
        placeholder={`Type it the way you’d say it. ${ex}`} />

      {problem && <Callout tone={problem.ask ? 'warn' : 'info'} icon="Info">{problem.msg}</Callout>}

      <div className={s.sayFoot}>
        <Button variant={text.trim() && !on ? 'primary' : 'secondary'} disabled={!!busy || !text.trim() || on} onClick={() => read()}>{busy === 'reading' ? 'Reading…' : 'Read it'}</Button>
        {text && !on && <Button variant="ghost" onClick={() => { setText(''); setProblem(null); }}>Clear</Button>}
      </div>
      <p className={s.blockNote}>
        Nothing is saved yet: you’ll see each figure in a table and save it yourself. I only ask when something is missing or far from your usual.
        {' '}{server && ai.hear ? 'Heard by a speech service told your item and supplier names; the recording isn’t kept.' : mic.state !== 'off' ? 'Your browser turns speech into words, which may use its maker’s speech service.' : ''}
        {server && ai.ai ? ' Read with Coversight’s AI, held to the figures you said.' : ''}
      </p>
    </div>
  );
}

/**
 * One question about what was said: answers to tap, or say or type one.
 * When the person talked, the question is read aloud and the mic opens for
 * the answer on its own, so the whole back-and-forth can be hands-free.
 * @param {{ q: any, n: number, of: number, again: string|null, talk: boolean, onAnswer: (a: { id?: string, text?: string }|null) => void, onDone: () => void, onBack: () => void }} p
 */
function Ask({ q, n, of, again, talk, onAnswer, onDone, onBack }) {
  const [reply, setReply] = React.useState('');
  const [live, setLive] = React.useState('');
  const [on, setOn] = React.useState(false);
  const [err, setErr] = React.useState(/** @type {string|null} */ (null));
  const [aloud, setAloud] = React.useState(talk && canSpeak());
  const stop = React.useRef(/** @type {null|(() => void)} */ (null));
  const sent = React.useRef(false);
  const send = (a) => { if (sent.current) return; sent.current = true; stop.current?.(); stopSpeaking(); onAnswer(a); };
  const hear = () => {
    setErr(null); setLive('');
    const s = listenOnce({
      onLive: setLive,
      onError: setErr,
      onDone: (words) => { setOn(false); stop.current = null; setLive(''); if (words) { setReply(words); send({ text: words }); } },
    });
    if (s) { stop.current = s; setOn(true); }
  };
  // Read the question aloud (and anything to try again), then listen for the answer.
  React.useEffect(() => {
    if (!aloud) return undefined;
    const quiet = sayAloud(`${again ? `${again} ` : ''}${questionWords(q)}`, () => { if (canListen() && !sent.current) hear(); });
    return () => { quiet(); stop.current?.(); };
  }, [aloud]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => () => { stop.current?.(); }, []);

  const inputMode = q.free === 'number' ? 'decimal' : 'text';
  return (
    <div className={s.say}>
      <div className={s.askTop}>
        <span className={s.askCount}>Question {n} of {of}</span>
        {canSpeak() && (
          <button type="button" className={s.askAloud} aria-pressed={aloud} onClick={() => { if (aloud) { stopSpeaking(); stop.current?.(); setOn(false); } setAloud(!aloud); }}>
            {aloud ? 'Talking: on' : 'Talking: off'}
          </button>
        )}
      </div>
      <p className={s.askQ} aria-live="polite">{q.text}</p>
      {q.hint && <p className={s.blockNote}>{q.hint}</p>}
      {again && <Callout tone="warn" icon="Info">{again}</Callout>}
      {q.answers.length > 0 && (
        <div className={s.sayKinds} role="group" aria-label={q.text}>
          {q.answers.map((a) => <button key={a.id} type="button" className={s.sayKind} onClick={() => send({ id: a.id })}>{a.label}</button>)}
        </div>
      )}
      {q.free && (
        <form className={s.askReply} onSubmit={(e) => { e.preventDefault(); if (reply.trim()) send({ text: reply }); }}>
          <label className={s.sayLabel} htmlFor="say-reply">{q.answers.length ? 'Or say or type it' : 'Say or type it'}</label>
          <div className={s.askRow}>
            <input id="say-reply" className="input" inputMode={inputMode} autoComplete="off" value={on ? live : reply} readOnly={on}
              onChange={(e) => setReply(e.target.value)} placeholder={q.free === 'number' ? 'Like 1,240' : q.free === 'day' ? 'Like yesterday, or Dec 7' : ''} />
            {canListen() && (
              <button type="button" className={`${s.askMic} ${on ? s.sayMicOn : ''}`} aria-pressed={on} aria-label={on ? 'Stop listening' : 'Say the answer'} onClick={() => (on ? stop.current?.() : hear())}>
                <Icon name={on ? 'Square' : 'Mic'} size={20} keep />
              </button>
            )}
          </div>
          {err && <Callout tone="warn" icon="TriangleAlert">{err}</Callout>}
          <div className={s.sayFoot}>
            <Button type="submit" variant={reply.trim() && !on ? 'primary' : 'secondary'} disabled={!reply.trim() || on}>Next</Button>
            <Button variant="ghost" onClick={() => send(null)}>Skip</Button>
          </div>
        </form>
      )}
      {!q.free && (
        <div className={s.sayFoot}>
          {canListen() && (
            <button type="button" className={`${s.askMic} ${on ? s.sayMicOn : ''}`} aria-pressed={on} aria-label={on ? 'Stop listening' : 'Say the answer'} onClick={() => (on ? stop.current?.() : hear())}>
              <Icon name={on ? 'Square' : 'Mic'} size={20} keep />
            </button>
          )}
          <Button variant="ghost" onClick={() => send(null)}>Skip</Button>
        </div>
      )}
      {!q.free && on && <p className={s.blockNote} aria-live="polite">Listening… {live}</p>}
      {!q.free && err && <Callout tone="warn" icon="TriangleAlert">{err}</Callout>}
      <p className={s.blockNote}>
        <button type="button" className={s.doubtLink} onClick={onDone}>Skip the questions and check the table</button>
        {' · '}
        <button type="button" className={s.doubtLink} onClick={onBack}>Back to what I said</button>
      </p>
    </div>
  );
}
