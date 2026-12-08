// Turns a run into ranked findings: findings.json, report.md and report.html.
//
// Every finding says where it came from: "measured" (counted from the
// sessions and page checks) or "judge" (a screenshot read in character by the
// model, or by a Claude Code session when no key was set). Rank = how bad
// (blocker 8, major 4, minor 2, polish 1) x how many people it reached, with
// the every-day pages (Today, Service, Data) weighted up because they are used
// most.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { DEVICES, PERSONAS } from './personas.mjs';
import { TASKS } from './tasks.mjs';
import { jargonIn } from './decide.mjs';

const SEV = { blocker: 8, major: 4, minor: 2, polish: 1 };
const EVERY_DAY = new Set(['today', 'service', 'inputs', 'week']);
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pct = (n, d) => (d ? Math.round((n / d) * 100) : 0);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const touch = (d) => DEVICES[d]?.hasTouch;

function load(out) {
  const sessions = readFileSync(join(out, 'sessions.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const pages = existsSync(join(out, 'pages.json')) ? JSON.parse(readFileSync(join(out, 'pages.json'), 'utf8')) : [];
  const judgments = existsSync(join(out, 'judgments.json')) ? JSON.parse(readFileSync(join(out, 'judgments.json'), 'utf8')) : [];
  const run = existsSync(join(out, 'run.json')) ? JSON.parse(readFileSync(join(out, 'run.json'), 'utf8')) : {};
  return { sessions, pages, judgments, run };
}

export function summarize(sessions) {
  const tasks = TASKS.map((t) => {
    const s = sessions.filter((x) => x.task === t.id);
    if (!s.length) return null;
    const ok = s.filter((x) => x.success);
    const ends = {};
    for (const x of s.filter((y) => !y.success)) { const e = x.path[x.path.length - 1] || '?'; ends[e] = (ends[e] || 0) + 1; }
    const phone = s.filter((x) => touch(x.device));
    const desk = s.filter((x) => !touch(x.device));
    return {
      id: t.id, goal: t.goal, n: s.length, ok: ok.length, rate: pct(ok.length, s.length),
      phoneRate: phone.length ? pct(phone.filter((x) => x.success).length, phone.length) : null,
      deskRate: desk.length ? pct(desk.filter((x) => x.success).length, desk.length) : null,
      presses: median(ok.map((x) => x.clicks)), actions: median(ok.map((x) => x.actions)), seconds: Math.round(median(ok.map((x) => x.humanSeconds))),
      hidden: pct(s.filter((x) => x.arrivedHidden).length, s.length),
      ends: Object.entries(ends).sort((a, b) => b[1] - a[1]),
      words: t.words,
    };
  }).filter(Boolean);
  const personas = PERSONAS.map((p) => {
    const s = sessions.filter((x) => x.persona === p.id);
    if (!s.length) return null;
    return { id: p.id, name: p.name, role: p.role, n: s.length, rate: pct(s.filter((x) => x.success).length, s.length), deadClicks: s.reduce((a, x) => a + x.deadClicks, 0), misses: s.reduce((a, x) => a + x.thumbMisses, 0), seconds: Math.round(median(s.filter((x) => x.success).map((x) => x.humanSeconds))) };
  }).filter(Boolean);
  return { tasks, personas };
}

export function findingsFrom({ sessions, pages, judgments }) {
  const F = [];
  const visits = new Map();
  for (const r of sessions) for (const p of new Set(r.path)) visits.set(p, (visits.get(p) || 0) + 1);
  const add = (f) => {
    const reach = f.affected ?? 1;
    const weight = (f.pages || []).some((p) => EVERY_DAY.has(p)) ? 1.5 : 1;
    F.push({ ...f, severityLabel: f.severity, score: Math.round(SEV[f.severity] * (1 + Math.log2(1 + reach)) * weight * 10) / 10 });
  };
  const { tasks } = summarize(sessions);

  // 1. Tasks people could not finish.
  for (const t of tasks) {
    const fail = 100 - t.rate;
    if (fail < 20) continue;
    const s = sessions.filter((x) => x.task === t.id && !x.success);
    const who = [...new Set(s.map((x) => x.persona))];
    const last = s.flatMap((x) => x.steps.slice(-2).map((st) => st.did));
    const common = Object.entries(last.reduce((a, d) => ((a[d] = (a[d] || 0) + 1), a), {})).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([d, n]) => `${d} (${n})`);
    const gaveUpAtStart = s.filter((x) => x.path.length <= 1).length;
    const split = t.phoneRate != null && t.deskRate != null ? ` Phone ${t.phoneRate}% done, desktop ${t.deskRate}%.` : '';
    add({
      kind: 'task', category: 'navigation', severity: fail >= 50 ? 'blocker' : 'major', source: 'measured',
      title: `"${t.goal}": ${fail}% of simulated people could not do it`,
      detail: `${s.length} of ${t.n} sessions failed.${split} ${gaveUpAtStart ? `${gaveUpAtStart} never left the first page they opened.` : ''} Where they ended: ${t.ends.map(([p, n]) => `${p} (${n})`).join(', ')}. Last steps: ${common.join('; ')}.`,
      fix: gaveUpAtStart > s.length / 2
        ? `Nothing on the first screen uses the words people reach for here (${t.words.slice(0, 5).join(', ')}). Give the way there a plain label they would say out loud, visible without opening a menu.`
        : 'Look at where they ended and the last steps: the label they pressed promised the answer, so the answer (or a direct way to it) should be on that page.',
      pages: TASKS.find((x) => x.id === t.id).done, personas: who, affected: s.length, of: t.n,
    });
  }

  // 2. Got there, but the answer was not on the first screen.
  for (const t of tasks) {
    const s = sessions.filter((x) => x.task === t.id && x.arrivedHidden);
    if (s.length < 2 || pct(s.length, t.n) < 25) continue;
    add({
      kind: 'below-fold', category: 'layout', severity: 'major', source: 'measured',
      title: `The answer to "${t.goal}" is below the first screen`,
      detail: `${s.length} of ${t.n} people reached the right page but could not see the answer without scrolling (${s.filter((x) => touch(x.device)).length} on touch devices). ${s.filter((x) => !x.success).length} of them never found it.`,
      fix: 'Move the one number or sentence that answers this to the top of the page, with the detail behind a tap.',
      pages: [...new Set(s.map((x) => x.path[x.path.length - 1]))], personas: [...new Set(s.map((x) => x.persona))], affected: s.length, of: t.n,
    });
  }

  // 3. Wrong turns: where people looking for something went instead.
  for (const t of tasks) {
    const wrong = {};
    for (const x of sessions.filter((y) => y.task === t.id)) for (const p of x.path.slice(1)) if (!TASKS.find((k) => k.id === t.id).done.includes(p)) wrong[p] = (wrong[p] || 0) + 1;
    const top = Object.entries(wrong).sort((a, b) => b[1] - a[1])[0];
    if (!top || top[1] < Math.max(3, t.n * 0.3)) continue;
    add({
      kind: 'wrong-turn', category: 'navigation', severity: 'minor', source: 'measured',
      title: `People looking for "${t.goal}" went to ${top[0]} first`,
      detail: `${top[1]} of ${t.n} sessions opened ${top[0]} on the way. Its label matched their words better than the right page's did.`,
      fix: `Either answer this on ${top[0]} (fix in place) or link straight to it from there.`,
      pages: [top[0]], affected: top[1], of: t.n,
    });
  }

  // 4. Presses that did nothing.
  const dead = {};
  for (const r of sessions) for (const st of r.steps) if (st.did.endsWith('(nothing happened)')) { const k = `${st.at}|${st.did.replace(/^pressed |^opened a menu group |^opened the menu /, '').replace(' (nothing happened)', '')}`; dead[k] = (dead[k] || 0) + 1; }
  for (const [k, n] of Object.entries(dead).sort((a, b) => b[1] - a[1]).slice(0, 12)) {
    if (n < 2) continue;
    const [page, label] = k.split('|');
    add({ kind: 'dead-click', category: 'understanding', severity: n >= 8 ? 'major' : 'minor', source: 'measured', title: `Pressing ${label} on ${page} looked like it did nothing`, detail: `${n} presses changed nothing the person could see (same page, same text, nothing opened).`, fix: 'Give the press a visible answer (open, move, or say what happened), or make it look like it is not pressable.', pages: [page], affected: n });
  }

  // 5. Page checks: reading load, buttons, accessibility.
  const byPage = new Map();
  for (const a of pages) { if (!byPage.has(a.page)) byPage.set(a.page, []); byPage.get(a.page).push(a); }
  // Things on most pages belong to the app's frame (top bar, menu, money-label legend): one app-wide finding, not one per page.
  const often = (lists) => { const n = {}; for (const l of lists) for (const x of new Set(l)) n[x] = (n[x] || 0) + 1; return new Set(Object.keys(n).filter((k) => n[k] >= Math.max(3, lists.length * 0.5))); };
  const label = (t) => t.replace(/ \(\d+x\d+\)$/, '');
  const shellTargets = often([...byPage.values()].map((l) => l.filter((a) => touch(a.device)).flatMap((a) => a.smallTargets.map(label))));
  const shellJargon = often([...byPage.values()].map((l) => l.flatMap((a) => jargonIn(a.text))));
  if (shellTargets.size) add({ kind: 'targets', category: 'accessibility', severity: 'major', source: 'measured', title: `On every page, ${shellTargets.size} controls in the frame are too small to tap with a thumb`, detail: `Under 44 px on phones, on most pages: ${[...shellTargets].slice(0, 8).join('; ')}.`, fix: 'Give the top bar and menu controls at least a 44 px touch area on phones (padding, not bigger text).', pages: ['all pages'], affected: sessions.filter((x) => touch(x.device)).length });
  if (shellJargon.size) add({ kind: 'jargon', category: 'wording', severity: 'minor', source: 'measured', title: `On most pages: words a restaurant person would not use: ${[...shellJargon].join(', ')}`, detail: 'They come from parts shared by every page (for example the money-label legend or menu). Low-reading personas skip labels with words they do not know.', fix: 'Swap for everyday words, or show the plain word first with the term behind a tap.', pages: ['all pages'], affected: sessions.length });
  // How long a page takes to show its content, from the sessions.
  const ready = {};
  for (const r of sessions) for (const x of r.ready || []) (ready[x.page] = ready[x.page] || []).push(x.ms);
  const slow = Object.entries(ready).map(([p, ms]) => [p, median(ms), ms.length]).filter(([, m, n]) => m > 2500 && n >= 2).sort((a, b) => b[1] - a[1]);
  if (slow.length) add({ kind: 'slow', category: 'performance', severity: slow.some(([p]) => EVERY_DAY.has(p)) ? 'major' : 'minor', source: 'measured', title: `${slow.length} page${slow.length > 1 ? 's take' : ' takes'} over 2.5 s to show their content`, detail: `Median time to content on a local production build: ${slow.slice(0, 8).map(([p, m]) => `${p} ${(m / 1000).toFixed(1)} s`).join(', ')}. A phone on restaurant Wi-Fi is slower.`, fix: 'Draw the answer first and compute the rest after (Covercast work off the main thread).', pages: slow.map(([p]) => p), affected: slow.reduce((a, [, , n]) => a + n, 0) });
  for (const [page, list] of byPage) {
    const reach = visits.get(page) || 1;
    const ph = list.filter((a) => touch(a.device));
    const dk = list.filter((a) => !touch(a.device));
    const worst = (arr, k) => arr.reduce((m, a) => (a[k] > (m?.[k] ?? -1) ? a : m), null);
    const wd = worst(dk, 'wordsFirstScreen'); const wp = worst(ph, 'wordsFirstScreen');
    if ((wd && wd.wordsFirstScreen > 160) || (wp && wp.wordsFirstScreen > 90)) {
      const n = Math.max(wd?.wordsFirstScreen || 0, wp?.wordsFirstScreen || 0);
      add({ kind: 'reading', category: 'understanding', severity: n > 220 ? 'major' : 'minor', source: 'measured', title: `${page}: too much to read on the first screen`, detail: `${wd ? `${wd.wordsFirstScreen} words on desktop` : ''}${wd && wp ? ', ' : ''}${wp ? `${wp.wordsFirstScreen} on a phone` : ''}. Low-reading personas take in 10 to 25 words before acting.`, fix: 'Cut to a headline, one number per item and one action; put the rest behind a tap (visuals over text).', pages: [page], affected: reach });
    }
    const nd = worst(list, 'numbersFirstScreen');
    if (nd && nd.numbersFirstScreen > 18) add({ kind: 'numbers', category: 'visuals', severity: 'minor', source: 'measured', title: `${page}: ${nd.numbersFirstScreen} numbers on the first screen`, detail: `On ${DEVICES[nd.device].label}. The rule is one number per item.`, fix: 'Keep the one number that answers each item; turn the rest into a labeled visual or move it behind a tap.', pages: [page], affected: reach });
    const pr = worst(list, 'primaryFirstScreen');
    if (pr && pr.primaryFirstScreen > 1) add({ kind: 'primary', category: 'layout', severity: 'minor', source: 'measured', title: `${page}: ${pr.primaryFirstScreen} filled main buttons on one screen`, detail: `On ${DEVICES[pr.device].label}. With more than one, people cannot tell which is the next step.`, fix: 'Keep one filled button for the main action; make the others quiet.', pages: [page], affected: reach });
    const ox = list.filter((a) => a.overflowX);
    if (ox.length) add({ kind: 'overflow', category: 'layout', severity: ox.some((a) => touch(a.device)) ? 'major' : 'minor', source: 'measured', title: `${page}: the page scrolls sideways`, detail: `On ${ox.map((a) => DEVICES[a.device].label).join(', ')}.`, fix: 'Find the element wider than the screen (often a table or chart) and let it wrap or scroll inside its own box.', pages: [page], affected: reach });
    const st = worst(ph, 'smallTargetCount');
    const own = st ? st.smallTargets.filter((t) => !shellTargets.has(label(t))) : [];
    if (own.length >= 4) add({ kind: 'targets', category: 'accessibility', severity: EVERY_DAY.has(page) && own.length >= 10 ? 'major' : 'minor', source: 'measured', title: `${page}: ${own.length}${st.smallTargets.length >= 40 ? '+' : ''} things on the page too small to tap with a thumb`, detail: `Under 44 px on ${DEVICES[st.device].label}: ${own.slice(0, 6).join('; ')}.`, fix: 'Give tappable things at least a 44 px touch area on phones (padding, not bigger text).', pages: [page], affected: reach });
    const lc = worst(list, 'lowContrastCount');
    if (lc && lc.lowContrastCount >= 3) add({ kind: 'contrast', category: 'accessibility', severity: lc.lowContrastCount >= 10 ? 'major' : 'minor', source: 'measured', title: `${page}: ${lc.lowContrastCount} pieces of text are hard to read (low contrast)`, detail: `Below WCAG AA: ${lc.lowContrast.slice(0, 5).join('; ')}.`, fix: 'Use the text-safe colour tokens from DESIGN.md for small text.', pages: [page], affected: reach });
    const un = list.reduce((m, a) => (a.unnamed.length > (m?.unnamed.length ?? -1) ? a : m), null);
    const unN = un ? un.unnamed.length : 0;
    if (unN) add({ kind: 'unnamed', category: 'accessibility', severity: 'minor', source: 'measured', title: `${page}: ${unN} buttons or links with no name for screen readers`, detail: un.unnamed.slice(0, 6).join(', '), fix: 'Add an aria-label saying what it does.', pages: [page], affected: reach });
    const inp = Math.max(...list.map((a) => a.inputsNoLabel));
    if (inp) add({ kind: 'labels', category: 'accessibility', severity: 'minor', source: 'measured', title: `${page}: ${inp} form fields with no label`, detail: 'A field with no label is read out as "edit text".', fix: 'Wrap each field in a <label> or give it aria-label.', pages: [page], affected: reach });
    const charts = Math.max(...list.map((a) => a.chartsUnlabeled));
    if (charts) add({ kind: 'charts', category: 'accessibility', severity: 'polish', source: 'measured', title: `${page}: ${charts} charts with no text description`, detail: 'Screen readers skip them or read out shapes.', fix: 'Give each chart role="img" and an aria-label that says its one takeaway.', pages: [page], affected: reach });
    const tiny = Math.max(...list.map((a) => a.tinyText));
    if (tiny >= 5) add({ kind: 'tiny', category: 'accessibility', severity: 'minor', source: 'measured', title: `${page}: ${tiny} pieces of text smaller than 12 px`, detail: 'Hard to read for older owners and on phones.', fix: 'Use the smallest size in app/system.css, nothing below it.', pages: [page], affected: reach });
    // Jargon anywhere on the page.
    const jw = {};
    for (const a of list) for (const w of jargonIn(a.text)) if (!shellJargon.has(w)) jw[w] = (jw[w] || 0) + 1;
    const jl = Object.keys(jw);
    if (jl.length) add({ kind: 'jargon', category: 'wording', severity: jl.length >= 4 && EVERY_DAY.has(page) ? 'major' : 'minor', source: 'measured', title: `${page}: words a restaurant person would not use: ${jl.slice(0, 6).join(', ')}`, detail: 'Low-reading personas skip labels with words they do not know, even when the label was the right way to go.', fix: 'Swap for everyday words (the 8-year-old test), or put the plain word first and the term behind a tap.', pages: [page], affected: reach });
  }

  // 6. Errors in the browser console.
  const errs = {};
  for (const r of sessions) for (const e of r.errors) { const k = e.replace(/\d+/g, 'N').slice(0, 140); if (!errs[k]) errs[k] = { n: 0, pages: new Set() }; errs[k].n++; r.path.forEach((p) => errs[k].pages.add(p)); }
  for (const [e, { n, pages: ps }] of Object.entries(errs).sort((a, b) => b[1].n - a[1].n).slice(0, 6)) {
    add({ kind: 'error', category: 'reliability', severity: /pageerror/.test(e) ? 'major' : 'minor', source: 'measured', title: `Browser error in ${n} sessions`, detail: e, fix: 'Reproduce on the pages listed and fix the cause; a quiet error today is a blank card tomorrow.', pages: [...ps].slice(0, 5), affected: n });
  }

  // 7. Small targets missed by a thumb during tasks.
  const miss = {};
  for (const r of sessions) for (const st of r.steps) if (st.did.startsWith('missed a small target')) { const k = `${st.at}|${st.did.replace('missed a small target: ', '')}`; miss[k] = (miss[k] || 0) + 1; }
  for (const [k, n] of Object.entries(miss).sort((a, b) => b[1] - a[1]).slice(0, 6)) {
    if (n < 2) continue;
    const [page, label] = k.split('|');
    add({ kind: 'thumb', category: 'accessibility', severity: 'minor', source: 'measured', title: `Thumbs missed ${label} on ${page}`, detail: `${n} misses by tired or older people on touch screens.`, fix: 'At least 44 px to tap on phones.', pages: [page], affected: n });
  }

  // 8. The screenshot judge, in character.
  for (const j of judgments) {
    for (const is of j.issues || []) {
      add({ kind: 'judge', category: is.area, severity: is.severity, source: 'judge', title: `${j.page}: ${is.problem}`, detail: `${PERSONAS.find((p) => p.id === j.persona)?.name || j.persona} on ${DEVICES[j.device]?.label || j.device}${is.quote ? `, about "${is.quote}"` : ''}.${j.stuck ? ' (where they got stuck)' : ''} Judged by ${j.by || 'model'}.`, fix: is.fix, pages: [j.page], personas: [j.persona], affected: visits.get(j.page) || 1, shot: j.shot });
    }
  }
  return F.sort((a, b) => b.score - a.score).map((f, i) => ({ rank: i + 1, ...f }));
}

export function buildReport(out) {
  const data = load(out);
  const findings = findingsFrom(data);
  const sum = summarize(data.sessions);
  const s = data.sessions;
  const head = {
    sessions: s.length,
    done: pct(s.filter((x) => x.success).length, s.length),
    phone: pct(s.filter((x) => touch(x.device) && x.success).length, s.filter((x) => touch(x.device)).length),
    desk: pct(s.filter((x) => !touch(x.device) && x.success).length, s.filter((x) => !touch(x.device)).length),
    presses: median(s.filter((x) => x.success).map((x) => x.clicks)),
    seconds: Math.round(median(s.filter((x) => x.success).map((x) => x.humanSeconds))),
    deadClicks: s.reduce((a, x) => a + x.deadClicks, 0),
    deadEnds: s.reduce((a, x) => a + x.deadEnds, 0),
    pages: new Set(data.pages.map((p) => p.page)).size,
    judged: data.judgments.length,
    judgeBy: [...new Set(data.judgments.map((j) => j.by).filter(Boolean))].join(', ') || null,
  };
  writeFileSync(join(out, 'findings.json'), JSON.stringify({ head, tasks: sum.tasks, personas: sum.personas, findings }, null, 1));
  writeFileSync(join(out, 'report.md'), markdown(head, sum, findings, data));
  writeFileSync(join(out, 'report.html'), html(head, sum, findings, data));
  return { head, findings };
}

function markdown(head, sum, findings, data) {
  const L = [];
  L.push('# Simulated users: findings', '');
  L.push(`${head.sessions} sessions by ${sum.personas.length} restaurant personas on ${head.pages} pages. ${head.done}% finished their task (phone ${head.phone}%, desktop ${head.desk}%). Median ${head.presses} presses and ${head.seconds} s of modelled human time when they did.`, '');
  L.push(`Screenshot judge: ${head.judged ? `${head.judged} screens, by ${head.judgeBy}` : 'off (no key); measured findings only'}.`, '');
  L.push('## Ranked findings', '');
  for (const f of findings.slice(0, 40)) L.push(`${f.rank}. **[${f.severity}] ${f.title}** (${f.category}, ${f.source}). ${f.detail} *Fix:* ${f.fix}`);
  L.push('', '## Tasks', '', '| Task | Sessions | Done | Phone | Desktop | Presses | Seconds | Answer below first screen |', '|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const t of [...sum.tasks].sort((a, b) => a.rate - b.rate)) L.push(`| ${t.goal} | ${t.n} | ${t.rate}% | ${t.phoneRate ?? '-'}% | ${t.deskRate ?? '-'}% | ${t.presses} | ${t.seconds} | ${t.hidden}% |`);
  L.push('', '## People', '', '| Persona | Role | Sessions | Done | Dead presses | Thumb misses | Seconds |', '|---|---|---:|---:|---:|---:|---:|');
  for (const p of sum.personas) L.push(`| ${p.name} | ${p.role} | ${p.n} | ${p.rate}% | ${p.deadClicks} | ${p.misses} | ${p.seconds} |`);
  L.push('', 'Modelled human time = reading at the persona\'s speed + 1.5 s per press (2 s on touch) + 1 s per scroll + real page load. It ranks tasks against each other; it is not a stopwatch on a person.');
  return L.join('\n') + '\n';
}

function html(head, sum, findings, data) {
  const chip = (sev) => `<span class="sev sev-${sev}">${sev}</span>`;
  const bar = (v) => `<span class="bar"><i style="width:${v}%" class="${v >= 80 ? 'good' : v >= 50 ? 'warn' : 'bad'}"></i></span><b>${v}%</b>`;
  const cats = findings.reduce((a, f) => ((a[f.category] = (a[f.category] || 0) + 1), a), {});
  const judgedPages = data.judgments.filter((j) => j.scores);
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Simulated users: findings</title>
<style>
:root{--ink:#1d2433;--muted:#5d6577;--line:#e6e1d8;--bg:#faf7f2;--card:#fff;--primary:#e8693a;--good:#2f8a55;--warn:#b7791f;--bad:#c0392b}
*{box-sizing:border-box}body{margin:0;font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;color:var(--ink);background:var(--bg)}
main{max-width:1080px;margin:0 auto;padding:32px 20px 64px}h1{font-size:34px;line-height:1.15;margin:0 0 8px}h2{font-size:22px;margin:40px 0 12px}
.sub{color:var(--muted);margin:0 0 24px}.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.tile{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px}.tile b{display:block;font-size:30px}.tile span{color:var(--muted);font-size:14px}
.f{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin:0 0 10px}.f h3{font-size:17px;margin:4px 0 6px}.f p{margin:4px 0;color:var(--muted)}.f .fix{color:var(--ink)}
.meta{font-size:13px;color:var(--muted)}.sev{font-size:12px;font-weight:700;border-radius:999px;padding:2px 9px;margin-right:6px}
.sev-blocker{background:#fbe3e0;color:var(--bad)}.sev-major{background:#fdf0dc;color:#8a5a12}.sev-minor{background:#eef0f4;color:#3d4556}.sev-polish{background:#eef0f4;color:var(--muted)}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden;font-size:14px}th,td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:middle}th{color:var(--muted);font-weight:600}
.bar{display:inline-block;width:80px;height:8px;background:#eee;border-radius:4px;margin-right:6px;vertical-align:middle}.bar i{display:block;height:100%;border-radius:4px}.bar .good{background:var(--good)}.bar .warn{background:var(--warn)}.bar .bad{background:var(--bad)}
.shots{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}.shots figure{margin:0;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:8px}.shots img{width:100%;border-radius:8px;border:1px solid var(--line)}.shots figcaption{font-size:13px;color:var(--muted)}
.note{font-size:13px;color:var(--muted)}details summary{cursor:pointer;color:var(--primary);font-weight:600}
</style></head><body><main>
<h1>${head.done}% of simulated restaurant people finished their task</h1>
<p class="sub">${head.sessions} sessions by ${sum.personas.length} personas (owner, GM, floor manager, accountant) on phones, tablets and laptops, across ${head.pages} pages of a local build with the sample group. Screenshot judge: ${head.judged ? `${head.judged} screens judged in character by ${esc(head.judgeBy)}` : 'off for this run (measured findings only)'}.</p>
<div class="tiles">
<div class="tile"><b>${head.phone}%</b><span>done on phone or tablet</span></div>
<div class="tile"><b>${head.desk}%</b><span>done on desktop</span></div>
<div class="tile"><b>${head.presses}</b><span>median presses when done</span></div>
<div class="tile"><b>${head.seconds}s</b><span>median modelled time when done</span></div>
<div class="tile"><b>${head.deadClicks}</b><span>presses that did nothing visible</span></div>
<div class="tile"><b>${findings.length}</b><span>findings (${Object.entries(cats).map(([k, v]) => `${v} ${k}`).join(', ')})</span></div>
</div>
<h2>Fix these first</h2>
${findings.slice(0, 30).map((f) => `<div class="f"><div class="meta">#${f.rank} ${chip(f.severity)}${esc(f.category)} · ${f.source === 'judge' ? 'screenshot judge' : 'measured'}${f.pages?.length ? ` · ${esc(f.pages.join(', '))}` : ''}</div><h3>${esc(f.title)}</h3><p>${esc(f.detail)}</p><p class="fix"><b>Fix:</b> ${esc(f.fix)}</p></div>`).join('\n')}
${findings.length > 30 ? `<details><summary>${findings.length - 30} more findings</summary>${findings.slice(30).map((f) => `<div class="f"><div class="meta">#${f.rank} ${chip(f.severity)}${esc(f.category)} · ${f.pages?.join(', ') || ''}</div><h3>${esc(f.title)}</h3><p>${esc(f.detail)}</p><p class="fix"><b>Fix:</b> ${esc(f.fix)}</p></div>`).join('')}</details>` : ''}
<h2>Tasks, hardest first</h2>
<table><thead><tr><th>What they came to do</th><th>Done</th><th>Phone</th><th>Desktop</th><th>Presses</th><th>Time</th><th>Answer hidden</th></tr></thead><tbody>
${[...sum.tasks].sort((a, b) => a.rate - b.rate).map((t) => `<tr><td>${esc(t.goal)}<div class="note">${t.n} sessions</div></td><td>${bar(t.rate)}</td><td>${t.phoneRate ?? '-'}%</td><td>${t.deskRate ?? '-'}%</td><td>${t.presses}</td><td>${t.seconds}s</td><td>${t.hidden}%</td></tr>`).join('')}
</tbody></table>
<h2>People</h2>
<table><thead><tr><th>Persona</th><th>Done</th><th>Dead presses</th><th>Thumb misses</th><th>Time</th></tr></thead><tbody>
${sum.personas.map((p) => `<tr><td>${esc(p.name)}<div class="note">${p.role === 'gm' ? 'GM view' : p.role} · ${p.n} sessions</div></td><td>${bar(p.rate)}</td><td>${p.deadClicks}</td><td>${p.misses}</td><td>${p.seconds}s</td></tr>`).join('')}
</tbody></table>
${judgedPages.length ? `<h2>How each screen felt (1 to 5)</h2><table><thead><tr><th>Screen</th><th>Understood in 5 s</th><th>Layout</th><th>Clarity</th><th>Visuals</th><th>Wording</th><th>Ease</th></tr></thead><tbody>${judgedPages.map((j) => `<tr><td>${esc(j.page)}<div class="note">${esc(DEVICES[j.device]?.label || j.device)}${j.stuck ? ' · where people got stuck' : ''}</div></td><td>${j.understood_in_5_seconds ? 'Yes' : 'No'}</td><td>${j.scores.layout}</td><td>${j.scores.clarity}</td><td>${j.scores.visuals}</td><td>${j.scores.wording}</td><td>${j.scores.ease}</td></tr>`).join('')}</tbody></table>
<h2>What they saw</h2><div class="shots">${judgedPages.slice(0, 24).map((j) => `<figure><img loading="lazy" src="${esc(j.shot)}" alt="${esc(j.page)} on ${esc(DEVICES[j.device]?.label || j.device)}"><figcaption><b>${esc(j.page)}</b> · ${esc(j.what_i_think_this_screen_is)}</figcaption></figure>`).join('')}</div>` : ''}
<h2>How this was measured</h2>
<p class="note">Each persona has a reading budget (words taken in per screen), patience (presses before giving up), scrolling habit and device. They press the thing whose words best match their goal, in their own words, never the app's page names. Measured: done or not, presses, scrolls, presses that changed nothing, dead ends (a page their role cannot open, going back), thumb misses on targets under 32 px, words they would not know, whether the answer was on the first screen, browser errors, and page checks (words and numbers on the first screen, filled main buttons, targets under 44 px on touch, text contrast below WCAG AA, unnamed controls, sideways scrolling, text under 12 px). Modelled time is reading at the persona's speed plus 1.5 s per press (2 s on touch), 1 s per scroll and the real page load: it compares tasks, it is not a stopwatch on a person. GM, floor manager and accountant sessions use the demo's view-as switch with its chrome hidden; the demo has no floor role yet, so the floor manager sees the GM view.</p>
</main></body></html>`;
}
