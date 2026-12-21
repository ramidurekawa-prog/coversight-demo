'use client';

import * as React from 'react';
import { Icon, Button, RowMark } from '../../kit';
import { useCv, CV_DS, CV_PROOF, Pill, Callout, PageHead } from '../core';
import { useEngine, useSaved } from '../../engine';
import { ROOM_IDS, GROUP_NAME, SAMPLE_CLIENT } from '../live';
import { can, ROLE_WITH_ARTICLE } from '../../../lib/auth/roles.js';
import { changingGroup, groupFetch, leaveFor } from '../../../lib/client/backend.js';
import { isBlank } from '../../../lib/data/empty.js';
import { Empty, Failed, Held, SaveState, Waiting, fetchJson, useHold, useLoad } from '../states';

/* ================================================================ Your data */
/**
 * What owners ask before they connect anything: who can see it, how it is protected, and what happens if something
 * goes wrong. Each line is true of how the platform is built today (server/auth.ts, server/step-up.ts, server/toast-conn.ts
 * seal, server/network-layer.ts pooling(), the audit log); nothing here is a promise about the future.
 */
function KeptSafe() {
  const rows = [
    ['Only people you invite', 'Each person sees only what their role allows. A floor manager never sees the books or anyone’s performance numbers.'],
    ['Sign-in that holds', 'Passwords are checked against known breaches. Two-step sign-in and passkeys are in Settings > Security.'],
    ['Big changes ask twice', 'Billing, the team, exports and deleting data ask you to confirm it’s you first.'],
    ['Locked in transit', 'Every page is served over HTTPS, and our database host encrypts what it stores. Toast and 7shifts keys are sealed with a key only the server holds.'],
    ['A record of every change', 'What changed, and when, is kept in the audit log and comes with your download.'],
    ['Never pooled without a yes', 'Nothing is pooled with other restaurants unless an owner says yes, and even then never a name, dish, price or dollar. When Sous’s AI is on, your room’s facts, and any photo you ask it to read, go to the AI provider to write its answers.'],
  ];
  return (
    <section className="cv-card" aria-label="How your data is kept safe">
      <span className="cv-h4">How your data is kept safe</span>
      <div className="cv-grid g3" style={{ gap: 14 }}>
        {rows.map(([k, v]) => (
          <div key={k} className="cv-col" style={{ gap: 2 }}>
            <span className="cv-small" style={{ fontWeight: 700 }}>{k}</span>
            <span className="cv-xs cv-muted">{v}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

const MARK = { ok: ['CircleCheck', 'ok'], no: ['CircleX', 'no'], wait: ['CircleDot', ''] };
const WORD = { ok: 'Good', no: 'Needs a look', wait: 'Not yet' };
const when = (at) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/**
 * Whether every guard on this group's data is up, what is held, where it can go and what learns from it
 * (GET /api/governance, server/governance.ts). Each line is what was last measured, never a promise. The owner's one
 * switch here is AI: off stops every AI call for the group at once (server/egress.ts), and every page keeps working.
 */
function Governed({ isOwner }) {
  const read = useLoad(() => fetchJson('/api/governance'), []);
  const [choice, setChoice] = useSaved('data.ai', null, { group: true });
  const g = read.data;
  if (read.failed && !g) return <section className="cv-card"><Failed what="how your data is held" error={read.error} onRetry={read.retry} /></section>;
  if (!g) return <section className="cv-card"><Waiting what="how your data is held" lines={4} /></section>;
  const aiOn = choice ? choice.on !== false : g.ai.on;
  const goes = g.goes.filter((x) => x.on);
  const n = (state) => g.checks.filter((c) => c.state === state).length;
  const bad = n('no');
  const title = bad ? `${bad} of ${g.checks.length} guards ${bad === 1 ? 'needs' : 'need'} a look` : n('wait') ? `${n('ok')} of ${g.checks.length} guards on your data are good` : 'Every guard on your data is good';
  return (
    <section className="cv-card" aria-labelledby="data-guards">
      <div className="cv-card-head"><h3 id="data-guards" className="cv-h4" style={{ margin: 0 }}>{title}</h3></div>
      <div className="cv-tablewrap"><table className="cv-table"><tbody>
        {g.checks.map((c) => (
          <tr key={c.id}><td style={{ fontWeight: 600 }}>{c.label}<div className="cv-xs cv-muted" style={{ fontWeight: 400 }}>{c.say}</div></td>
            <td className="cv-nowrap"><span className="cv-row nowrap" style={{ gap: 6 }}><RowMark name={MARK[c.state][0]} size={16} className={MARK[c.state][1]} /><span className="cv-small">{WORD[c.state]}</span></span></td></tr>
        ))}
      </tbody></table></div>
      <div className="cv-row wrap" style={{ gap: 12, justifyContent: 'space-between' }}>
        <div className="cv-col" style={{ gap: 2 }}>
          <span className="cv-small" style={{ fontWeight: 700 }}>AI may read this group’s data: {aiOn ? 'yes' : 'no'}</span>
          <span className="cv-xs cv-muted">{aiOn ? 'Turn it off and nothing goes to an AI company. Every page still works, with our built-in answers.' : 'Nothing goes to an AI company. Every page uses our built-in answers.'}</span>
        </div>
        {isOwner ? <Button variant="secondary" size="sm" onClick={() => setChoice({ on: !aiOn, at: new Date().toISOString() }, aiOn ? 'Turned AI off for this group' : 'Turned AI on for this group')}>{aiOn ? 'Turn AI off' : 'Turn AI on'}</Button>
          : <span className="cv-xs cv-faint">Only an owner can change this.</span>}
      </div>
      <SaveState k="data.ai" what="the AI choice" group />
      <details>
        <summary className="cv-small">What we hold, who sees it and for how long</summary>
        <div className="cv-tablewrap"><table className="cv-table"><thead><tr><th>What</th><th>Records</th><th>Who sees it</th><th>Kept</th></tr></thead><tbody>
          {g.holds.map((h) => <tr key={h.id}><td style={{ fontWeight: 600 }}>{h.label}</td><td>{h.rows.toLocaleString()}</td><td className="cv-small cv-muted">{h.who}</td><td className="cv-small cv-muted">{h.keep}</td></tr>)}
        </tbody></table></div>
      </details>
      <details>
        <summary className="cv-small">Where it can go: {goes.length} services</summary>
        <div className="cv-tablewrap"><table className="cv-table"><thead><tr><th>Service</th><th>What it gets</th><th>Last 30 days</th></tr></thead><tbody>
          {goes.map((x) => <tr key={x.id}><td style={{ fontWeight: 600 }}>{x.label}<div className="cv-xs cv-muted" style={{ fontWeight: 400 }}>{x.role}</div></td><td className="cv-small cv-muted">{x.gets ?? 'Nothing of yours'}</td>
            <td className="cv-small cv-muted">{x.ai && !aiOn ? 'Off: you turned AI off' : x.ai || x.id === 'backup' ? (x.sent30 ? `${x.sent30 === 1 ? 'Sent once, on' : `Sent ${x.sent30.toLocaleString()} times, last on`} ${when(x.lastAt)}` : 'Nothing sent') : 'In use'}</td></tr>)}
        </tbody></table></div>
        <span className="cv-xs cv-faint">Every send to an AI company or to backup storage is logged, and the log is in your download.</span>
      </details>
      <details>
        <summary className="cv-small">What learns from it</summary>
        <div className="cv-tablewrap"><table className="cv-table"><thead><tr><th>What learns</th><th>What it reads</th><th>Where it stays</th></tr></thead><tbody>
          {g.learns.map((l) => <tr key={l.id}><td style={{ fontWeight: 600 }}>{l.label}</td><td className="cv-small cv-muted">{l.reads}</td><td className="cv-small cv-muted">{l.stays ? 'Only in your group' : l.on ? 'Shared, because an owner said yes' : 'Off. An owner can turn it on in How We Work'}</td></tr>)}
        </tbody></table></div>
      </details>
    </section>
  );
}

function exportBundle() {
  const rooms = ROOM_IDS.map((id) => {
    const r = CV_DS.rooms[id];
    return {
      location: { name: r.profile.name, address: r.profile.addr, tz: r.pilot.toast.tz },
      menuItems: r.menu.map(({ name, cat, price, cost, units }) => ({ name, category: cat, price, cost, unitsPerWeek: units })),
      invoices: r.invoices, staff: r.staff, weeklyHistory: r.history, counts: r.counts, waste: r.waste, channels: r.channels,
      testWindows: [{ action: r.pilot.action, metric: r.pilot.metric, baseline: r.pilot.baseline, checkpoints: r.pilot.checkpoints }],
    };
  });
  return {
    exportedAt: new Date().toISOString(),
    format: 'coversight-export/v1',
    org: { name: GROUP_NAME, sample: true },
    toastConnection: { mode: 'standard', apiBaseUrl: 'https://ws-api.toasttab.com', clientId: SAMPLE_CLIENT, status: 'healthy' },
    locations: rooms,
    verifications: CV_PROOF.map(({ id, loc, title, outcome, bookable, lo, hi, point, since }) => ({ id, loc, title, outcome, bookable, lo, hi, point, since })),
  };
}

function CvData() {
  const eng = useEngine();
  if (eng.mode === 'server') return <CvDataReal />;
  return <CvDataDemo />;
}

/* The real thing: download everything this group owns, or delete the group. */
function CvDataReal() {
  const cv = useCv();
  const eng = useEngine();
  const isOwner = can(eng.viewer?.role, 'group.own');
  const name = eng.org?.name || '';
  const [typed, setTyped] = React.useState('');
  const [busy, setBusy] = React.useState(null);
  const [err, setErr] = React.useState(null);
  const [exportErr, setExportErr] = React.useState(null);
  /* Deleting waits while the page is offline or its last refresh failed: the group being deleted must be the one on screen. */
  const hold = useHold();
  /* A real group whose rooms hold nothing of their own yet: the export is still everything it has, and says what that is. */
  const rooms = Object.values(CV_DS.rooms || {});
  const blank = !!eng.org && !eng.org.sample && rooms.length > 0 && rooms.every((r) => isBlank(r));
  // Fetched, not linked: a failed export says so here instead of saving an error page as the file.
  const download = async () => {
    if (busy) return;
    setBusy('export'); setExportErr(null);
    try {
      const r = await groupFetch('/api/export', { credentials: 'same-origin' });
      if (!r.ok) { const b = await r.json().catch(() => ({})); throw new Error(b.error || `The server answered ${r.status}.`); }
      const file = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') || '')?.[1] || 'coversight-export.json';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await r.blob());
      a.download = file;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      cv.toast('Export downloaded: everything this group holds, as plain JSON.');
    } catch (e) {
      setExportErr(e instanceof Error ? e.message : 'No connection.');
    } finally { setBusy(null); }
  };
  const del = async () => {
    if (hold) return;
    setBusy('delete'); setErr(null);
    /* Deleting the group moves this browser to another one. Until this answers, "you are in another group" on some other request is expected and must not send the tab anywhere. */
    const failed = changingGroup();
    const r = await groupFetch('/api/org/delete', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: typed }) }, failed).catch(() => null);
    const b = r ? await r.json().catch(() => ({})) : {};
    if (!r?.ok) { failed(); setErr(b.error || (r ? `The server answered ${r.status}.` : 'No connection.')); setBusy(null); return; }
    leaveFor('/');
  };
  /* A staff member's deletion request: their name becomes a stand-in everywhere this group keeps it (server/forget-person.ts). */
  const [person, setPerson] = React.useState('');
  const [forgot, setForgot] = React.useState(null);
  const [forgetErr, setForgetErr] = React.useState(null);
  const forget = async () => {
    if (busy || person.trim().length < 3) return;
    setBusy('forget'); setForgetErr(null); setForgot(null);
    const r = await groupFetch('/api/team/forget', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: person.trim() }) }).catch(() => null);
    const b = r ? await r.json().catch(() => ({})) : {};
    setBusy(null);
    if (!r?.ok) { setForgetErr(b.error || (r ? `The server answered ${r.status}.` : 'No connection.')); return; }
    setForgot({ name: person.trim(), ...b }); setPerson('');
  };
  const places = forgot ? forgot.posDays + forgot.standard + forgot.originals + forgot.entries + forgot.builtData : 0;
  return (
    <div className="cv-page">
      <PageHead over={`Your data · ${name}`} q="Can I take my data with me, or have it deleted?"
        sub="Yes, both, any time, by an owner. The export is every table that belongs to this group; delete removes all of it in one step." />
      <Governed isOwner={isOwner} />
      <KeptSafe />
      <div className="cv-grid g2">
        <section className="cv-card">
          <div className="cv-card-head"><span className="cv-h4">Download all your data</span><Pill icon="FileOutput">coversight-export/v5</Pill></div>
          <ul className="cv-ul">
            {['Rooms and their data (menus, team, history, your Toast summaries)', 'Every day pulled from Toast, each day’s summary and your notes on it', 'Meetings, live service counts and what the agents proposed', 'Everything entered by hand, including undone entries', 'Decisions, approvals, tasks and test windows with every checkpoint', 'Notifications, emails sent or drafted, the full audit log and its nightly seals', 'Every time your data was sent to an AI company or to backup storage', 'People in the group and their roles'].map((t) => <li key={t}><Icon name="Check" size={14} />{t}</li>)}
          </ul>
          {blank && <Empty title="Nothing entered yet">Your locations hold no sales, invoices or counts of their own yet, so the export has your locations, people, settings and decisions only.</Empty>}
          <Button icon="Download" disabled={!isOwner || !!busy} onClick={download}>{busy === 'export' ? 'Preparing the export…' : 'Download all your data'}</Button>
          {busy === 'export' && <Waiting what="the export" inline />}
          {exportErr && <Failed what="the export" error={exportErr} kept="Nothing was downloaded." onRetry={download} busy={busy === 'export'} />}
          <span className="cv-xs cv-faint">Never included: passwords, sessions, invite links, connection secrets, or anyone else&apos;s groups.</span>
        </section>
        <section className="cv-card">
          <div className="cv-card-head"><span className="cv-h4">Delete the group</span><Pill tone="bad" icon="Trash2">Irreversible</Pill></div>
          <p className="cv-small cv-muted" style={{ lineHeight: 1.55 }}>Removes everything this group owns, now. People&apos;s logins stay, because they may belong to other groups. Download your data first.</p>
          <label className="cv-col" style={{ gap: 4 }}>
            <span className="cv-small">Type <b>{name}</b> to confirm</span>
            <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} disabled={!isOwner} aria-label="Group name to confirm" />
          </label>
          <Held reason={isOwner && typed === name ? hold : null} />
          <Button variant="secondary" icon="Trash2" disabled={!isOwner || typed !== name || busy === 'delete' || !!hold} onClick={del}>{busy === 'delete' ? 'Deleting…' : 'Delete the group'}</Button>
          {err && <Failed save what="the deletion" error={err} kept="Nothing was deleted. Your data is all still here." />}
        </section>
      </div>
      <section className="cv-card">
        <div className="cv-card-head"><span className="cv-h4">Remove a staff member’s name</span></div>
        <p className="cv-small cv-muted" style={{ lineHeight: 1.55 }}>When someone who worked here asks you to delete what you hold about them. Their name becomes a stand-in like “Former staff 3f9a” everywhere Coversight keeps it. Sales, hours and every figure stay the same.</p>
        <label className="cv-col" style={{ gap: 4 }}>
          <span className="cv-small">Their name exactly as your POS shows it</span>
          <input className="input" value={person} onChange={(e) => setPerson(e.target.value)} disabled={!isOwner || busy === 'forget'} aria-label="Staff member’s name as the POS shows it" />
        </label>
        <Button variant="secondary" disabled={!isOwner || person.trim().length < 3 || !!busy} onClick={forget}>{busy === 'forget' ? 'Removing…' : 'Remove their name'}</Button>
        {forgetErr && <Failed save what="removing the name" error={forgetErr} kept="Nothing was changed." />}
        {forgot && (places > 0
          ? <Callout tone="good">Done. {forgot.name} now reads as {forgot.alias} in {places} {places === 1 ? 'place' : 'places'}. {forgot.notSearched}</Callout>
          : <Callout>We found no “{forgot.name}” in this group’s data. Check the spelling against your POS. {forgot.notSearched}</Callout>)}
      </section>
      {!isOwner && <Callout icon="Lock">Only an owner can export or delete. You&apos;re signed in as {ROLE_WITH_ARTICLE[eng.viewer?.role] || 'a member'}.</Callout>}
    </div>
  );
}

function CvDataDemo() {
  const cv = useCv();
  const canManage = can(cv.role, 'group.own');
  const [typed, setTyped] = React.useState('');
  const [deleted, setDeleted] = React.useState(false);
  const bundle = React.useMemo(exportBundle, []);
  const sizes = [
    ['Locations', bundle.locations.length],
    ['Menu items', bundle.locations.reduce((s, l) => s + l.menuItems.length, 0)],
    ['Invoice lines', bundle.locations.reduce((s, l) => s + l.invoices.length, 0)],
    ['Staff', bundle.locations.reduce((s, l) => s + l.staff.reduce((n, p) => n + (p.people ?? 1), 0), 0)],
    ['Weeks of history', bundle.locations.reduce((s, l) => s + l.weeklyHistory.length, 0)],
    ['Test windows', bundle.locations.length],
    ['Verifications', bundle.verifications.length],
  ];
  const download = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'coversight-export-rosewood-sample.json';
    a.click();
    URL.revokeObjectURL(url);
    cv.toast('Export downloaded: everything Coversight holds for this group, as plain JSON.');
  };
  return (
    <div className="cv-page">
      <PageHead over={`Your data · ${GROUP_NAME}`} q="Can I take my data with me, or have it deleted?"
        sub="Yes, both, any time, from the owner's settings. The live platform builds the export from every table that belongs to the group, and deletes children before parents in one transaction." />
      <div className="cv-grid g2">
        <section className="cv-card">
          <div className="cv-card-head"><span className="cv-h4">Download all your data</span><Pill icon="FileOutput">coversight-export/v1</Pill></div>
          <dl className="cv-kv">{sizes.map(([k, v]) => <React.Fragment key={k}><dt>{k}</dt><dd>{v.toLocaleString()}</dd></React.Fragment>)}</dl>
          <Button icon="Download" disabled={!canManage} onClick={download}>Download all your data</Button>
          <span className="cv-xs cv-faint">Never included: the Toast client secret (it isn't yours to need back; it lives in Toast) and raw Toast payloads (bulky, and re-pullable from Toast).</span>
        </section>
        <section className="cv-card">
          <div className="cv-card-head"><span className="cv-h4">Delete the organization</span><Pill tone="bad" icon="Trash2">Irreversible</Pill></div>
          {deleted ? (
            <>
              <Callout tone="bad" icon="Trash2">Deleted: {GROUP_NAME}, its rooms, Toast connection, findings, actions, windows, verifications and history. User logins remain, without this group. (Nothing was really deleted; this is the sample.)</Callout>
              <Button size="sm" variant="secondary" icon="RotateCcw" onClick={() => { setDeleted(false); setTyped(''); }}>Put the sample back</Button>
            </>
          ) : (
            <>
              <p className="cv-small cv-muted" style={{ lineHeight: 1.55 }}>Removes everything the group owns in one transaction. A person's login stays, because it may belong to another group and it's theirs. Download your data first.</p>
              <label className="cv-col" style={{ gap: 4 }}>
                <span className="cv-small">Type <b>{GROUP_NAME}</b> to confirm</span>
                <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} disabled={!canManage} />
              </label>
              <Button variant="secondary" icon="Trash2" disabled={!canManage || typed !== GROUP_NAME} onClick={() => { setDeleted(true); cv.toast('Organization deleted (sample only).'); }}>Delete organization</Button>
            </>
          )}
        </section>
      </div>
      {!canManage && <Callout icon="Lock">Only the owner can export or delete. Switch to the Owner view in the top bar.</Callout>}
    </div>
  );
}

export { CvData, exportBundle };
