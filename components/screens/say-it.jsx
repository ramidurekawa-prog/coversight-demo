'use client';

/* Say it: talk, and the figures land in the review table. The browser's own
 * speech-to-text listens (Chrome, Edge, Safari); where it can't, the same box
 * takes typing, or the mic on a phone's keyboard. What was said is read into
 * rows (lib/data/speak.js, and with the server's AI key, Claude too, held to
 * the figures said) and opened in the Data page's review, where every figure
 * read with doubt is marked and nothing is saved until the person saves. */

import * as React from 'react';

import { Button, Icon } from '../kit';
import { CV_D, CV_DS, Callout, useCv } from './core';
import { readSpoken, SAY_EXAMPLES, SPOKEN_KINDS } from '../../lib/data/speak';
import { applyAnswer, questionsFor, questionWords } from '../../lib/data/speak-ask';
import { canListen, canSpeak, listenError, listenOnce, Recognition, sayAloud, stopSpeaking } from './voice';
import { roomNow } from '../../lib/data/room-clock';
import { jfetch } from './pages/inputs-data';
import s from './pages/inputs.module.css';

const KIND_LABEL = { days: 'Sales and labor', invoices: 'Invoice', counts: 'Count', waste: 'Waste' };

/** The room's own names, so "salmon" reads as the item already on its list. */
export function knownNames() {
  const room = CV_DS.rooms[CV_D.id];
  return {
    items: [...new Set((room?.counts || []).map((c) => c.label || c.item).filter(Boolean))],
    invoiceItems: [...new Set((room?.invoices || []).map((x) => x.item).filter(Boolean))],
    vendors: [...new Set((room?.invoices || []).map((x) => x.vendor).filter(Boolean))],
  };
}

/**
 * Read loose words into rows: the server (with its AI when it has a key),
 * else, or when it doesn't answer, the built-in reader on this device.
 * @returns {Promise<{ kind: string|null, rows: any[], unsure: any[], unused: string[], heard: string, engine: string }>}
 */
export async function readWords({ server, text, kind = null }) {
  const today = roomNow(CV_D.room).date;
  const known = knownNames();
  const words = String(text || '').trim().slice(0, 4000);
  if (server) {
    try { return await jfetch('/api/inputs/speak', { method: 'POST', body: JSON.stringify({ text: words, kind, today, known }) }); } catch { /* the built-in reader below */ }
  }
  return { ...readSpoken(words, { kind, today, known }), engine: 'rules' };
}

/** The review's seed for rows read from words. */
export const wordsSeed = (r, via = 'voice') => ({ kind: r.kind, rows: r.rows, unsure: r.unsure, unused: r.unused, heard: r.heard, engine: r.engine, source: via === 'paste' ? 'your paste' : 'what you said', via, id: `${via}-${Date.now()}` });

/**
 * Listen with the browser's speech-to-text: final words are added to the
 * text, the words still being heard show as they come. Stops on its own
 * after a pause in some browsers; pressing the mic again carries on.
 */
function useListen(onWords) {
  const [state, setState] = React.useState(/** @type {'idle'|'listening'|'off'} */ ('idle'));
  const [interim, setInterim] = React.useState('');
  const [err, setErr] = React.useState(/** @type {string|null} */ (null));
  const rec = React.useRef(/** @type {any} */ (null));
  const cb = React.useRef(onWords);
  cb.current = onWords;
  React.useEffect(() => { if (!Recognition()) setState('off'); return () => { try { rec.current?.abort(); } catch { /* already stopped */ } }; }, []);
  const start = () => {
    const R = Recognition();
    if (!R) { setState('off'); return; }
    setErr(null);
    const r = new R();
    r.continuous = true;
    r.interimResults = true;
    r.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
    r.onresult = (e) => {
      let live = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) cb.current(res[0].transcript); else live += res[0].transcript;
      }
      setInterim(live);
    };
    r.onerror = (e) => { const m = listenError(e.error); if (m) setErr(m); };
    r.onend = () => { setState((x) => (x === 'off' ? x : 'idle')); setInterim(''); rec.current = null; };
    rec.current = r;
    try { r.start(); setState('listening'); } catch { setErr('Couldn’t start listening. Type below instead.'); }
  };
  const stop = () => { try { rec.current?.stop(); } catch { /* already stopped */ } };
  return { state, interim, err, start, stop };
}

/**
 * The Say it panel body: words in, then a few questions about anything
 * missing or unclear, then the review table.
 * @param {{ server: boolean, onReview: (seed: any) => void, kinds?: string[], start?: string|null }} p
 *   kinds: the kinds this page takes (all four by default); start: the one picked to begin with.
 */
export function SayIt({ server, onReview, kinds = SPOKEN_KINDS, start = null }) {
  const cv = useCv();
  const [text, setText] = React.useState('');
  const [kind, setKind] = React.useState(/** @type {string|null} */ (start));
  const [asking, setAsking] = React.useState(/** @type {null|{ read: any, asked: string[], again?: string|null }} */ (null));
  const [talked, setTalked] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState(/** @type {null|{ msg: string, ask?: boolean }} */ (null));
  const [ai, setAi] = React.useState(false);
  const box = React.useRef(null);
  const listen = useListen((words) => setText((t) => `${t}${t && !/\s$/.test(t) ? ' ' : ''}${words.trim()}`));
  React.useEffect(() => {
    if (!server) return;
    jfetch('/api/inputs/speak').then((j) => setAi(!!j.ai)).catch(() => setAi(false));
  }, [server]);


  const read = async () => {
    listen.stop();
    const words = text.trim();
    if (!words) { setProblem({ msg: 'Say or type the figures first.' }); return; }
    setBusy(true); setProblem(null);
    const r = await readWords({ server, text: words, kind });
    setBusy(false);
    if (!r.kind) { setProblem({ msg: 'Which is it? Pick one above and press Read it again.', ask: true }); return; }
    if (!r.rows.length) { setProblem({ msg: `I didn’t catch any figures for ${KIND_LABEL[r.kind].toLowerCase()}. Try something like: “${SAY_EXAMPLES[r.kind]}”` }); setKind(r.kind); return; }
    if (!kinds.includes(r.kind)) { setProblem({ msg: `That sounds like ${KIND_LABEL[r.kind].toLowerCase()}, which isn’t entered here. Pick one above, or enter it on the Data page.`, ask: true }); return; }
    if (questionsFor(r, ctx()).length) { setAsking({ read: r, asked: [] }); return; }
    finish(r);
  };
  const ctx = () => ({ today: roomNow(CV_D.room).date, known: knownNames() });
  const finish = (r) => {
    stopSpeaking();
    setAsking(null);
    onReview(wordsSeed(r));
    cv.toast(`Read ${r.rows.length} ${r.rows.length === 1 ? 'line' : 'lines'}. Check the figures before you save.`);
  };
  // The question still to ask: worked out again after every answer, so a later one reads the rows as they are now.
  const nextQ = (a) => questionsFor(a.read, ctx()).find((q) => !a.asked.includes(q.id)) || null;
  const answer = (ans) => {
    const q = nextQ(asking);
    if (!q) { finish(asking.read); return; }
    if (ans === null) { step({ ...asking, asked: [...asking.asked, q.id] }); return; }
    const out = applyAnswer(asking.read, q, ans, ctx());
    if (out.again) { setAsking({ ...asking, again: out.again }); return; }
    step({ read: out.read, asked: [...asking.asked, q.id] });
  };
  const step = (a) => { if (nextQ(a)) setAsking({ ...a, again: null }); else finish(a.read); };

  if (asking) {
    const q = nextQ(asking);
    const left = questionsFor(asking.read, ctx()).filter((x) => !asking.asked.includes(x.id)).length;
    if (q) return <Ask key={`${q.id}-${asking.again || ''}`} q={q} n={asking.asked.length + 1} of={asking.asked.length + left} again={asking.again || null} talk={talked} onAnswer={answer} onDone={() => finish(asking.read)} onBack={() => { stopSpeaking(); setAsking(null); }} />;
  }

  const on = listen.state === 'listening';
  const ex = SAY_EXAMPLES[kind || kinds[0] || 'days'];
  return (
    <div className={s.say}>
      <div className={s.sayKinds} role="radiogroup" aria-label="What are you entering?">
        {[...(kinds.length > 1 ? [null] : []), ...kinds].map((k) => (
          <button key={k ?? 'auto'} type="button" role="radio" aria-checked={kind === k} className={`${s.sayKind} ${kind === k ? s.sayKindOn : ''}`} onClick={() => { setKind(k); if (problem?.ask) setProblem(null); }}>
            {k ? KIND_LABEL[k] : 'Work it out'}
          </button>
        ))}
      </div>

      {listen.state !== 'off' && (
        <div className={s.sayMicRow}>
          <button type="button" className={`${s.sayMic} ${on ? s.sayMicOn : text ? s.sayMicQuiet : ''}`} onClick={on ? listen.stop : () => { setTalked(true); listen.start(); }} aria-pressed={on} aria-label={on ? 'Stop listening' : 'Start listening'}>
            <Icon name={on ? 'Square' : 'Mic'} size={28} keep />
          </button>
          <span className={s.sayMicText} aria-live="polite">
            <b>{on ? 'Listening… say the figures' : text ? 'Press to add more' : 'Press and talk'}</b>
            <span>{on ? 'Press again when you’re done.' : `Like: “${ex}”`}</span>
          </span>
        </div>
      )}
      {listen.state === 'off' && (
        <p className={s.blockText}>This browser can’t listen. Type it the way you’d say it, or tap the mic on your phone’s keyboard. Like: “{ex}”</p>
      )}
      {listen.err && <Callout tone="warn" icon="TriangleAlert">{listen.err}</Callout>}

      <label className={s.sayLabel} htmlFor="say-text">{listen.state === 'off' ? 'What to enter' : 'What I heard. Fix any words here.'}</label>
      <textarea id="say-text" ref={box} className={`input ${s.sayText}`} rows={5} value={text + (listen.interim ? `${text ? ' ' : ''}${listen.interim}` : '')}
        onChange={(e) => { if (!on) setText(e.target.value); }} readOnly={on}
        placeholder={`Type it the way you’d say it. ${ex}`} />

      {problem && <Callout tone={problem.ask ? 'warn' : 'info'} icon="Info">{problem.msg}</Callout>}

      <div className={s.sayFoot}>
        <Button icon="ScanText" variant={text.trim() && !on ? 'primary' : 'secondary'} disabled={busy || !text.trim()} onClick={read}>{busy ? 'Reading…' : 'Read it'}</Button>
        {text && !on && <Button variant="ghost" onClick={() => { setText(''); setProblem(null); }}>Clear</Button>}
      </div>
      <p className={s.blockNote}>
        Nothing is saved yet: you’ll see each figure in a table, with any I wasn’t sure of marked, and save it yourself.
        {' '}{server && ai ? 'Read with Coversight’s AI, held to the figures you said.' : 'Read on this device.'}
        {listen.state !== 'off' ? ' Your browser turns speech into words, which may use its maker’s speech service.' : ''}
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
