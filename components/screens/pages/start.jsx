'use client';

import * as React from 'react';
import { Icon, Button, RowMark } from '../../kit';
import { useCv, CV_DS, Claim, Callout, PageHead, cvMoney } from '../core';
import * as M from '../../../lib/data/model';
import { useEngine } from '../../engine';
import { ShadowSaved } from '../brain-ui';
import { onOwnData } from '../../../lib/data/own';
import { Failed, fetchJson, useList, useLoad } from '../states';

/* ================================================================ First six weeks */
/* A real group's first weeks: a checklist read from what has actually happened. */
function StartReal() {
  const cv = useCv();
  const eng = useEngine();
  // A step whose evidence hasn't loaded, or failed to, is never shown as not done: it says it's still being checked.
  const teamRead = useLoad(() => fetchJson('/api/team'), [eng.org?.id]);
  const mailRead = useLoad(() => fetchJson('/api/outbox'), [eng.org?.id]);
  const tests = useList('windows');
  const team = teamRead.data, mail = mailRead.data;
  const unknown = (r) => (r.loading ? 'checking' : r.failed && r.data === undefined ? 'unknown' : null);
  const rooms = Object.values(CV_DS.rooms);
  // A room has its own data from Toast or from days typed in on Data; a blank room has neither yet.
  const own = rooms.filter((r) => r.fromToast || (onOwnData(r) && !r.blank)).length;
  const estimated = rooms.reduce((t, r) => t + r.menu.filter((m) => m.costEstimated).length, 0);
  const ws = eng.windows || [];
  const acts = eng.actions || {};
  const fences = Object.values(acts).some((a) => a?.fences);
  const approved = acts['']?.billing?.status === 'approved';
  const steps = [
    { k: 'Created the group', s: 'done', go: 'team' },
    { k: `Added sales for every room, from Toast or typed in (${own} of ${rooms.length})`, s: own === rooms.length ? 'done' : own ? 'now' : 'next', go: 'inputs' },
    { k: estimated ? `Entered plate costs (${estimated} dishes still estimated)` : 'Entered plate costs for every dish', s: own && !estimated ? 'done' : own ? 'now' : 'next', go: 'inputs' },
    { k: 'Invited your GMs and accountant', s: unknown(teamRead) ?? (team?.people?.length > 1 ? 'done' : 'now'), go: 'team' },
    { k: 'Set your fences and alerts', s: fences ? 'done' : 'next', go: 'fences' },
    { k: 'Started the first 28-day test', s: ws.length ? 'done' : tests.loading ? 'checking' : tests.failed ? 'unknown' : own ? 'now' : 'next', go: 'windows' },
    { k: 'First test verified (around 4 weeks after it starts)', s: ws.some((w) => w.status === 'verified') ? 'done' : tests.loading ? 'checking' : tests.failed ? 'unknown' : ws.length ? 'now' : 'next', go: 'proof' },
    { k: 'Accountant approved a month', s: approved ? 'done' : 'next', go: 'accountant' },
    { k: 'Email turned on for alerts and invites', s: unknown(mailRead) ?? (mail?.provider ? 'done' : 'next'), go: 'system' },
  ];
  const failedReads = [teamRead.failed && ['your team', teamRead], mailRead.failed && ['the email setup', mailRead]].filter(Boolean);
  const done = steps.filter((x) => x.s === 'done').length;
  return (
    <div className="cv-page">
      <PageHead over={`Getting started · ${eng.org?.name ?? ''}`} q="What happens between signing up and the first proven dollar?"
        sub="Read from what has actually happened in your group. Each step links to where it's done." />
      <div className="progress"><span style={{ width: `${(done / steps.length) * 100}%` }} /></div>
      <span className="cv-small cv-muted">{done} of {steps.length} done</span>
      {failedReads.map(([what, r]) => <Failed key={what} what={what} error={r.error} kept="Its step shows as not checked, not as not done." onRetry={r.retry} />)}
      {tests.failed && <Failed what="your tests" error={tests.error} kept="The test steps show as not checked, not as not done." onRetry={tests.retry} />}
      {own > 0 && <ShadowSaved />}
      <section className="cv-card">
        {steps.map((x) => (
          <div key={x.k} className="cv-row nowrap" style={{ gap: 10, padding: '8px 0', borderTop: '1px solid var(--border)' }}>
            <RowMark name={x.s === 'done' ? 'CircleCheck' : 'Circle'} size={18} className={x.s === 'done' ? 'ok' : ''} />
            <span className="cv-small" style={{ flex: 1, fontWeight: x.s === 'now' ? 700 : 400 }}>{x.k}</span>
            {x.s === 'checking' && <span className="cv-xs cv-muted" role="status">Checking…</span>}
            {x.s === 'unknown' && <span className="cv-xs cv-muted">Couldn’t check</span>}
            {x.s !== 'done' && x.s !== 'checking' && <Button size="sm" variant={x.s === 'now' ? 'primary' : 'ghost'} onClick={() => cv.go(x.go)}>Go</Button>}
          </div>
        ))}
      </section>
      <Callout icon="Info">The first weeks usually cost more than they save: tests take 28 days to close, and only closed tests can be billed.</Callout>
    </div>
  );
}

function CvStart() {
  const eng = useEngine();
  if (eng.mode === 'server' && eng.org && !eng.org.sample) return <StartReal />;
  return <CvStartSample />;
}

/**
 * The sample's first weeks, read from its own record: the room whose first
 * verified test ran a stated window, that test's dates (the window ends the day
 * it started accruing), and the room's findings, prevented costs and vendor
 * moves as its data shows them. The days before the first change (connecting,
 * the baseline, the first plan) are the onboarding steps, placed before it.
 */
function sampleStart() {
  const year = +String(CV_DS.now?.iso || '2026').slice(0, 4);
  const day = (s) => { const t = Date.parse(`${s}, ${year} 00:00 UTC`); return Number.isFinite(t) ? t : null; };
  const fmt = (t) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const firsts = (CV_DS.proof || []).filter((p) => (p.outcome === 'verified' || p.outcome === 'limited') && /(\d+)-week window/.test(p.method || '') && day(p.since) != null && CV_DS.rooms[p.loc]);
  const p = firsts.sort((a, b) => day(a.since) - day(b.since))[0];
  if (!p) return null;
  const weeks = +/(\d+)-week window/.exec(p.method)[1];
  const close = day(p.since), start = close - weeks * 7 * 864e5, at = (n) => fmt(start + n * 864e5);
  const d = M.deriveRoom(CV_DS, p.loc);
  const prevent = d.candidates.filter((c) => c.prevent);
  const found = d.candidates.filter((c) => !c.prevent);
  const rise = [...(d.inv.invoices || [])].filter((r) => r.pct > 0).sort((a, b) => b.pct - a.pct)[0];
  return {
    room: d.profile.short, p, recipesOn: at(-18), firstWeeks: Math.round((21 + weeks * 7) / 7),
    steps: [
      { when: at(-21), k: "Connected Toast, 7shifts and your invoice inbox", s: "done" },
      { when: at(-20), k: "Built a baseline from 13 weeks of history", s: "done" },
      { when: at(-19), k: "First findings, as estimates", s: "done" },
      { when: at(-13), k: `First weekly plan chosen (${d.room.managerHours} manager-hours)`, s: "done" },
      { when: at(0), k: `First change starts: ${p.title.charAt(0).toLowerCase()}${p.title.slice(1)}`, s: "now" },
      { when: at(weeks * 7 / 2), k: "First checkpoint", s: "next" },
      { when: fmt(close), k: "First window closes: first dollar you can bank", s: "next" },
    ],
    prevented: prevent.reduce((t, c) => t + c.value, 0), preventN: prevent.length, preventBefore: prevent[0]?.title.match(/before (\w+)/)?.[1] || null,
    foundN: found.length, exposure: d.exposure, rise,
  };
}

function CvStartSample() {
  const cv = useCv();
  const S = sampleStart();
  if (!S) return null;
  const steps = S.steps;
  return (
    <div className="cv-page">
      <PageHead over={`Getting started · ${S.room}: the first weeks, and what its data finds before anything is proven`} q="What do I get before anything is proven?"
        sub={`Nothing is counted as saved until a test closes, and here the first one closed ${S.firstWeeks} weeks after connecting. So the first weeks have to be useful on their own: findings, prevented costs, data fixes and tests in flight.`} />
      <div className="cv-grid g4">
        <div className="cv-card" style={{ gap: 6 }}><span className="cv-xs cv-faint">Banked so far</span><span className="cv-fig md">$0</span><span className="cv-xs cv-faint">Expected. Nothing counts until a window closes.</span></div>
        <div className="cv-card" style={{ gap: 6 }}><span className="cv-xs cv-faint">Prevented so far</span><span className="cv-fig md cv-up">{cvMoney(Math.round(S.prevented))}</span><div className="cv-row" style={{ gap: 6 }}><Claim k="obs" /><span className="cv-xs cv-faint">never counted as saved</span></div></div>
        <div className="cv-card" style={{ gap: 6 }}><span className="cv-xs cv-faint">Findings</span><span className="cv-fig md cv-exp">{S.foundN}</span><div className="cv-row" style={{ gap: 6 }}><Claim k="est" /><span className="cv-xs cv-faint">{cvMoney(Math.round(S.exposure))}/wk</span></div></div>
        <div className="cv-card" style={{ gap: 6 }}><span className="cv-xs cv-faint">Data problems fixed</span><span className="cv-fig md">2</span><span className="cv-xs cv-faint">KDS export, recipe costs</span></div>
      </div>
      <ShadowSaved />
      <div className="cv-grid g-hero">
        <section className="cv-card">
          <span className="cv-h4">Where you are</span>
          <div className="cv-col" style={{ gap: 0 }}>
            {steps.map((s, i) => (
              <div key={s.k} style={{ display: "grid", gridTemplateColumns: "64px 22px minmax(0, 1fr)", gap: 10, alignItems: "start", padding: "8px 0" }}>
                <span className="cv-xs cv-num cv-faint" style={{ paddingTop: 2 }}>{s.when}</span>
                <RowMark name={s.s === "done" ? "CircleCheck" : "Circle"} size={18} color={s.s === "done" ? "var(--success-600)" : s.s === "now" ? "var(--accent)" : "var(--fg-3)"} />
                <span className="cv-small" style={{ fontWeight: s.s === "now" ? 700 : 400, color: s.s === "next" ? "var(--fg-2)" : "var(--fg-1)" }}>{s.k}{s.s === "now" && <span className="cv-faint" style={{ fontWeight: 400 }}> · you are here</span>}</span>
              </div>
            ))}
          </div>
        </section>
        <section className="cv-card">
          <span className="cv-h4">Useful already</span>
          <ul className="cv-ul">
            {S.preventN > 0 && <li><Icon name="ShieldCheck" size={15} />{S.preventN === 1 ? 'One overtime move' : `${S.preventN} overtime moves`}{S.preventBefore ? ` before ${S.preventBefore}` : ''} {S.preventN === 1 ? 'keeps' : 'keep'} {cvMoney(Math.round(S.prevented))} of premium from happening. We show it, and we never bill it.</li>}
            {S.rise && <li><Icon name="Truck" size={15} />{S.rise.vendor} raised {S.rise.item.toLowerCase()} {S.rise.pct.toFixed(1)}%. That&apos;s a phone call you can make today, no test needed.</li>}
            <li><Icon name="Cable" size={15} />Your kitchen display was exporting hourly averages only. Fixed, so ticket times can now be measured.</li>
            <li><Icon name="Timer" size={15} />The first test is registered before it starts, so nobody can move the goalposts later.</li>
          </ul>
          <Callout icon="Info">Slow on purpose. A restaurant week is noisy, and a saving has to stand out from an ordinary busy or quiet night before we'll put it on an invoice.</Callout>
        </section>
      </div>
      <section className="cv-card">
        <span className="cv-h4">Setup checklist</span>
        <div className="cv-grid g3">
          {[["Toast", "Connected", true], ["7shifts", "Connected, write-back on", true], ["Invoice inbox", "Forwarding set up", true], ["Recipe costs, top 15 items", `Uploaded ${S.recipesOn}`, true], ["QuickBooks Online", "Connect for reconciliation", false], ["Fences", "Set your limits", false]].map(([k, v, ok]) => (
            <div key={k} className="cv-row nowrap" style={{ gap: 10, alignItems: "flex-start" }}>
              <RowMark name={ok ? "CircleCheck" : "Circle"} size={18} color={ok ? "var(--success-600)" : "var(--fg-3)"} />
              <div className="cv-col" style={{ gap: 2 }}><span style={{ fontWeight: 600 }}>{k}</span><span className="cv-xs cv-faint">{v}</span></div>
            </div>
          ))}
        </div>
        <div className="cv-row"><Button size="sm" onClick={() => cv.go("fences")}>Set your fences</Button><Button size="sm" variant="secondary" onClick={() => cv.go("sources")}>See every feed</Button></div>
      </section>
    </div>
  );
}

export { CvStart };
