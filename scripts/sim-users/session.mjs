// One simulated person doing one task in a real browser.
//
// Measures what a usability lab would: did they get there, how many presses
// and scrolls, presses that did nothing, dead ends (a denied or broken page,
// going back), small targets missed by a thumb, words they did not know, and
// whether the answer was on the first screen when they arrived. Time is
// "modelled human time" (reading at the person's speed, plus seconds per press
// and scroll, plus the real page load), clearly not a stopwatch on a person.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { DEVICES } from './personas.mjs';
import { decide, jargonIn, matchScore, rng, triedKey, words } from './decide.mjs';
import { auditPage, collectState } from './probe.mjs';

const ROLE_TAB = { owner: 'Owner', gm: 'GM', accountant: 'Accountant' };
// The demo tools (?tools=1) are the only way to view as GM or accountant without accounts; their chrome is hidden again.
const HIDE_TOOLS = '.cv-role, .seg[aria-label="View"] { display: none !important; }';

/** URL path to page id, the same rule as lib/pages.js pageFromPath (kept here so the script runs in plain Node). */
export function pageOf(url) {
  const parts = String(url || '/').split(/[?#]/)[0].replace(/\/+$/, '').split('/').filter(Boolean);
  if (!parts.length) return 'week';
  if (parts[0] === 'coverage') return 'summary';
  return parts[0];
}

/** Time until the page shows its content: not pending, a real amount of text in <main>, nothing marked busy. */
async function readyIn(page, since) {
  await page.waitForFunction(() => {
    const m = document.querySelector('#cv-main, main');
    return !document.documentElement.classList.contains('cv-pending') && m && m.innerText.length > 200 && !m.querySelector('[aria-busy="true"]');
  }, null, { timeout: 15000, polling: 50 }).catch(() => {});
  return Date.now() - since;
}

async function settle(page, ms = 350) {
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  await page.waitForFunction(() => !document.documentElement.classList.contains('cv-pending'), null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(ms);
}

/**
 * @param {object} o
 * @param {import('playwright').Browser} o.browser
 * @param {string} o.base           local app URL
 * @param {object} o.persona
 * @param {string} o.device          key of DEVICES
 * @param {object} o.task
 * @param {number} o.seed
 * @param {string} o.out             results folder (screens go in out/screens)
 * @param {Map} o.audits             page audits shared by every session in the run
 * @param {Function} [o.navigator]   optional LLM navigator (judge.mjs llmDecide)
 */
export async function runSession({ browser, base, persona, device, task, seed, out, audits, navigator }) {
  const dev = DEVICES[device];
  const random = rng(seed);
  const context = await browser.newContext({ viewport: dev.viewport, deviceScaleFactor: dev.deviceScaleFactor, isMobile: dev.isMobile, hasTouch: dev.hasTouch });
  const page = await context.newPage();
  const errors = [];
  // Resource failures are logged by URL instead (the console line has none). With no database every /api/ call answers 503
  // by design (the browser-only demo), so those are not errors here.
  page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 200)); });
  page.on('response', (res) => { const u = new URL(res.url()); if (res.status() >= 400 && !(res.status() === 503 && u.pathname.startsWith('/api/'))) errors.push(`HTTP ${res.status()} ${u.pathname}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e.message).slice(0, 200)}`));
  const shotsDir = join(out, 'screens');
  mkdirSync(shotsDir, { recursive: true });

  const r = {
    id: `${persona.id}|${device}|${task.id}|${seed}`,
    persona: persona.id, role: persona.role, device, task: task.id, seed,
    success: false, gaveUp: false, outOfPatience: false, answerBelowFold: false, arrivedHidden: false,
    actions: 0, clicks: 0, scrolls: 0, deadClicks: 0, deadEnds: 0, backs: 0, searched: false, menuOpened: false,
    thumbMisses: 0, blockedClicks: 0, wrongTurns: 0,
    path: [], steps: [], confusing: [], humanSeconds: 0, ready: [], errors: [], stuckShot: null,
  };
  const memory = { clicked: new Set(), closedDialog: false, navScrolled: false, scrolls: 0, searched: false, menuOpened: false, wentBack: false, path: r.path, onDonePage: false, desperate: false };
  const tap = dev.hasTouch ? 2 : 1.5;

  try {
    // Arrive as this person.
    const t0 = Date.now();
    if (persona.role !== 'owner') {
      // The view-as switch only shows on wide screens: pick the role wide, then go back to the person's screen size.
      if (dev.viewport.width < 1200) await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${base}/?tools=1`, { waitUntil: 'domcontentloaded' });
      await settle(page);
      await page.click(`.cv-role button:has-text("${ROLE_TAB[persona.role]}")`, { timeout: 8000 });
      await settle(page);
      if (dev.viewport.width < 1200) { await page.setViewportSize(dev.viewport); await settle(page, 200); }
      await page.addStyleTag({ content: HIDE_TOOLS });
      if (task.from !== 'home') { await page.evaluate((p) => window.next.router.push(p), `/${task.from}`); await settle(page); }
    } else {
      await page.goto(`${base}/${task.from === 'home' ? '' : task.from}`, { waitUntil: 'commit' });
      r.ready.push({ page: pageOf(page.url()), ms: await readyIn(page, t0), first: true });
      await settle(page);
    }

    let stateBefore = null;
    for (let step = 0; step <= persona.patience + 2; step++) {
      const state = await page.evaluate(collectState);
      const pid = pageOf(state.url);
      if (r.path[r.path.length - 1] !== pid) {
        r.path.push(pid);
        if (r.path.length > 1 && !task.done.includes(pid)) r.wrongTurns++;
      }
      // Measure each page once per device and role, with a first-screen picture.
      const key = `${pid}|${device}|${persona.role}`;
      if (!audits.has(key) && !state.denied) {
        audits.set(key, { pending: true });
        const a = await page.evaluate(auditPage, dev.hasTouch);
        const shot = join('screens', `${pid}-${device}-${persona.role}.png`);
        await page.screenshot({ path: join(out, shot) });
        audits.set(key, { page: pid, device, role: persona.role, shot, ...a });
      }
      // Reading this screen costs time: the words they take in, at their speed.
      r.humanSeconds += (Math.min(persona.readWords, state.wordsInView) / persona.wpm) * 60;

      if (state.denied || state.crashed) { r.deadEnds++; r.steps.push({ at: pid, did: state.denied ? 'hit a page their role cannot open' : 'page crashed' }); }

      // Done?
      const onDone = task.done.includes(pid) && !state.denied && !state.crashed;
      memory.onDonePage = onDone;
      if (!task.act && onDone) {
        if (!task.see || task.see.test(state.textInView)) { r.success = true; r.answerBelowFold = memory.scrolls > 0 && r.arrivedHidden; break; }
        if (!r.arrivedHidden) { r.arrivedHidden = true; r.steps.push({ at: pid, did: 'arrived, but the answer is not on the first screen' }); }
      }
      if (task.act && stateBefore && step > 0) {
        const answered = state.dialogs.length > stateBefore.dialogs.length || state.toasts.join('|') !== stateBefore.toasts.join('|') || state.sig !== stateBefore.sig;
        const opensOk = !task.opens || task.opens.test(`${state.dialogs.join(' ')} ${state.textInView}`);
        if (answered && opensOk && !state.denied && !state.crashed && (onDone || task.opens) && r.lastWasClick) { r.success = true; break; }
      }

      if (r.actions >= persona.patience) { r.outOfPatience = true; break; }
      memory.desperate = r.actions >= persona.patience - 2;

      const move = navigator ? await navigator({ page, state, task, persona, memory, device }) : decide({ state, task, persona, memory, random });
      r.actions++;
      r.lastWasClick = false;
      stateBefore = state;
      if (move.kind === 'give-up') { r.gaveUp = true; r.steps.push({ at: pid, did: `gave up: ${move.why}` }); break; }

      if (move.kind === 'click' || move.kind === 'menu' || move.kind === 'explore') {
        const c = move.control;
        // A thumb on a small target: sometimes it misses.
        if (persona.fat && dev.hasTouch && Math.min(c.w, c.h) < 32 && random() < 0.3) {
          r.thumbMisses++;
          r.humanSeconds += tap;
          r.steps.push({ at: pid, did: `missed a small target: "${c.name.slice(0, 40)}" (${c.w}x${c.h})` });
          continue;
        }
        const j = jargonIn(c.name);
        if (j.length) r.confusing.push({ label: c.name.slice(0, 80), words: j, page: pid });
        memory.clicked.add(triedKey(state.url, c));
        memory.closedDialog = false;
        if (move.kind === 'menu') memory.menuOpened = true;
        const t1 = Date.now();
        const fromPath = new URL(page.url()).pathname;
        try {
          await page.click(`[data-sim="${c.id}"]`, { timeout: 2500 });
          if (c.tag === 'a') await page.waitForURL((u) => u.pathname !== fromPath, { timeout: 1500 }).catch(() => {});
          if (new URL(page.url()).pathname !== fromPath) {
            const ms = await readyIn(page, t1);
            if (new URL(page.url()).pathname !== fromPath) r.ready.push({ page: pageOf(page.url()), ms });
          }
        } catch (e) {
          r.blockedClicks++; if (process.env.SIM_DEBUG) console.log(String(e.message).split("\n").filter((l) => /intercept|not visible|outside|detached|stable/.test(l)).slice(0, 3).join(" | "));
          const by = /<([a-z]+)[^>]*?(?:class="([^"]*)")?[^>]*> (?:from <[^>]+> subtree )?intercepts pointer events/.exec(String(e.message));
          r.steps.push({ at: pid, did: `could not press "${c.name.slice(0, 40)}" (${by ? `covered by <${by[1]}${by[2] ? ' class="' + by[2].slice(0, 40) + '"' : ''}>` : 'covered or moved'})` });
          continue;
        }
        await settle(page);
        r.clicks++;
        r.lastWasClick = true;
        r.humanSeconds += tap + (Date.now() - t1) / 1000;
        const after = (await page.evaluate(collectState)).sig;
        const dead = after === state.sig;
        if (dead) r.deadClicks++;
        r.steps.push({ at: pid, did: `${move.kind === 'click' ? 'pressed' : move.kind === 'menu' ? 'opened the menu' : 'opened a menu group'} "${c.name.slice(0, 60)}"${dead ? ' (nothing happened)' : ''}`, why: move.why, score: move.score });
      } else if (move.kind === 'scroll') {
        memory.scrolls++;
        r.scrolls++;
        r.humanSeconds += 1;
        await page.evaluate(() => { const m = document.querySelector('#cv-main'); const s = m && m.scrollHeight > m.clientHeight + 2 ? m : (document.scrollingElement || document.documentElement); s.scrollBy(0, s.clientHeight * 0.8); });
        await page.waitForTimeout(250);
        r.steps.push({ at: pid, did: 'scrolled down' });
      } else if (move.kind === 'close') {
        memory.closedDialog = true;
        r.humanSeconds += tap;
        await page.keyboard.press('Escape');
        await page.waitForTimeout(250);
        const still = await page.evaluate(() => [...document.querySelectorAll('[role=dialog], dialog[open]')].some((d) => d.getBoundingClientRect().width > 0));
        if (still) {
          const closeBtn = await page.$('[role=dialog] button[aria-label*="lose" i], dialog[open] button[aria-label*="lose" i]');
          if (closeBtn) await closeBtn.click({ timeout: 2000 }).catch(() => {});
          await page.waitForTimeout(250);
        }
        r.steps.push({ at: pid, did: still ? 'closed the panel (Escape did not close it)' : 'closed the panel' });
      } else if (move.kind === 'scroll-nav') {
        memory.navScrolled = true;
        r.scrolls++;
        r.humanSeconds += 1;
        await page.evaluate(() => {
          const item = [...document.querySelectorAll('nav a, aside a, nav button, aside button')].find((e) => e.getBoundingClientRect().top > window.innerHeight - 4);
          for (let e = item?.parentElement; e; e = e.parentElement) if (e.scrollHeight > e.clientHeight + 2 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) { e.scrollBy(0, e.clientHeight * 0.7); return; }
        });
        await page.waitForTimeout(250);
        r.steps.push({ at: pid, did: 'scrolled the menu (items were below the screen)' });
      } else if (move.kind === 'search') {
        memory.searched = true;
        r.searched = true;
        r.humanSeconds += 6;
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
        await page.waitForTimeout(300);
        await page.keyboard.type(move.query, { delay: 30 });
        await page.waitForTimeout(400);
        const options = await page.$$eval('[role=dialog] [role=option], [role=dialog] button, [role=dialog] a[href]', (els) => els.map((e, i) => { e.setAttribute('data-sim-opt', String(i)); return (e.getAttribute('aria-label') || e.innerText || '').replace(/\s+/g, ' ').trim(); }));
        const best = options.map((n, i) => ({ n, i, s: matchScore(n, task.words) })).filter((o) => o.s > 0).sort((a, b) => b.s - a.s)[0];
        if (best) {
          await page.click(`[data-sim-opt="${best.i}"]`, { timeout: 2500 }).catch(() => {});
          await settle(page);
          r.clicks++;
          r.steps.push({ at: pid, did: `searched "${move.query}" and picked "${best.n.slice(0, 50)}"` });
        } else {
          await page.keyboard.press('Escape');
          r.steps.push({ at: pid, did: `searched "${move.query}": nothing useful (${options.length} results)` });
        }
      } else if (move.kind === 'back') {
        memory.wentBack = true;
        r.backs++;
        r.deadEnds++;
        r.humanSeconds += tap;
        await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
        await settle(page);
        r.steps.push({ at: pid, did: 'went back' });
      }
    }
    if (!r.success) {
      r.gaveUp = r.gaveUp || !r.outOfPatience;
      const shot = join('screens', `stuck-${persona.id}-${device}-${task.id}-${seed}.png`);
      await page.screenshot({ path: join(out, shot) }).catch(() => {});
      r.stuckShot = shot;
    }
  } catch (e) {
    r.error = String(e.message || e).slice(0, 300);
  } finally {
    r.errors = [...new Set(errors)].slice(0, 10);
    r.humanSeconds = Math.round(r.humanSeconds * 10) / 10;
    delete r.lastWasClick;
    await context.close().catch(() => {});
  }
  return r;
}

export { words };
