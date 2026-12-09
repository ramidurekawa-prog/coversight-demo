'use client';

/* Talking and listening, shared by Say it and Sous. The browser's own
 * speech-to-text (Chrome, Edge, Safari) and its voice; where either is
 * missing, every caller falls back to typing and reading. Nothing here is
 * stored or sent anywhere by Coversight. */

/** The browser's speech-to-text, if it has one. */
export const Recognition = () => (typeof window === 'undefined' ? null : window.SpeechRecognition || window.webkitSpeechRecognition || null);
export const canListen = () => !!Recognition();
export const canSpeak = () => typeof window !== 'undefined' && 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function';

/** What a listening error means, in plain words. */
export function listenError(code) {
  if (code === 'not-allowed' || code === 'service-not-allowed') return 'The microphone is blocked for this site. Allow it in the browser’s address bar, or type instead.';
  if (code === 'no-speech') return 'I didn’t hear anything. Press the mic and try again, a little closer.';
  if (code === 'network') return 'Listening needs an internet connection in this browser. Type instead.';
  if (code === 'aborted') return null;
  return 'Listening stopped. Press the mic to carry on, or type instead.';
}

/**
 * Say something aloud. Calls `onEnd` when it has finished (or at once when
 * the browser can't speak). Returns a stop function.
 * @param {string} text
 * @param {() => void} [onEnd]
 */
export function sayAloud(text, onEnd) {
  if (!canSpeak() || !String(text || '').trim()) { onEnd?.(); return () => {}; }
  let done = false;
  const finish = () => { if (!done) { done = true; onEnd?.(); } };
  try {
    window.speechSynthesis.cancel();
    const u = new window.SpeechSynthesisUtterance(String(text).replace(/[“”]/g, '"'));
    u.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
    u.rate = 1.05;
    u.onend = finish;
    u.onerror = finish;
    window.speechSynthesis.speak(u);
  } catch { finish(); }
  return () => { done = true; try { window.speechSynthesis.cancel(); } catch { /* nothing playing */ } };
}

export const stopSpeaking = () => { if (canSpeak()) try { window.speechSynthesis.cancel(); } catch { /* nothing playing */ } };

/**
 * Listen for one reply: the words heard so far go to `onLive`, the whole
 * reply to `onDone` once the person stops talking (an empty string when
 * nothing was heard). Returns a stop function, or null when the browser
 * can't listen.
 * @param {{ onLive?: (s: string) => void, onDone: (s: string) => void, onError?: (msg: string) => void }} cb
 */
export function listenOnce({ onLive, onDone, onError }) {
  const R = Recognition();
  if (!R) return null;
  const r = new R();
  r.continuous = false;
  r.interimResults = true;
  r.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
  let heard = '';
  r.onresult = (e) => {
    let fin = '', live = '';
    for (let i = 0; i < e.results.length; i++) {
      if (e.results[i].isFinal) fin += e.results[i][0].transcript; else live += e.results[i][0].transcript;
    }
    heard = fin;
    onLive?.(`${fin}${fin && live ? ' ' : ''}${live}`.trim());
  };
  r.onerror = (e) => { const m = listenError(e.error); if (m && e.error !== 'no-speech') onError?.(m); };
  r.onend = () => onDone(heard.trim());
  try { r.start(); } catch { onError?.('Couldn’t start listening. Type instead.'); return null; }
  return () => { try { r.stop(); } catch { /* already stopped */ } };
}
