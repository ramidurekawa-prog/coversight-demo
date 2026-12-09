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

/** The browser's speech-to-text, if it has one. */
const Recognition = () => (typeof window === 'undefined' ? null : window.SpeechRecognition || window.webkitSpeechRecognition || null);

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
    r.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') setErr('The microphone is blocked for this site. Allow it in the browser’s address bar, or type below.');
      else if (e.error === 'no-speech') setErr('I didn’t hear anything. Press the mic and try again, a little closer.');
      else if (e.error === 'network') setErr('Listening needs an internet connection in this browser. Type below instead.');
      else if (e.error !== 'aborted') setErr('Listening stopped. Press the mic to carry on, or type below.');
    };
    r.onend = () => { setState((x) => (x === 'off' ? x : 'idle')); setInterim(''); rec.current = null; };
    rec.current = r;
    try { r.start(); setState('listening'); } catch { setErr('Couldn’t start listening. Type below instead.'); }
  };
  const stop = () => { try { rec.current?.stop(); } catch { /* already stopped */ } };
  return { state, interim, err, start, stop };
}

/**
 * The Say it panel body.
 * @param {{ server: boolean, onReview: (seed: any) => void }} p
 */
export function SayIt({ server, onReview }) {
  const cv = useCv();
  const [text, setText] = React.useState('');
  const [kind, setKind] = React.useState(/** @type {string|null} */ (null));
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
    onReview(wordsSeed(r));
    cv.toast(`Read ${r.rows.length} ${r.rows.length === 1 ? 'line' : 'lines'}. Check the figures before you save.`);
  };

  const on = listen.state === 'listening';
  const ex = SAY_EXAMPLES[kind || 'days'];
  return (
    <div className={s.say}>
      <div className={s.sayKinds} role="radiogroup" aria-label="What are you entering?">
        {[null, ...SPOKEN_KINDS].map((k) => (
          <button key={k ?? 'auto'} type="button" role="radio" aria-checked={kind === k} className={`${s.sayKind} ${kind === k ? s.sayKindOn : ''}`} onClick={() => { setKind(k); if (problem?.ask) setProblem(null); }}>
            {k ? KIND_LABEL[k] : 'Work it out'}
          </button>
        ))}
      </div>

      {listen.state !== 'off' && (
        <div className={s.sayMicRow}>
          <button type="button" className={`${s.sayMic} ${on ? s.sayMicOn : text ? s.sayMicQuiet : ''}`} onClick={on ? listen.stop : listen.start} aria-pressed={on} aria-label={on ? 'Stop listening' : 'Start listening'}>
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
