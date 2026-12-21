'use client';

import * as React from 'react';
import { createPortal } from 'react-dom';

import { agentAnswer, agentFor, agentRead, agentTeam } from '../lib/ai/agents';
import { orderMoves } from '../lib/ai/room-moves';
import { learningFacts, sizesFor } from '../lib/ai/learning';
import { editStats } from '../lib/ai/edits';
import { answerToken, ASIDE_WHY } from '../lib/ai/signals';
import { addLines, SHOWN_HELD } from '../lib/ai/lines';
import { agentRecord, noticedSig, sousBoard, sousMoves, sousRemember } from '../lib/ai/moves';
import { asNote, favoriteTopic, learnAsk, notesFor, rankMoves, rankQuestions, sousLearned } from '../lib/ai/learn';
import { testReads, withMise } from '../lib/ai/mise';
import { lineCheck } from '../lib/ai/playbook';
import { SOUS, firstSentence, sousBrief, sousCites, sousFacts, sousNoticed, sousRelevant, sousRole, sousSuggest, sousToday } from '../lib/ai/sous';
import { money } from '../lib/data/model';
import { can, pageVoice } from '../lib/auth/roles';
import { groupFetch } from '../lib/client/backend.js';
import { CV_PAGES, navRoleFor } from '../lib/pages';
import { ME, engine, useEngine, useSaved } from './engine';
import { Button, Icon } from './kit';
import { Claim, CV_D, CV_DS, CV_GROUP, CV_LOCS, CV_NOW, useCv } from './screens/core';
import { MiseBrief, MiseLine, MiseTest, roomBook, useNetwork } from './mise';
import { TalkLaneTicket, TalkTicket, talkTapMove, useTalk } from './talk';
import { useDialogFocus } from './dialog';
import { canListen, canSpeak, listenOnce, sayAloud, stopSpeaking } from './screens/voice';
import { route } from '../lib/ai/converse';
import { HELP_ASK, readCommand } from '../lib/ai/commands';
import { cleanLayout } from '../lib/data/page/home-layout';
import { canArrange } from '../lib/data/page/parts';
import { drawnParts } from './screens/page-parts';
import { MAX_METRICS, METRICS, presetFor, useLayout } from './screens/pages/today.layout';
import { knownNames } from './screens/say-it';
import { useRole } from './screens/states';
import { roomNow } from '../lib/data/room-clock';
import { cvApproval } from './screens/core';
import './sous.css';

/** Why a suggestion is set aside, one tap each (lib/ai/signals.js ASIDE_WHY). "Not now" and "Already doing it" are not a no. */
const PASS_WHY = [['later', 'Not now'], ['doing', 'Already doing it'], ['cant', 'Can’t do it here'], ['numbers', 'Numbers look off'], ['not_us', 'Not for us']];
const PASS_SAYS = {
  later: 'Okay. It stays on the list for later.',
  doing: 'Good. Thanks for telling me.',
  cant: 'Noted. I will offer this kind of thing less.',
  numbers: 'Noted. Tell me what looked off, or check the data behind it on the Data page.',
  not_us: 'Noted. I will offer this kind of thing less.',
};

/* Sous, the AI teammate. Every page has its own Sous agent (lib/ai/agents.js):
 * a named specialist that sits at the top of its page with the one move it
 * recommends there, what that is worth, and the way to do it. It speaks up
 * when something is new and shrinks to a line when nothing is. Opening it
 * shows the move, why, how its area connects to the others, and answers
 * questions in a sentence with the records behind a click.
 *
 * Everything comes from lib/ai (the same pure code the server runs), so it
 * works at once and with no backend. Signed in, /api/sous replaces the brief
 * and the answers with what the AI engine wrote (when it is on); if that call
 * fails, what is already on screen stays. An agent never acts by itself:
 * every move ends at the person's approval or a draft they send. */

/* What Sous works out for a room is the same on every page (only the page's own
 * agent line differs), and it takes a while, so it is kept for the last few
 * versions of the room's data instead of being worked out on every page. */
const SOUS_CACHE = [];
function cachedSous(deps, make) {
  const hit = SOUS_CACHE.find((c) => c.deps.length === deps.length && c.deps.every((d, i) => d === deps[i]));
  if (hit) return hit.value;
  const value = make();
  SOUS_CACHE.unshift({ deps, value });
  SOUS_CACHE.length = Math.min(SOUS_CACHE.length, 6);
  return value;
}
/* The room's saved decisions as one thing to compare: the same object comes back until something Sous
 * reads has changed. A tap that is only "shown" or "opened" ('brain.signals') changes no order and no
 * fact, so it never makes Sous think again; an answer (approved, set aside, edited) does, every time:
 * the token is the newest answer itself (answerToken), so it still changes when the log is full and
 * an old answer falls off the end as a new one goes on. */
let SAVED_KEY = { room: '', view: /** @type {Record<string, any>} */ ({}), token: {} };
function savedToken(roomId, saved) {
  const view = { ...(saved || {}), 'brain.signals': answerToken(saved?.['brain.signals']) };
  const a = Object.keys(view), b = Object.keys(SAVED_KEY.view);
  if (SAVED_KEY.room !== roomId || a.length !== b.length || a.some((k) => view[k] !== SAVED_KEY.view[k])) SAVED_KEY = { room: roomId, view, token: {} };
  return SAVED_KEY.token;
}
function sousDeps(eng, role, network = null) {
  const mem = eng.actions?.[CV_D.id]?.sous;
  return [role, CV_D, mem, eng.version, eng.room, savedToken(CV_D.id, eng.actions?.[CV_D.id]), eng.windows, eng.tasks, eng.mode, eng.org, network];
}

/** The restaurant's own day for a tap: this device's local date, so a dinner service that crosses midnight UTC is one day. */
const localDay = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
/* Calls that were only shown, by room, waiting to be written with the next thing the person does.
 * Looking at a screen decides nothing, so it never causes a save on its own. */
const SHOWN = new Map();

/**
 * Record a tap on a move ('brain.signals', lib/ai/signals.js): shown, opened, approved or set aside.
 *  - 'shown' is held in this browser and written together with the person's next tap (opened,
 *    approved, set aside), so a page that is merely displayed saves nothing.
 *  - 'opened' is pressing the button that opens the sheet, the draft or the screen.
 *  - 'approved' is recorded only where the person commits: the approval sheet's confirm, or
 *    taking the draft to send. Opening something is never an approval.
 * Nothing is saved when the log would not change (the same call opened twice in a day).
 * The log is the room's work (it orders the room's moves for everyone), so a role that cannot write it
 * (the accountant) taps nothing: the server would refuse the save. Conversations pass their taps through here too.
 */
function useTap() {
  const [, setLog] = useSaved('brain.signals', []);
  const [, setExplore] = useSaved('brain.explore', []);
  const save = React.useRef(setLog);
  save.current = setLog;
  const saveExplore = React.useRef(setExplore);
  saveExplore.current = setExplore;
  return React.useCallback((m, act, why) => {
    if (!m?.id || !m.topic) return;
    const at = engine.get();
    if (at.mode === 'server' && !can(at.viewer?.role, 'room.write')) return;
    const room = CV_D.id;
    // A second choice offered beside the lead (lib/ai/explore.js): ids and a day only. The offer itself is logged the
    // first time the lead is shown (once a day, no audit row), so an offer nobody answered is still in the log; the
    // answer is written with the person's own act: taking the lead (or setting it aside) passes on the second choice,
    // opening or taking the second choice takes it.
    const lead = m.explore?.alt ? { id: m.id, alt: m.explore.alt, day: m.explore.day } : m.exploreOf ? { id: m.exploreOf, alt: m.id, day: localDay() } : null;
    const answer = !lead || act === 'shown' ? null : m.explore ? (act === 'approved' || act === 'aside' ? 'passed' : null) : (act === 'approved' || act === 'opened' ? 'taken' : null);
    // Sent as lines (lib/ai/lines.js), like the taps: added to the log as it is stored, so an offer or an answer is never
    // refused because a colleague's screen logged the same day's offer first, and never writes over theirs.
    const explore = (lines) => {
      const cur = engine.saved('brain.explore');
      const log = Array.isArray(cur) ? cur : [];
      if (addLines('brain.explore', log, lines) !== log) saveExplore.current((xs) => addLines('brain.explore', xs, lines), '', { quiet: true, add: lines });
    };
    if (lead && act !== 'shown') explore([answer, 'offered'].filter(Boolean).map((a) => ({ ...lead, act: a, now: Date.now() })));
    const tap = { id: String(m.id).slice(0, 120), topic: m.topic, title: m.title, ...(m.moveKind ? { kind: m.moveKind } : {}), act, day: localDay(), src: m.loop ? 'loop' : m.source, ...(act === 'aside' && ASIDE_WHY.includes(why) ? { why } : {}) };
    if (act === 'shown') {
      if (m.explore?.alt) explore([{ id: String(m.id), alt: String(m.explore.alt), day: m.explore.day, act: 'offered', now: Date.now() }]);
      const held = SHOWN.get(room) || [];
      if (!held.some((h) => h.tap.id === tap.id && h.tap.day === tap.day)) SHOWN.set(room, [...held, { tap, now: Date.now() }].slice(-SHOWN_HELD));
      return;
    }
    const held = SHOWN.get(room) || [];
    // The taps as lines (lib/ai/lines.js): the server adds them to the log as it is stored, so a tap is never refused
    // because the log moved (a conversation's own tap, a colleague's) and never writes over one.
    const lines = [...held.map((h) => ({ tap: h.tap, now: h.now })), { tap, now: Date.now() }];
    const apply = (xs) => addLines('brain.signals', xs, lines);
    const cur = engine.saved('brain.signals');
    const log = Array.isArray(cur) ? cur : [];
    if (apply(log) === log) return;
    SHOWN.delete(room);
    // Opening a ticket is logged by the screen: if a colleague's tap landed first, theirs stands and nothing is said (engine.js `quiet`).
    save.current(apply, act === 'opened' ? '' : `Sous: ${act === 'aside' ? 'set aside' : 'approved'}: ${m.title}`, { quiet: act === 'opened', add: lines });
  }, []);
}

/** Everything Sous reads for the room in view, from this browser's copy of the data. */
function useLocalSous(role, page) {
  const eng = useEngine();
  const mem = eng.actions?.[CV_D.id]?.sous;
  // What restaurants like this one in other groups learned (signed-in groups only).
  const network = useNetwork(eng, CV_D.id);
  const deps = sousDeps(eng, role, network);
  const base = React.useMemo(() => cachedSous(deps, () => {
    const saved = eng.actions?.[CV_D.id] || {};
    const today = sousToday(CV_D, { stored: saved.queue || null, dismissed: saved.findings || {}, windows: eng.windows || [], tasks: eng.tasks || [] });
    const memory = sousRemember(sousNoticed(CV_D), mem || {});
    const noticed = memory.active;
    // What the room has taught Sous: its notebook, and which kinds of change have worked or been set aside.
    const notes = saved['sous.notes'] || [];
    const learned = sousLearned(CV_D, { mem: mem || {}, acts: saved['sous.learn'] || [] });
    // The day loop: last night, today's plan and every decision still open, read by Day Captain, Floor Captain and Data Steward.
    const day = { tasks: (eng.tasks || []).filter((t) => t.roomId === CV_D.id), assigned: today.view?.assigned || {}, open: today.open, fences: saved.fences ?? null, credits: saved['receiving.credits'] ?? null };
    // What the person's own taps and the room's call log have taught it (lib/ai/brain.js); never pooled.
    const signals = saved['brain.signals'] || [];
    const calls = saved['sous.calls'] || [];
    // Mise, the restaurant's brain: the casebook behind every move, so each one carries its how, its record and what went wrong last time.
    const own = !!(eng.mode === 'server' && eng.org && !eng.org.sample);
    const book = roomBook(CV_D, { own, windows: eng.windows, group: CV_GROUP, today: CV_NOW.iso, levels: saved.autonomy, network });
    // A real group's tests teach the order (lib/ai/learning.js); the sample's typed history never does.
    const wins = own ? eng.windows || [] : null;
    const seedNow = CV_DS.now?.iso || CV_NOW.iso;
    const asOf = own ? today.today : seedNow;
    // One order everywhere (lib/ai/room-moves.js orderMoves does the same on the server): the room's record, then the brain, then the room's notes.
    const ranked = orderMoves(rankMoves(sousMoves(CV_D, { noticed, card: today.card, role, quietIds: memory.quietIds, day }), learned), CV_D, saved, { windows: wins, today: today.today });
    const rooms = Object.fromEntries((CV_GROUP?.rows || []).map((r) => [r.id, r.name]));
    const learning = learningFacts(CV_D, saved, { windows: wins, asOf, rooms, tasks: day.tasks, moves: ranked, seedNow, own });
    // How big each kind of change has been here (lib/ai/effects.js), shown on each brief: a real group's tests only.
    const sizes = sizesFor(CV_D, wins, { rooms, asOf, tasks: day.tasks });
    const moves = withMise(CV_D, ranked, book, { edits: editStats(saved['brain.edits']), sizes, today: asOf, seedNow, own, running: saved['brain.switchback'] || [] });
    const facts = sousFacts(CV_D, { role, windows: eng.windows || [], card: today.card, open: today.open, noticed, group: CV_GROUP, notes, learned, day, network, signals, calls, learning });
    const brief = sousBrief(CV_D, { role, facts, noticed, card: today.card, open: today.open });
    return { tests: testReads(CV_D, book), facts, brief, noticed, memory, moves, day, notes, learned, record: agentRecord(CV_D), suggest: sousSuggest(facts, role) };
    // eng.version changes whenever the room or its data does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), deps);
  const me = eng.actions?.[ME]?.['sous.me'];
  return React.useMemo(
    () => ({ ...base, me: me || { asked: {} }, agent: agentRead(page, base.facts, base.noticed, { role, moves: base.moves }) }),
    [base, me, page, role],
  );
}

/** How many things Sous has noticed in the room in view and the person hasn't answered, for the top-bar button. */
export function useSousCount() {
  const eng = useEngine();
  const mem = eng.actions?.[CV_D.id]?.sous;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return React.useMemo(() => sousRemember(sousNoticed(CV_D), mem || {}).active.filter((n) => n.tone === 'warn').length, [mem, eng.version, eng.room]);
}

/** The top-bar way in: all of Sous, from any page. */
export function SousButton({ onClick }) {
  const n = useSousCount();
  return (
    <button type="button" className="cv-sous-btn" onClick={onClick} aria-label={`${SOUS.name}, your AI teammate${n ? `. It noticed ${n} thing${n === 1 ? '' : 's'}` : ''}`} title={`${SOUS.name}, your AI teammate (press /)`}>
      <Icon name="MessageSquare" size={16} />
      <span className="cv-sous-btn-l">{SOUS.name}</span>
      {n > 0 && <span className="cv-sous-btn-n" aria-hidden="true">{n}</span>}
    </button>
  );
}

const TONE_ICON = { warn: 'TriangleAlert', good: 'BadgeCheck', info: 'Info' };
const ACT = { email: { cta: 'Draft the email', icon: 'Mail' }, approve: { cta: 'Review and approve', icon: 'Check' }, check: { cta: 'See the fix', icon: 'Wrench' } };
/** What the button for a move says. */
const ctaFor = (move) => ACT[move.act.kind]?.cta || `Open ${(CV_PAGES[move.act.page === 'finding' ? 'plan' : move.act.page]?.title || 'it').replace(/^The /, 'the ')}`;

/** The figure a move is worth, big, with how sure it is. */
/** A move's unit, short enough for the one-line strip: "$150/wk", never a bare "$150" (teardown P3-10). */
function shortUnit(unit) {
  const u = String(unit || '');
  if (/week|\/wk/.test(u)) return '/wk';
  if (/month|\/mo/.test(u)) return '/mo';
  if (/tonight/.test(u)) return ' tonight';
  return '';
}

function Stake({ move, size = '' }) {
  if (!move?.value) return null;
  return (
    <span className={`cv-stake ${size}`}>
      <b>{/tonight/.test(move.unit || '') ? String(move.value).replace(/ tonight$/, '') : move.value}</b>
      <span className="u">{move.unit}</span>
      {move.claim && <Claim k={move.claim} />}
    </span>
  );
}

/**
 * The page's own agent, at the top of its page. New since the person last
 * looked: full size, with the move, its stake and the way to do it. Already
 * seen: one slim line. The page keeps its one filled button; the agent's are
 * outlined.
 */
export function PageAgent(props) {
  const eng = useEngine();
  const role = sousRole(eng.mode === 'server' ? eng.viewer?.role : props.role || 'owner');
  const deps = sousDeps(eng, role, useNetwork(eng, CV_D.id));
  const known = SOUS_CACHE.some((c) => c.deps.every((d, i) => d === deps[i]));
  const [ready, setReady] = React.useState(known);
  React.useEffect(() => {
    if (ready) return undefined;
    // Paint the page first; the agent's line fills in a moment later.
    const raf = requestAnimationFrame(() => setTimeout(() => setReady(true), 0));
    return () => cancelAnimationFrame(raf);
  }, [ready]);
  if (!ready) return <div className={`cv-agent-wrap${AFTER_HEADLINE.has(props.page) ? ' cv-agent-defer' : ''}`} aria-hidden="true"><div className="cv-agent cv-agent-wait"><span className="cv-skel" /><span className="cv-skel" /></div></div>;
  return <PageAgentLine {...props} />;
}

/**
 * Pages that open on their own answer headline. On a phone the strip goes under that headline, as one line, into the
 * page's `[data-agent-slot]` (sim-user test 2026-12-08: on a phone a price suggestion came before how the week went).
 * Wider screens keep the strip where every page has it.
 */
const AFTER_HEADLINE = new Set(['week']);
const PHONE = '(max-width: 640px)';
function useAgentSlot(page) {
  const [el, setEl] = React.useState(/** @type {Element | null} */ (null));
  React.useEffect(() => {
    if (!AFTER_HEADLINE.has(page) || typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mq = window.matchMedia(PHONE);
    const find = () => setEl(mq.matches ? document.querySelector(`[data-agent-slot="${page}"]`) : null);
    find();
    mq.addEventListener?.('change', find);
    // The page remounts when its data changes: follow its slot.
    const obs = new MutationObserver(find);
    obs.observe(document.getElementById('cv-main') || document.body, { childList: true, subtree: true });
    return () => { mq.removeEventListener?.('change', find); obs.disconnect(); };
  }, [page]);
  return el;
}

/** Pages whose first part is already Coversight's call. */
const LEADS_WITH_CALL = new Set(['channels', 'controls', 'purchasing', 'inventory', 'labour', 'menu', 'service']);

function PageAgentLine(props) {
  const slot = useAgentSlot(props.page);
  const line = <PageAgentBody {...props} slim={!!slot} defer={AFTER_HEADLINE.has(props.page) && !slot} />;
  return slot ? createPortal(line, slot) : line;
}

function PageAgentBody({ page, role: shellRole = 'owner', onOpen, slim = false, defer = false }) {
  const eng = useEngine();
  const wrap = `cv-agent-wrap${defer ? ' cv-agent-defer' : ''}`;
  const role = sousRole(eng.mode === 'server' ? eng.viewer?.role : shellRole);
  const { agent: read } = useLocalSous(role, page);
  const [seen, setSeen] = useSaved('sous.seen', {}, { person: true });
  const key = `${CV_D.id}:${page}`;
  const fresh = seen?.[key] !== read.sig;
  // Once the person has had the page in front of them, what the agent said is no longer news.
  const latest = React.useRef({ key, sig: read.sig, fresh });
  latest.current = { key, sig: read.sig, fresh };
  React.useEffect(() => {
    const t0 = Date.now();
    return () => {
      const l = latest.current;
      // Marked by the screen, not by the person: if another tab of theirs marked first, that one stands and nothing is said.
      if (l.fresh && Date.now() - t0 > 2500) setSeen((s) => ({ ...Object.fromEntries(Object.entries(s || {}).slice(-250)), [l.key]: l.sig }), undefined, { quiet: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  /* Does the page itself already lead with this move? Read once the page has painted: its first heading-sized lines. */
  const [repeats, setRepeats] = React.useState(false);
  const moveTitle = read.move?.title || '';
  React.useEffect(() => {
    if (!moveTitle || typeof document === 'undefined') { setRepeats(false); return undefined; }
    const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9$ ]+/g, ' ').replace(/\s+/g, ' ').trim();
    const want = norm(moveTitle);
    const check = () => {
      const main = document.getElementById('cv-main');
      if (!main) return;
      const heads = [...main.querySelectorAll('h1, h2, h3, .cv-q, [data-call-title]')].filter((el) => !el.closest('.cv-agent-wrap')).slice(0, 6);
      setRepeats(heads.some((el) => norm(el.textContent) === want || (want.length > 24 && norm(el.textContent).includes(want))));
    };
    const t = setTimeout(check, 50);
    return () => clearTimeout(t);
  }, [moveTitle, page]);

  // Fix it here, not on another page: when this page carries the thing a move would open
  // (marked data-agent-here="<page>"), the button says so and the shell acts in place.
  const target = read.move?.act?.kind === 'go' ? read.move.act.page : null;
  const [here, setHere] = React.useState(/** @type {string | null} */ (null));
  React.useEffect(() => {
    if (!target) { setHere(null); return undefined; }
    // A page can draw that place after the strip (Service waits on its forecast): keep looking while the page fills in.
    const look = () => { const el = document.querySelector(`[data-agent-here="${target}"]`); setHere(el ? el.getAttribute('data-agent-label') || 'Show me here' : null); return !!el; };
    if (look() || typeof MutationObserver === 'undefined') return undefined;
    const main = document.querySelector('main') || document.body;
    const mo = new MutationObserver(() => { if (look()) mo.disconnect(); });
    mo.observe(main, { childList: true, subtree: true });
    const stop = setTimeout(() => mo.disconnect(), 15_000);
    return () => { mo.disconnect(); clearTimeout(stop); };
  }, [target, page]);

  // A move on screen is noted as shown, once per call per day; it is written with the person's next tap.
  const tap = useTap();
  // Lever Check and Today lead with their own first move; the lever pages open on Coversight's own call, so the strip would say it twice.
  const quiet = page === 'summary' || page === 'today' || page === 'home' || LEADS_WITH_CALL.has(page);
  const onScreen = !quiet && read.move ? read.move : null;
  const shownId = onScreen?.id || '';
  React.useEffect(() => {
    if (onScreen) tap(onScreen, 'shown');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownId]);
  const why = () => { if (onScreen) tap(onScreen, 'opened'); onOpen(); };
  // Pressing the button opens the draft, the approval sheet or the place to do it: 'opened'. The yes itself is
  // recorded where it is given (the sheet's confirm, the draft taken to send), never here.
  const take = () => { const m = read.move; tap(m, 'opened'); onOpen('', m, () => tap(m, 'approved')); };

  // Lever Check already leads with its own "Fix this first": one voice, one first move.
  // Today leads with its own numbered to-do list, whose first item is this same move.
  // The lever pages already lead with Coversight's own call, so their strip is one quiet way into a conversation instead.
  // Home, Today and Lever Check keep their own layout: nothing is added there.
  if (quiet) {
    if (page === 'summary' || page === 'today' || page === 'home' || !read.talk) return null;
    return (
      <div className={wrap}>
        <button type="button" className="cv-agent slim" onClick={() => onOpen(read.talk)} aria-label={`Talk it through with ${SOUS.name}: ${read.talk}`}>
          <span className="cv-agent-mark" aria-hidden="true"><Icon name="MessageSquare" size={14} /></span>
          <span className="cv-agent-name">Talk it through with {SOUS.name}</span>
          <span className="cv-agent-lead">{read.talk}</span>
          <Icon name="ChevronRight" size={15} />
        </button>
      </div>
    );
  }
  if (!read.lead && !read.move) return null;
  const { move } = read;
  // The page already says this same thing as its own first action: one voice, so the strip steps back (teardown P3-10).
  if (move && repeats) {
    if (!read.talk) return null;
    return (
      <div className={wrap}>
        <button type="button" className="cv-agent slim" onClick={() => onOpen(read.talk)} aria-label={`Talk it through with ${SOUS.name}: ${read.talk}`}>
          <span className="cv-agent-mark" aria-hidden="true"><Icon name="MessageSquare" size={14} /></span>
          <span className="cv-agent-name">Talk it through with {SOUS.name}</span>
          <span className="cv-agent-lead">{read.talk}</span>
          <Icon name="ChevronRight" size={15} />
        </button>
      </div>
    );
  }
  const warn = move?.source === 'noticed' || read.noticed.some((n) => n.tone === 'warn');
  const icon = CV_PAGES[read.agent.id]?.icon || CV_PAGES[page]?.icon || 'MessageSquare';
  const title = move ? move.title : read.lead.text;

  // Today's own page already leads with its first card, so its agent stays a line there instead of saying it twice.
  // Full size only when there is something to do and it is news. With nothing to do, the agent is a quiet line.
  // Data leads with its own first step (enter today's sales and labor), so its agent is always the one line there.
  if (slim || !move || !fresh || (move.source === 'today' && page === 'today') || page === 'inputs') {
    return (
      <div className={wrap}>
        <button type="button" className={`cv-agent slim${warn ? ' warn' : ''}`} onClick={why} aria-label={`${voiceOf(read.agent)}: ${title}`}>
          <span className="cv-agent-mark" aria-hidden="true"><Icon name={icon} size={14} /></span>
          <span className="cv-agent-name">{voiceOf(read.agent)}</span>
          <span className="cv-agent-lead">{title}</span>
          {move?.value && <span className="cv-agent-v">{move.value}{shortUnit(move.unit)}</span>}
          <Icon name="ChevronRight" size={15} />
        </button>
      </div>
    );
  }
  return (
    <div className={wrap}>
      <section className={`cv-agent${warn ? ' warn' : ''}`} aria-label={voiceOf(read.agent)}>
        <span className="cv-agent-mark" aria-hidden="true"><Icon name={icon} size={18} /></span>
        <button type="button" className="cv-agent-main" onClick={why} title={read.agent.job}>
          <span className="cv-agent-name">{voiceOf(read.agent)}<i className="new">{warn ? 'Noticed' : 'Suggests'}</i></span>
          <span className="cv-agent-lead">{title}</span>
          <MiseLine b={move.mise} />
        </button>
        <Stake move={move} />
        <span className="cv-agent-acts">
          {/* A button that would only reopen the page in view is no help: the page itself carries the fix. */}
          {(here || target !== page) && <Button variant="secondary" icon={here ? 'ArrowDown' : ACT[move.act.kind]?.icon} iconRight={here || ACT[move.act.kind] ? undefined : 'ArrowRight'} onClick={take}>{here || ctaFor(move)}</Button>}
          <button type="button" className="cv-agent-why" onClick={why}>Why<Icon name="ChevronRight" size={14} /></button>
          {read.talk && <button type="button" className="cv-agent-why" onClick={() => onOpen(read.talk)}>Talk it through<Icon name="MessageSquare" size={14} /></button>}
        </span>
      </section>
    </div>
  );
}

/**
 * One voice (audit, 2026-11-30): people meet one teammate, Sous, who knows each area,
 * not twenty-two named agents. The specialist's own name and job stay in lib/ai/agents.js.
 */
function voiceOf(agent) {
  const p = CV_PAGES[agent.page] || CV_PAGES[agent.id];
  const area = p?.navTitle || p?.title;
  return area ? `${SOUS.name} · ${area}` : SOUS.name;
}

function Cites({ cites, onGo }) {
  if (!cites?.length) return null;
  return (
    <div className="cv-sous-cites">
      <span className="cv-sous-cites-l">From your records</span>
      {cites.map((c) => (
        <button key={c.go} type="button" className="cv-sous-cite" onClick={() => onGo(c.go)}>
          <Icon name={CV_PAGES[c.go]?.icon || 'Info'} size={13} />{CV_PAGES[c.go]?.title || c.label}
        </button>
      ))}
    </div>
  );
}

/** A section that stays closed until asked for: a title, a count, and what's inside. */
function Fold({ icon, title, n, open, onToggle, children }) {
  return (
    <section className={`cv-fold${open ? ' open' : ''}`}>
      <button type="button" className="cv-fold-h" onClick={onToggle} aria-expanded={open}>
        <span className="ic"><Icon name={icon} size={16} /></span>
        <span className="t">{title}</span>
        {n > 0 && <span className="n">{n}</span>}
        <Icon name={open ? 'ChevronDown' : 'ChevronRight'} size={16} />
      </button>
      {open && <div className="cv-fold-b">{children}</div>}
    </section>
  );
}

/** Talk instead of type, where the browser can listen. Returns null where it can't, and the mic is simply not shown. */
function useListen(onText) {
  const [on, setOn] = React.useState(false);
  const rec = React.useRef(null);
  const can = typeof window !== 'undefined' && !!(window.SpeechRecognition || window.webkitSpeechRecognition);
  React.useEffect(() => () => { try { rec.current?.abort(); } catch { /* already stopped */ } }, []);
  if (!can) return null;
  const start = () => {
    if (on) { rec.current?.stop(); return; }
    try {
      const R = window.SpeechRecognition || window.webkitSpeechRecognition;
      const r = new R();
      r.lang = 'en-US'; r.interimResults = false; r.maxAlternatives = 1;
      r.onresult = (e) => { const said = e.results?.[0]?.[0]?.transcript; if (said) onText(said); };
      r.onend = () => setOn(false);
      r.onerror = () => setOn(false);
      rec.current = r; setOn(true); r.start();
    } catch { setOn(false); }
  };
  return { on, start };
}

/** Read an answer out loud, where the browser can speak. */
function Hear({ text }) {
  const [on, setOn] = React.useState(false);
  React.useEffect(() => () => { try { window.speechSynthesis?.cancel(); } catch { /* nothing playing */ } }, []);
  if (typeof window === 'undefined' || !window.speechSynthesis || !window.SpeechSynthesisUtterance) return null;
  const play = () => {
    window.speechSynthesis.cancel();
    if (on) { setOn(false); return; }
    const u = new window.SpeechSynthesisUtterance(text);
    u.lang = 'en-US'; u.onend = () => setOn(false); u.onerror = () => setOn(false);
    setOn(true); window.speechSynthesis.speak(u);
  };
  return <button type="button" className="cv-sous-hear" onClick={play} aria-pressed={on}><Icon name="Volume2" size={15} />{on ? 'Stop' : 'Hear it'}</button>;
}

const CHECK_ICON = { found: 'TriangleAlert', needs: 'CircleDashed', clear: 'CircleCheck' };
const CHECK_WORD = { found: 'To fix', needs: 'Needs data', clear: 'Clear' };

/**
 * A specialist's line check: everything a consultant in this area would look
 * at, run on this room. Things to fix are listed; what is clear and what still
 * needs data stay behind one click each. Opening a check shows what was found,
 * the fix, and the rule it rests on.
 */
/** The day loop's steps, in the order a manager walks them before opening. */
const LOOP_STEPS = [['spot', 'Last night', 'Moon'], ['plan', 'Today', 'CalendarClock'], ['decide', 'Before you act', 'ShieldCheck'], ['check', 'Follow-through', 'RefreshCcw'], ['data', 'Data', 'Database']];

/** The loop at a glance: each step with what it found, so the person sees where the day stands before reading a word. */
function LoopStrip({ checks, step, onStep }) {
  const steps = LOOP_STEPS.map(([k, label, icon]) => {
    const cs = checks.filter((c) => c.stage === k);
    if (!cs.length) return null;
    const found = cs.filter((c) => c.status === 'found').length;
    const needs = cs.filter((c) => c.status === 'needs').length;
    const st = found ? 'found' : needs ? 'needs' : 'clear';
    return { k, label, icon, st, n: found || needs, word: found ? `${found} to fix` : needs ? `${needs} need data` : 'clear' };
  }).filter(Boolean);
  if (steps.length < 2) return null;
  const clear = steps.filter((x) => x.st === 'clear').length;
  return (
    <>
    <div className="cv-loop-meter" role="img" aria-label={`${clear} of ${steps.length} steps clear`}>
      <span className="bar" aria-hidden="true"><i style={{ width: `${Math.max(6, (clear / steps.length) * 100)}%` }} /></span>
      <b><Icon name="CircleCheck" size={14} />{clear} of {steps.length} clear</b>
      <span>{clear === steps.length ? 'Ready to open.' : `${steps.length - clear} to go before you open.`}</span>
    </div>
    <ol className="cv-loop" aria-label="Where the day stands">
      {steps.map((x) => (
        <li key={x.k} className={`${x.st}${step === x.k ? ' on' : ''}`}>
          <button type="button" onClick={() => onStep(step === x.k ? '' : x.k)} aria-pressed={step === x.k}>
            <span className="ic" aria-hidden="true"><Icon name={x.icon} size={15} /></span>
            <span className="lb">{x.label}</span>
            <span className="st"><Icon name={CHECK_ICON[x.st]} size={13} />{x.word}</span>
          </button>
        </li>
      ))}
    </ol>
    </>
  );
}

function LineCheck({ book, name, openId, setOpenId, onGo, boxRef }) {
  const [all, setAll] = React.useState(false);
  const [step, setStep] = React.useState('');
  const shown = step ? book.checks.filter((c) => c.stage === step) : all ? book.checks : book.checks.filter((c) => c.status === 'found' || c.id === openId);
  const hidden = book.checks.length - shown.length;
  return (
    <section className="cv-check" ref={boxRef} aria-label={`${book.title.split(' ')[0]} checkup by ${name}`}>
      <header className="cv-check-h">
        <span className="ic" aria-hidden="true"><Icon name="ListChecks" size={17} /></span>
        <span className="t"><b>{book.title.split(' ')[0]} checkup</b><i>{name} checked {book.checks.length} things: {book.covers}</i></span>
        <span className="cv-check-n">
          {book.found > 0 && <i className="found"><Icon name="TriangleAlert" size={13} />{book.found} to fix</i>}
          {book.needs > 0 && <i className="needs"><Icon name="CircleDashed" size={13} />{book.needs} need data</i>}
          {book.clear > 0 && <i className="clear"><Icon name="CircleCheck" size={13} />{book.clear} clear</i>}
        </span>
      </header>
      <LoopStrip checks={book.checks} step={step} onStep={setStep} />
      <ul>
        {shown.map((c) => {
          const open = openId === c.id;
          return (
            <li key={c.id} className={`${c.status}${open ? ' open' : ''}`}>
              <button type="button" className="cv-check-row" onClick={() => setOpenId(open ? '' : c.id)} aria-expanded={open}>
                <span className="st" title={CHECK_WORD[c.status]}><Icon name={CHECK_ICON[c.status]} size={16} /><span className="sr">{CHECK_WORD[c.status]}: </span></span>
                <span className="nm">{c.name}{c.kind === 'law' && <i className="law"><Icon name="Scale" size={12} />Rule</i>}</span>
                {c.value && <span className={`cv-stake sm${/potential|avoided/.test(c.unit || '') ? ' pos' : ''}`}><b>{c.value}</b>{c.claim && <Claim k={c.claim} />}</span>}
                <Icon name={open ? 'ChevronDown' : 'ChevronRight'} size={15} />
              </button>
              {open && (
                <div className="cv-check-b">
                  <p className="say">{c.say || c.text}</p>
                  {c.how && <p className="how"><b><Icon name="Wrench" size={13} />What to do</b>{c.how}</p>}
                  {c.say && c.status !== 'needs' && <p className="fine">{c.text}{c.value ? ` ${c.value} ${c.unit}.` : ''}</p>}
                  {c.rule && <p className="rule"><b><Icon name="Scale" size={13} />The rule</b>{c.rule}</p>}
                  {c.status === 'needs' && <p className="need"><b><Icon name="CircleDashed" size={13} />I need this to check</b>{c.needs}.{c.needsGo && <button type="button" className="cv-sous-more" onClick={() => onGo(c.needsGo)}>Add it</button>}</p>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {!step && (hidden > 0 || all) && <button type="button" className="cv-sous-more" onClick={() => setAll((x) => !x)} aria-expanded={all}>{all ? 'Show only what to fix' : `Show all ${book.checks.length} checks`}</button>}
    </section>
  );
}

/** One answer: a sentence, the figure when there is one, one button, and the records behind "Show why". */
function Answer({ t, last, onGo, onAsk, onDo }) {
  const [why, setWhy] = React.useState(false);
  const paras = String(t.a).split(/\n\n+/).filter((x) => x.trim());
  const short = t.short || paras[0];
  const rest = t.short ? (t.a.trim() === t.short.trim() ? [] : paras) : paras.slice(1);
  if (t.draft) {
    return (
      <div className="a">
        <p className="short">Your email to {t.draft.to} is drafted. Nothing goes out until you send it.</p>
        <div className="cv-sous-draft"><b>{t.draft.subject}</b><pre>{t.draft.body}</pre></div>
        <div className="cv-sous-acts">
          <a className="btn btn-primary" onClick={() => t.onSend?.()} href={`mailto:?subject=${encodeURIComponent(t.draft.subject)}&body=${encodeURIComponent(t.draft.body)}`}><Icon name="Mail" size={17} />Open in email</a>
          <Button variant="secondary" icon="Copy" onClick={() => { t.onSend?.(); navigator.clipboard?.writeText(`${t.draft.subject}\n\n${t.draft.body}`); }}>Copy</Button>
        </div>
        {t.saved && <span className="cv-sous-fine">Saved to your drafts in Coversight.</span>}
      </div>
    );
  }
  return (
    <div className="a">
      <p className="short">{short}</p>
      {t.noted && <p className="noted"><Icon name="NotebookPen" size={15} />{t.noted}</p>}
      {t.todo && <p className="todo"><b>Do this</b>{t.todo}</p>}
      {t.move && <Stake move={t.move} />}
      {t.move && <div className="cv-sous-acts"><Button icon={ACT[t.move.act.kind]?.icon} iconRight={ACT[t.move.act.kind] ? undefined : 'ArrowRight'} onClick={() => onDo(t.move)}>{ctaFor(t.move)}</Button></div>}
      {t.acts?.length > 0 && <div className="cv-sous-acts">{t.acts.map((x) => <Button key={x.label} variant="secondary" onClick={x.run}>{x.label}</Button>)}</div>}
      {!t.move && t.claim && <span className="cv-sous-claim"><Claim k={t.claim} /></span>}
      {(rest.length > 0 || t.cites?.length > 0) && (
        <>
          <span className="cv-sous-tools"><Hear text={[short, t.todo].filter(Boolean).join(' ')} /><button type="button" className="cv-sous-more" onClick={() => setWhy((x) => !x)} aria-expanded={why}>{why ? 'Hide the details' : 'Show me why'}</button></span>
          {why && <div className="cv-sous-why">{rest.map((para, n) => <p key={n}>{para}</p>)}<Cites cites={t.cites} onGo={onGo} /></div>}
        </>
      )}
      {t.suggest?.length > 0 && last && <div className="cv-sous-chips">{t.suggest.map((q) => <button key={q} type="button" onClick={() => onAsk(q)}>{q}</button>)}</div>}
    </div>
  );
}

export function SousPanel({ onClose, go, role: shellRole = 'owner', tools = false, page = '', first = '', run = null, turns, setTurns, onLoc = undefined, onTheme = undefined, onSay = undefined }) {
  const eng = useEngine();
  const cv = useCv();
  const server = eng.mode === 'server';
  const role = sousRole(server ? eng.viewer?.role : shellRole);
  const local = useLocalSous(role, page);
  const [, setMem] = useSaved('sous', {});
  const [notes, setNotes] = useSaved('sous.notes', []);
  const [, setActs] = useSaved('sous.learn', []);
  const tap = useTap();
  const [, setMe] = useSaved('sous.me', { asked: {} }, { person: true });
  const [book2, setBook2] = React.useState(false);
  const [noteText, setNoteText] = React.useState('');
  const [remote, setRemote] = React.useState(null);
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  // Which ticket is open (the page's own, when Sous is called from a page), which lane a phone shows, and which answer is up.
  const [open, setOpen] = React.useState('');
  const [lane, setLane] = React.useState('now');
  const [shown, setShown] = React.useState(-1);
  const [team, setTeam] = React.useState(false);
  // The specialist's line check on show (the page's own unless a ticket from another area was opened) and the check that is open.
  const [bookPage, setBookPage] = React.useState('');
  const [check, setCheck] = React.useState('');
  const bookRef = React.useRef(null);
  const roomId = CV_D.id;
  const askRef = React.useRef(null);
  const listen = useListen((said) => askRef.current?.(said));

  // Focus moves in, Tab stays inside, Escape closes and focus goes back to what opened the Pass.
  const passRef = React.useRef(null);
  useDialogFocus(passRef, onClose);

  // Signed in: the server's copy (the AI-written brief when the engine is on).
  React.useEffect(() => {
    if (!server) return undefined;
    let live = true;
    fetch(`/api/sous?room=${encodeURIComponent(roomId)}&page=${encodeURIComponent(page)}`, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => { if (live && b?.brief) setRemote(b); })
      .catch(() => { /* the built-in brief is already on screen */ });
    return () => { live = false; };
  }, [server, roomId, page, eng.version]);

  React.useEffect(() => { setShown(-1); }, [turns.length]);

  const brief = remote?.roomId === roomId && remote.engine === 'ai' ? remote.brief : local.brief;
  const me = local.agent;
  const { move } = me;
  const special = me.agent.id !== 'sous';
  // This person's usual areas come first.
  const suggest = rankQuestions(special && me.ask.length ? me.ask : local.suggest, local.me, (q) => sousRelevant(q, local.facts, 1, me.topics)[0]?.topic || '');
  const fav = favoriteTopic(local.me);
  // A note is a line added to the notebook (lib/ai/lines.js), not the notebook sent whole; forgetting one is a whole save.
  const keep = (text) => { const line = [{ text, by: eng.viewer?.name || '', now: Date.now() }]; const next = addLines('sous.notes', notes, line); if (next !== notes) setNotes(next, `Sous: remembered: ${String(text).slice(0, 80)}`, { add: line }); return next !== notes; };
  const leave = (p, params, opts) => { onClose(); go(p, params, opts); };
  const push = (t) => { setFront('answer'); setTurns((xs) => [...xs, { by: voiceOf(me.agent), ...t }]); };
  const board = sousBoard(CV_D, { moves: local.moves, memory: local.memory, mem: eng.actions?.[CV_D.id]?.sous || {}, page: me.agent.id });
  const opened = open || (move && board.now[0]?.id === move.id && special ? move.id : '');
  const turn = turns.length ? turns[shown < 0 ? turns.length - 1 : shown] : null;
  const book = lineCheck(bookPage || me.agent.id, CV_D, local.day);
  const forget = (id) => setMem((m) => Object.fromEntries(Object.entries(m || {}).filter(([k]) => k !== id)), 'Sous: brought back');

  /* The working session (components/talk.jsx): one area's consultant talking a decision through. */
  const keepAll = (texts) => {
    const at = Date.now();
    const lines = texts.map((x, i) => ({ text: x, by: eng.viewer?.name || '', now: at + i }));
    const next = addLines('sous.notes', notes, lines);
    if (next === notes) return false;
    setNotes(next, `Sous: remembered: ${String(texts[texts.length - 1]).slice(0, 80)}`, { add: lines });
    return true;
  };
  const talk = useTalk({ server, page, local, role: server ? eng.viewer?.role : shellRole, voice: role, remember: keepAll, tap, setActs, toast: cv.toast });
  // What is on show at the top of the Pass: the conversation, a one-off answer, or neither (the questions to tap).
  const [front, setFront] = React.useState(() => (talk.turn ? 'talk' : turns.length ? 'answer' : ''));
  const inputRef = React.useRef(null);
  const showTalk = front === 'talk' && !!talk.turn;
  const showAnswer = front === 'answer' && !!turn;
  const resumable = talk.live && !showTalk;
  const laneLead = !showTalk && !showAnswer;
  const talkStage = talk.thread?.stage || '';
  const lanes = [['now', 'Do now', board.now.length + (resumable && talkStage !== 'follow' ? 1 : 0)], ['watching', 'Watching', board.watching.length + (resumable && talkStage === 'follow' ? 1 : 0)], ['proven', 'Proven', board.proven.length]];
  const resumeNow = () => { setFront('talk'); if (talkStage === 'follow') talk.send({ answer: 'check' }); else talk.resume(); };
  const restart = () => { setFront('talk'); talk.send({ reset: true }); };
  /** A conversation's plan, carried out up to the person: the approval sheet, the fix in the checkup, or the screen. */
  const talkAct = (a, th, tn) => {
    const m = talkTapMove(th, tn);
    if (a.kind === 'approve' && cvApproval(a.id)) { onClose(); cv.approve(a.id, () => { if (m) tap(m, 'approved'); }); return; }
    if (a.kind === 'check') {
      setBookPage(a.page); setCheck(a.id);
      requestAnimationFrame(() => bookRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
      return;
    }
    const to = a.kind === 'approve' ? tn?.cites?.[0] || 'today' : a.page;
    leave(to, a.goId ? { id: a.goId } : undefined, { why: true });
  };


  /** Carry out a move, up to the point where the person decides: a draft to send, an approval to give, or the screen to do it on. */
  const act = async (m) => {
    // Acting on a suggestion teaches Sous what gets used here.
    const line = [{ topic: m.topic, id: m.id, at: new Date().toISOString() }];
    setActs((xs) => addLines('sous.learn', xs, line), `Sous: acted on: ${m.title}`, { add: line });
    // Opening it is not a yes: 'approved' is recorded when the sheet is confirmed or the draft is taken to send.
    tap(m, 'opened');
    if (m.act.kind === 'email') {
      let saved = false;
      if (server) saved = !!(await engine.draftEmail({ kind: 'vendor', subject: m.act.subject, body: m.act.body }).catch(() => null));
      push({ q: m.title, a: '', draft: m.act, saved, onSend: () => tap(m, 'approved') });
    } else if (m.act.kind === 'check') {
      setBookPage(m.act.page); setCheck(m.act.id);
      requestAnimationFrame(() => bookRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    } else if (m.act.kind === 'approve') { onClose(); cv.approve(m.act.id, () => tap(m, 'approved')); }
    else leave(m.act.page, m.act.goId ? { id: m.act.goId } : undefined, { why: true });
  };

  /** Tell Sous it is dealt with, or not for this room. It stays quiet until it is due again or the numbers change. */
  const remember = (n, how, m) => {
    // "Not for us" is an answer the brain learns from; "already handled" is not a no.
    if (how === 'dismissed' && m) tap(m, 'aside');
    setMem((m) => ({ ...(m || {}), [n.id]: { at: new Date().toISOString(), how, sig: noticedSig(n), title: n.title } }), `Sous: ${how === 'handled' ? 'handled' : 'set aside'}: ${n.title}`);
    cv.toast(how === 'handled' ? 'Got it. I will check back in two weeks.' : 'Set aside. I will only raise it again if the numbers change.');
  };

  /** "Not for us" on a plain suggestion, with why in one tap: an answer the brain learns from. It only changes the order things are offered in. */
  const [asking, setAsking] = React.useState(null);
  const pass = (m, why) => {
    tap(m, 'aside', why);
    setAsking(null);
    setOpen('-');
    cv.toast(PASS_SAYS[why] || PASS_SAYS.not_us);
  };

  /* Told what to change instead of asked (lib/ai/commands.js): shape Home, Today or any page's parts, open a page, switch location, or
     take figures to Say it. Everything it changes is this person's own view, and one tap puts it back. */
  const access = useRole();
  const [homeSaved, setHomeSaved] = useSaved('home.layout', null, { person: true });
  const [partsSaved, setPartsSaved] = useSaved('page.layout', {}, { person: true });
  const todayRole = (server ? pageVoice(eng.viewer?.role) : null) ?? (cv.role === 'gm' ? 'gm' : 'owner');
  const todayView = useLayout(todayRole);
  const undo = React.useRef(/** @type {null|(() => void)} */ (null));
  const putBack = () => {
    const back = undo.current;
    undo.current = null;
    back?.();
    setFront('answer');
    setTurns((xs) => [...xs, { q: 'Undo', by: SOUS.name, a: '', short: back ? 'Done. It’s back how it was.' : 'There’s nothing to put back.', cites: [], suggest: [] }]);
  };
  /** Carries out an instruction. False when it wasn't one, so it is answered as a question. */
  const obey = (q, waiting) => {
    const c = readCommand(q, {
      page, role: access, owner: server ? navRoleFor(eng.viewer?.role) === 'owner' : shellRole === 'owner', rooms: CV_LOCS, room: roomId,
      home: cleanLayout(homeSaved), today: { layout: todayView.layout, start: presetFor(todayRole), names: METRICS, max: MAX_METRICS },
      date: roomNow(CV_D.room).date, known: knownNames(), open: waiting, layouts: partsSaved, drawn: canArrange(page) ? drawnParts(page) : null,
    });
    if (!c) return false;
    if (c.kind === 'undo') { putBack(); return true; }
    if (c.kind === 'open') {
      if (c.page) { if (c.room) cv.pickRoom(c.room); leave(c.page); } else { onClose(); if (c.room) onLoc?.(c.room); }
      cv.toast(`${c.say}.`);
      return true;
    }
    if (c.kind === 'enter') { onClose(); onSay?.(c.text); return true; }
    if (c.kind === 'theme') {
      const was = document.documentElement.dataset.theme || 'auto';
      onTheme?.(c.value);
      undo.current = () => onTheme?.(was);
    }
    let say = c.say;
    if (c.kind === 'shape' && c.next) {
      const home = c.surface === 'home', own = home || c.surface === 'today';
      const was = home ? cleanLayout(homeSaved) : own ? todayView.layout : partsSaved;
      const put = home ? (l) => setHomeSaved(l, 'Home layout', { quiet: true }) : own ? todayView.save : (l) => setPartsSaved(l, 'Page layout', { quiet: true });
      // A save that was refused is never said to be done.
      if (put(c.next) === false) say = 'That didn’t save. Try again in a moment.';
      else undo.current = () => put(was);
    }
    const changed = !!undo.current && (c.kind === 'theme' || (c.kind === 'shape' && !!c.next && say === c.say));
    const where = c.kind === 'shape' && c.next ? c.surface : null;
    setFront('answer');
    setTurns((xs) => [...xs, {
      q, by: SOUS.name, a: '', short: say, cites: [], suggest: c.suggest || [],
      acts: changed ? [...(where ? [{ label: `See ${CV_PAGES[where].title}`, run: () => (where === page ? onClose() : leave(where)) }] : []), { label: 'Undo', run: putBack }] : [],
    }]);
    return true;
  };

  const ask = async (question) => {
    const q = String(question || '').trim().slice(0, 500);
    if (!q || busy || talk.busy) return;
    setText('');
    // The working session takes a message an area's consultant owns, or one that answers the question or choices it has open.
    // Anything else (a question about last Friday while a plan waits on the data) gets the single answer, and the conversation stays as it is.
    const st = talk.live ? talk.thread?.stage : '';
    if (obey(q, st === 'ask' || st === 'options')) return;
    const r = route(q, undefined, talk.live ? talk.thread : null, st === 'ask' ? talk.turn?.ask || null : null);
    if (r.consultant || st === 'ask' || st === 'options') { setFront('talk'); talk.send(q); return; }
    setFront('answer');
    // "Remember that…" goes in the notebook, not to the records.
    const note = asNote(q);
    if (note) {
      const fresh = keep(note);
      setTurns((xs) => [...xs, { q, by: voiceOf(me.agent), a: '', short: fresh ? 'Got it. I’ll remember that.' : 'I already have that written down.', todo: null, noted: note, cites: [], suggest: [] }]);
      setBook2(true);
      return;
    }
    setBusy(true);
    setTurns((xs) => [...xs, { q, pending: true, by: voiceOf(me.agent) }]);
    let a = null;
    if (server) {
      try {
        const res = await groupFetch('/api/sous', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ roomId, page, question: q, history: turns.filter((t) => t.a).slice(-4).map((t) => ({ q: t.q, a: t.a })) }) });
        if (res.ok) a = await res.json();
      } catch { /* fall through to the built-in answer */ }
    }
    if (!a) a = agentAnswer(page, q, local.facts, { room: local.brief.room, role, move });
    // The button on an answer always comes from this browser's own move, never from text.
    const m = a.move ? local.moves.find((x) => x.id === a.move.id) || null : null;
    // What this person asks about shapes what is offered first next time.
    const about = local.facts.find((f) => f.id === a.used?.[0])?.topic;
    if (about && a.grounded) setMe((p) => learnAsk(p, about), 'Sous: learned what you ask about');
    setTurns((xs) => xs.map((t, i) => (i === xs.length - 1 ? { q, by: voiceOf(me.agent), a: a.text, short: a.short, todo: a.todo || null, move: m, cites: a.cites || sousCites([]), claim: a.claim, grounded: a.grounded, suggest: a.suggest || [] } : t)));
    setBusy(false);
  };

  askRef.current = ask;

  /* Talk mode: Sous says each answer out loud, then listens for the reply, so
   * a manager with full hands can go back and forth without touching the
   * screen. Typing still works the whole time. Kept on this device. */
  const [talking, setTalking] = React.useState(() => { try { return canSpeak() && canListen() && window.localStorage.getItem('cv-sous-talk') === '1'; } catch { return false; } });
  const [hearing, setHearing] = React.useState(false);
  const talkingRef = React.useRef(talking);
  talkingRef.current = talking;
  const stopHear = React.useRef(/** @type {null|(() => void)} */ (null));
  const quiet = React.useRef(/** @type {null|(() => void)} */ (null));
  const hearNext = () => {
    stopHear.current?.();
    const s = listenOnce({
      onLive: setText,
      onError: (m) => cv.toast(m),
      onDone: (w) => {
        setHearing(false); stopHear.current = null;
        if (!w) { setText(''); return; }
        if (/^(stop|stop talking|that'?s (all|it)|thanks|thank you|bye|never ?mind)\b/i.test(w)) { setText(''); quiet.current = sayAloud('Okay.'); return; }
        askRef.current?.(w);
      },
    });
    if (s) { stopHear.current = s; setHearing(true); }
  };
  const speakThen = (words) => {
    quiet.current?.(); stopHear.current?.();
    quiet.current = sayAloud(words, () => { if (talkingRef.current) hearNext(); });
  };
  const hush = () => { quiet.current?.(); stopHear.current?.(); stopSpeaking(); setHearing(false); };
  const toggleTalk = () => {
    const on = !talking;
    setTalking(on);
    try { window.localStorage.setItem('cv-sous-talk', on ? '1' : '0'); } catch { /* private mode: just this time */ }
    if (on) speakThen('Go ahead.'); else hush();
  };
  React.useEffect(() => () => hush(), []); // eslint-disable-line react-hooks/exhaustive-deps
  // A new answer, said out loud (not one already on screen when the Pass opened).
  const lastTurn = turns[turns.length - 1];
  const answerSig = lastTurn && !lastTurn.pending ? `${turns.length}:${lastTurn.short || ''}` : '';
  const seenSig = React.useRef(answerSig);
  React.useEffect(() => {
    if (!answerSig || answerSig === seenSig.current) return;
    seenSig.current = answerSig;
    const said = lastTurn.short || firstSentence(lastTurn.a || '');
    if (talking && front === 'answer') speakThen([said, lastTurn.todo && !said.includes(lastTurn.todo) ? lastTurn.todo : null].filter(Boolean).join(' '));
  }, [answerSig]); // eslint-disable-line react-hooks/exhaustive-deps
  // A new turn in a working session, with its question and the answers to choose from.
  const seenSeq = React.useRef(talk.seq);
  React.useEffect(() => {
    if (talk.seq === seenSeq.current) return;
    seenSeq.current = talk.seq;
    const t = talk.turn;
    if (!talking || !t) return;
    const q = t.ask ? `${t.ask.text}${t.ask.answers?.length > 1 && t.ask.answers.length <= 4 ? ` ${t.ask.answers.map((a) => a.label).join(', or ')}?` : ''}` : '';
    speakThen([t.say, t.todo, q].filter(Boolean).join(' '));
  }, [talk.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  // Every ticket in "Do now" is on screen while the Pass is open: shown, once per call per day.
  const nowIds = board.now.map((m) => m.id).join('|');
  React.useEffect(() => {
    board.now.forEach((m) => tap(m, 'shown'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nowIds]);

  // A question or a move handed over from the page's strip, once.
  const started = React.useRef(false);
  React.useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (run) act(run); else if (first) ask(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      <div className="cv-pass-scrim" onClick={onClose} />
      <div className="cv-pass" ref={passRef} role="dialog" aria-modal="true" aria-label={`The Pass: ${SOUS.name}, your AI teammate`}>
        <header className="cv-pass-top">
          <span className="cv-sous-mark" aria-hidden="true"><Icon name="MessageSquare" size={20} /></span>
          <form className="cv-pass-ask" onSubmit={(e) => { e.preventDefault(); ask(text); }}>
            <input id="cv-sous-q" ref={inputRef} data-autofocus value={text} onChange={(e) => setText(e.target.value)} placeholder={listen?.on || hearing ? 'Listening…' : showTalk && talk.turn?.ask ? 'Type your answer' : page === 'home' || page === 'today' || canArrange(page) ? 'Ask, or tell me what to change' : 'Ask me anything'} maxLength={500} autoComplete="off" aria-label={`Ask ${SOUS.name} about ${brief.room}`} />
            {listen && (talking
              ? <button type="button" className={`cv-sous-mic${hearing ? ' on' : ''}`} onClick={() => (hearing ? hush() : hearNext())} aria-pressed={hearing} aria-label={hearing ? 'Stop listening' : 'Say something'} title="Say something"><Icon name="Mic" size={18} keep /></button>
              : <button type="button" className={`cv-sous-mic${listen.on ? ' on' : ''}`} onClick={listen.start} aria-pressed={listen.on} aria-label={listen.on ? 'Stop listening' : 'Ask out loud'} title="Ask out loud"><Icon name="Mic" size={18} keep /></button>)}
            <button type="submit" className="cv-sous-send" disabled={!text.trim() || busy || talk.busy} aria-label="Ask"><Icon name="ArrowUp" size={18} keep /></button>
          </form>
          {listen && canSpeak() && (
            <button type="button" className={`cv-sous-talk${talking ? ' on' : ''}`} onClick={toggleTalk} aria-pressed={talking} title={talking ? 'I say each answer out loud and listen for your reply. Press to stop.' : 'Talk it through: I say each answer out loud and listen for your reply.'}>
              {talking ? 'Talking' : 'Talk'}
            </button>
          )}
          <button className="iconbtn" onClick={onClose} aria-label="Close the Pass"><Icon name="X" size={18} keep /></button>
        </header>

        <div className="cv-pass-bd">
          {laneLead && (suggest.length > 0 || resumable) && (
            <div className="cv-sous-chips big" aria-label="Things to ask">
              <span className="l">Tap a question</span>
              {resumable && <button type="button" onClick={resumeNow}>Pick up where we left off</button>}
              {suggest.map((q) => <button key={q} type="button" onClick={() => ask(q)}>{q}</button>)}
              <button type="button" onClick={() => ask(HELP_ASK)}>{HELP_ASK}</button>
            </div>
          )}

          {showTalk && (
            <TalkTicket
              talk={talk} inputRef={inputRef}
              onSend={(x) => { setFront('talk'); talk.send(x); }}
              onClear={() => { talk.hide(); setFront(''); }}
              onAct={talkAct} onGo={leave} onMove={act}
              onApproved={(th, tn) => { const m = talkTapMove(th, tn); if (m) tap(m, 'approved'); }}
              onRemember={(note) => { const fresh = keepAll([note]); cv.toast(fresh ? `I will remember: ${note}` : 'I already have that written down.'); return true; }}
              moveFor={(id) => local.moves.find((x) => x.id === id) || null}
              hear={(t) => <Hear text={t} />}
            />
          )}

          {showAnswer && (
            <section className="cv-ticket answer" aria-live="polite" aria-label="Sous's answer">
              <div className="cv-ticket-h">
                <span className="who"><Icon name="MessageSquare" size={13} />{turn.by || SOUS.name}</span>
                <span className="q">{turn.q}</span>
                <button type="button" className="cv-sous-more" onClick={() => { setTurns([]); setFront(''); }}>Clear</button>
              </div>
              {turn.pending ? <p className="cv-pass-wait"><span className="cv-sous-dots" aria-hidden="true"><i /><i /><i /></span>Reading your records…</p>
                : <Answer key={`${turns.length}:${shown}`} t={turn} last onGo={leave} onAsk={ask} onDo={act} />}
              {turns.length > 1 && (
                <div className="cv-pass-earlier">
                  <span>Earlier</span>
                  {turns.map((t, i) => (t === turn ? null : <button key={i} type="button" onClick={() => setShown(i)}>{t.q}</button>))}
                </div>
              )}
            </section>
          )}

          {book && <LineCheck key={book.page} book={book} name={voiceOf({ page: book.page })} openId={check} setOpenId={setCheck} onGo={leave} boxRef={bookRef} />}

          <div className="cv-pass-tabs" role="tablist" aria-label="The Pass">
            {lanes.map(([k, label, n]) => <button key={k} type="button" role="tab" aria-selected={lane === k} className={lane === k ? 'on' : ''} onClick={() => setLane(k)}>{label}<i>{n}</i></button>)}
          </div>

          <div className="cv-pass-lanes" data-lane={lane}>
            <section className="cv-lane now" aria-label="Do now">
              <h2>Do now<i>{lanes[0][2]}</i></h2>
              {resumable && talkStage !== 'follow' && <TalkLaneTicket talk={talk} primary={laneLead} onResume={resumeNow} onReset={restart} />}
              {board.now.length === 0 && !resumable && <p className="cv-lane-empty">Nothing needs you right now. I&apos;ll put it here when something does.</p>}
              {board.now.map((m, i) => {
                const a = agentFor(m.go === 'finding' ? 'plan' : m.go);
                const isOpen = opened === m.id;
                const n = m.noticedId ? local.noticed.find((x) => x.id === m.noticedId) : null;
                const link = local.facts.find((f) => f.topic === 'link' && f.also?.includes(m.topic));
                return (
                  <article key={m.id} className={`cv-ticket${isOpen ? ' open' : ''}${m.source === 'noticed' ? ' warn' : ''}`}>
                    <button type="button" className="cv-ticket-h" onClick={() => { if (!isOpen) tap(m, 'opened'); setOpen(isOpen ? '-' : m.id); }} aria-expanded={isOpen}>
                      <span className="who"><Icon name={CV_PAGES[a.id]?.icon || 'MessageSquare'} size={13} />{voiceOf({ page: a.page || a.id })}</span>
                      {m.go === me.agent.id && special && <span className="here">This page</span>}
                      <Icon name={isOpen ? 'ChevronDown' : 'ChevronRight'} size={15} />
                    </button>
                    <p className="t">{m.title}</p>
                    <Stake move={m} />
                    {m.learnedTap && <p className={`cv-ticket-learned ${m.learnedTap.kind === 'trusted' ? 'worked' : 'skipped'}`}><Icon name={m.learnedTap.kind === 'trusted' ? 'MousePointerClick' : 'History'} size={14} />{m.learnedTap.text}</p>}
                    {m.learned && <p className={`cv-ticket-learned ${m.learned.kind}`}><Icon name={m.learned.kind === 'worked' ? 'BadgeCheck' : 'History'} size={14} />{m.learned.text}</p>}
                    {notesFor(`${m.title} ${m.why}`, local.notes).map((n) => <p key={n.id} className="cv-ticket-learned note"><Icon name="NotebookPen" size={14} />You told me: {n.text}</p>)}
                    {isOpen && (
                      <div className="cv-ticket-why">
                        <p>{m.why}</p>
                        {link && <p className="link"><Icon name="Link2" size={14} />{link.short}</p>}
                        <MiseBrief b={m.mise} />
                        {m.source === 'plan' && <p>This is a potential gain, not money saved. It counts only after a test verifies it.</p>}
                      </div>
                    )}
                    <div className="cv-ticket-acts">
                      <Button variant={i === 0 && laneLead && !(resumable && talkStage !== 'follow') ? 'primary' : 'secondary'} icon={ACT[m.act.kind]?.icon} iconRight={ACT[m.act.kind] ? undefined : 'ArrowRight'} onClick={() => act(m)}>{ctaFor(m)}</Button>
                      {isOpen && n && <button type="button" className="cv-sous-more" onClick={() => remember(n, 'handled', m)}>Already handled</button>}
                      {isOpen && n && <button type="button" className="cv-sous-more" onClick={() => remember(n, 'dismissed', m)}>Not for us</button>}
                      {/* A plain suggestion can be answered with a no as well, so Sous hears both answers about the calls it orders. */}
                      {isOpen && !n && !m.loop && m.source !== 'today' && asking !== m.id && <button type="button" className="cv-sous-more" onClick={() => setAsking(m.id)}>Not for us</button>}
                      {isOpen && !n && !m.loop && m.source !== 'today' && asking === m.id && (
                        <span role="group" aria-label="Why not?" className="cv-row" >
                          {PASS_WHY.map(([why, label]) => <button key={why} type="button" className="cv-sous-more" onClick={() => pass(m, why)}>{label}</button>)}
                        </span>
                      )}
                    </div>
                  </article>
                );
              })}
              {board.more > 0 && <button type="button" className="cv-sous-more" onClick={() => leave('plan')}>{board.more} more on the plan</button>}
            </section>

            <section className="cv-lane watching" aria-label="Keeping an eye on">
              <h2>Keeping an eye on<i>{lanes[1][2]}</i></h2>
              {resumable && talkStage === 'follow' && <TalkLaneTicket talk={talk} primary={false} onResume={resumeNow} onReset={restart} />}
              {board.watching.length === 0 && !(resumable && talkStage === 'follow') && <p className="cv-lane-empty">No tests running and nothing set aside.</p>}
              {board.watching.map((w) => (
                <article key={w.id} className="cv-ticket quiet">
                  <div className="cv-ticket-h"><span className="who"><Icon name={w.kind === 'test' ? CV_PAGES[w.page]?.icon || 'Eye' : 'Check'} size={13} />{w.kind === 'test' ? 'Being tested' : w.kind === 'handled' ? 'Handled' : 'Set aside'}</span></div>
                  <p className="t">{w.title}</p>
                  {w.progress != null && <span className="cv-ticket-bar" aria-hidden="true"><i style={{ width: `${Math.max(4, Math.min(100, w.progress))}%` }} /></span>}
                  <p className="note">{w.note}</p>
                  {w.kind === 'test' && <MiseTest r={local.tests[w.goId]} />}
                  <div className="cv-ticket-acts">
                    {w.kind === 'test' ? <button type="button" className="cv-sous-more" onClick={() => leave(w.go, { id: w.goId })}>See the test</button>
                      : <button type="button" className="cv-sous-more" onClick={() => forget(w.memId)}>Bring it back</button>}
                  </div>
                </article>
              ))}
            </section>

            <section className="cv-lane proven" aria-label="Proven">
              <h2>Proven<i>{board.proven.length}</i></h2>
              {board.proven.length === 0 && <p className="cv-lane-empty">Nothing verified yet. A change lands here once a test proves it.</p>}
              {board.proven.map((w) => (
                <article key={w.id} className="cv-ticket good">
                  <div className="cv-ticket-h"><span className="who"><Icon name={CV_PAGES[w.page]?.icon || 'BadgeCheck'} size={13} />{w.kind === 'win' ? voiceOf({ page: w.page }) : 'Resolved'}</span></div>
                  <p className="t">{w.title}</p>
                  {w.value && <span className="cv-stake"><b>{w.value}</b>{w.claim && <Claim k={w.claim} />}</span>}
                  <p className="note">{w.note}</p>
                  {w.kind === 'win' && <MiseTest r={local.tests[w.goId]} />}
                  {w.go && <div className="cv-ticket-acts"><button type="button" className="cv-sous-more" onClick={() => leave(w.go, { id: w.goId })}>See the proof</button></div>}
                </article>
              ))}
            </section>
          </div>

          <section className="cv-sous-notes">
            <button type="button" className="cv-sous-notes-h" onClick={() => setBook2((x) => !x)} aria-expanded={book2}>
              <span className="ic"><Icon name="NotebookPen" size={16} /></span>
              <span className="t"><b>What I know about {brief.room}</b><i>{notes.length ? `${notes.length} thing${notes.length === 1 ? '' : 's'} you told me` : 'Tell me how you run things and I’ll remember'}{fav ? ` · You ask about ${fav === 'stock' ? 'inventory' : fav === 'comps' ? 'the register' : fav} most` : ''}</i></span>
              <Icon name={book2 ? 'ChevronDown' : 'ChevronRight'} size={16} />
            </button>
            {book2 && (
              <div className="cv-sous-notes-b">
                <form onSubmit={(e) => { e.preventDefault(); if (noteText.trim().length >= 3) { keep(noteText); setNoteText(''); } }}>
                  <input value={noteText} onChange={(e) => setNoteText(e.target.value)} maxLength={240} placeholder="We close Mondays. Never cut Jess. Call Bay Fish, don’t email." aria-label={`Tell ${SOUS.name} something to remember`} />
                  <Button variant="secondary" type="submit" disabled={noteText.trim().length < 3}>Remember</Button>
                </form>
                {notes.length > 0 && (
                  <ul>
                    {notes.map((n) => (
                      <li key={n.id}><span>{n.text}</span><button type="button" className="cv-sous-more" onClick={() => setNotes(notes.filter((x) => x.id !== n.id), 'Sous: forgot a note')} aria-label={`Forget: ${n.text}`}>Forget</button></li>
                    ))}
                  </ul>
                )}
                {local.facts.find((f) => f.id === 'learned') && <p className="cv-sous-notes-learned"><Icon name="BadgeCheck" size={14} />{local.facts.find((f) => f.id === 'learned').say} {local.facts.find((f) => f.id === 'learned').todo}</p>}
                <p className="fine">Everyone at {brief.room} who uses Coversight can see these. Say “remember that…” in the ask line to add one.</p>
              </div>
            )}
          </section>

          <section className="cv-pass-room">
            <p><b>{brief.room} right now.</b> {brief.headline}</p>
            <button type="button" className="cv-sous-more" onClick={() => setTeam((x) => !x)} aria-expanded={team}>{team ? 'Hide the team' : 'Who is on the team'}</button>
            {team && (
              <ul className="cv-sous-team">
                {agentTeam(local.facts, local.noticed, local.record).map((a) => (
                  <li key={a.page}>
                    <button type="button" className={a.page === me.agent.id ? 'on' : ''} onClick={() => leave(a.page)} title={a.job}>
                      <span className="ic"><Icon name={CV_PAGES[a.page]?.icon || 'MessageSquare'} size={15} /></span>
                      <span className="nm">{a.name}</span>
                      <span className="pg">{a.record?.wins ? `${money(Math.round(a.record.week))}/wk verified` : a.record?.testing ? `${a.record.testing} being tested` : CV_PAGES[a.page]?.title}</span>
                      {a.noticed > 0 && <span className="n" aria-label={`${a.noticed} noticed`}>{a.noticed}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <footer className="cv-pass-foot">
          <span>Everything here comes from {brief.room}&apos;s own records. Nothing is changed or sent without you.</span>
          {tools && <span>Engine: {!server ? 'built-in (browser preview)' : remote?.ai ? `${remote.model ?? 'AI'}, checked against the records` : 'built-in (no AI key on the server)'}</span>}
        </footer>
      </div>
    </>
  );
}
