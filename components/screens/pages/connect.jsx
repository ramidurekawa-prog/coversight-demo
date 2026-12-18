'use client';

import * as React from 'react';
import { Icon, Button } from '../../kit';
import { useCv, CV_LOCS, Pill, Callout, PageHead } from '../core';
import { TOAST_ERRORS } from '../../../lib/data/pilot.js';
import { engine, useEngine } from '../../engine';
import { can } from '../../../lib/auth/roles.js';
import { ToastImport } from '../toast-import';
import { PosFeeds } from '../pos-feeds';
import { BrandMark } from '../brand-mark';
import { FieldLabel } from '../field-help';
import { ROOM_IDS, GROUP_NAME, pilotOf, locOf, SAMPLE_CLIENT } from '../live';
import { groupFetch } from '../../../lib/client/backend.js';
import { storageClaimed } from '../../../lib/client/tenant-storage.js';
import { Failed, Waiting, fetchJson, useLoad } from '../states';

/* ================================================================ Connect Toast */
const HOW_TO = [
  'In Toast Web, open Integrations → Toast API access → Manage credentials.',
  'Create Standard API credentials (read-only scopes: orders, menus, labor, restaurants, config).',
  'Copy the Client ID, Client secret (shown once) and API hostname into the form below.',
  'Your restaurant GUIDs are in the confirmation email Toast sends after the credentials activate.',
];

function checkCredentials(form) {
  const host = form.host.trim().toLowerCase();
  if (!/(^|\.)toasttab\.com$/.test(host)) return { authenticated: false, error: TOAST_ERRORS.host };
  if (form.clientId.trim() !== SAMPLE_CLIENT) return { authenticated: false, error: TOAST_ERRORS.secret };
  const guids = form.guids.split(/[\s,]+/).map((g) => g.trim()).filter(Boolean);
  return {
    authenticated: true,
    restaurants: guids.map((g) => {
      const id = ROOM_IDS.find((r) => pilotOf(r).toast.guid === g);
      return id ? { guid: g, ok: true, id, name: locOf(id).name, tz: pilotOf(id).toast.tz } : { guid: g, ok: false, error: TOAST_ERRORS.guid };
    }),
  };
}

/* Server mode: data exports today, plus real Toast credentials checked against Toast and stored sealed. */
async function jpost(url, body) {
  const r = await groupFetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}

const SYNC_LABEL = { off: ['Waiting for the first run', 'neutral', 'Hourglass'], backfilling: ['Backfilling 13 weeks', 'warn', 'Loader'], live: ['Live · nightly', 'good', 'CircleCheck'], failing: ['Sync failing', 'bad', 'CircleX'] };
const syncAgo = (t) => { if (!t) return 'never'; const m = Math.round((Date.now() - Date.parse(t)) / 6e4); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };

/** Lane 1 status: what the hourly sync holds per room, and "Sync now". */
function SyncPanel({ st, rooms, canRun, busy, onRun }) {
  const sync = st.sync ?? { state: 'off', rooms: {} };
  const [label, tone, icon] = SYNC_LABEL[sync.state] ?? SYNC_LABEL.off;
  return (
    <div className="cv-col" style={{ gap: 10, borderTop: '1px solid var(--border)', paddingTop: 12 }} data-lane="pos">
      <div className="cv-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <div className="cv-col" style={{ gap: 2 }}>
          <span className="cv-h4">Live sync</span>
          <span className="cv-xs cv-faint">Orders, checks, voids, discounts, refunds, time entries and wages, one business day at a time. Last run {syncAgo(sync.at)}.</span>
        </div>
        <Pill tone={tone} icon={icon}>{label}</Pill>
      </div>
      <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Sync by location">
        <table className="cv-table">
          <thead><tr><th>Restaurant</th><th>History held</th><th className="r">Newest day</th><th className="r">Orders last run</th><th className="r">Shifts last run</th></tr></thead>
          <tbody>{st.restaurants.map((r) => {
            const d = sync.rooms?.[r.roomId];
            const pct = d ? Math.round((d.days / (d.days + d.missing || 1)) * 100) : 0;
            return (
              <tr key={r.guid}>
                <td>{r.name} <span className="cv-xs cv-faint">→ {rooms.find((x) => x.id === r.roomId)?.short ?? r.roomId}</span></td>
                <td style={{ minWidth: 160 }}>{d ? <span className="cv-col" style={{ gap: 3 }}><span className="cv-xs">{d.days} of {d.days + d.missing} days</span><span style={{ height: 6, background: 'var(--surface-sunken)', borderRadius: 3, overflow: 'hidden' }}><span style={{ display: 'block', height: '100%', width: `${pct}%`, background: 'var(--accent)' }} /></span></span> : <span className="cv-xs cv-faint">Not pulled yet</span>}</td>
                <td className="r cv-num">{d?.newest ?? '—'}</td><td className="r cv-num">{d ? d.orders.toLocaleString('en-US') : '—'}</td><td className="r cv-num">{d ? d.shifts.toLocaleString('en-US') : '—'}</td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      <span className="cv-xs cv-faint">The first runs pull 13 weeks, newest first, about five weeks per run. After that each nightly run (or Sync now) re-reads today and the two days before, so late voids, tips and clock-outs are caught. Kitchen ticket times aren&apos;t in Toast&apos;s standard API: add KitchenTimings.csv from the exports above.</span>
      {canRun && <span><Button size="sm" icon="RefreshCw" disabled={!!busy} onClick={onRun}>{busy === 'sync' ? 'Syncing with Toast…' : 'Sync now'}</Button></span>}
    </div>
  );
}

/**
 * `preload` (tests only): the answers of GET /api/toast and GET /api/staff as useLoad would hold them
 * ({ status, data, error, loading, failed, retry }), so each state can be drawn without a browser.
 */
/** The POS systems a restaurant can pick. Each shows only its own ways in; "other" is files. */
const POS_CHOICES = [
  { id: 'toast', name: 'Toast' }, { id: 'square', name: 'Square' }, { id: 'clover', name: 'Clover' },
  { id: 'simphony', name: 'Micros' }, { id: 'aloha', name: 'Aloha' }, { id: 'other', name: 'Another POS' },
];
const POS_KEY = 'cv-pos-choice';
const pickStyle = (on) => ({ gap: 8, minHeight: 44, padding: '6px 12px', borderRadius: 'var(--r-ctl)', border: `1px solid ${on ? 'var(--accent)' : 'var(--border-strong)'}`, background: on ? 'var(--surface-sunken)' : 'var(--surface)', color: 'var(--fg-1)', font: 'inherit', fontSize: 'var(--text-sm)', fontWeight: on ? 700 : 500, cursor: 'pointer' });

function CvConnectReal({ preload = null } = {}) {
  const cv = useCv();
  const eng = useEngine();
  const isOwner = can(eng.viewer?.role, 'group.own');
  const rooms = CV_LOCS.filter((l) => l.id !== 'all');
  const [st, setSt] = React.useState(undefined);
  const [canStore, setCanStore] = React.useState(true);
  const [form, setForm] = React.useState({ host: 'ws-api.toasttab.com', clientId: '', secret: '', restaurants: [{ guid: '', roomId: rooms[0]?.id ?? '' }] });
  const [check, setCheck] = React.useState(null);
  const [busy, setBusy] = React.useState(null);
  const [err, setErr] = React.useState(null);
  // A connection that hasn't loaded, or failed to, is never shown as "Not connected" with a form to connect again.
  const loaded = useLoad(preload ? null : () => fetchJson('/api/toast'), [eng.org?.id]);
  const read = preload?.toast ?? loaded;
  React.useEffect(() => { if (read.data) { setSt(read.data.connection ?? null); setCanStore(read.data.canStore); } }, [read.data]);
  /* Until the effect runs (and in a server render) what was read is what shows. */
  const seen = st !== undefined ? st : read.data ? (read.data.connection ?? null) : undefined;
  const storeOk = read.data && st === undefined ? read.data.canStore !== false : canStore;
  const unknown = seen === undefined;
  const set = (k, v) => { setForm((f) => ({ ...f, [k]: v })); setCheck(null); };
  const setR = (i, k, v) => set('restaurants', form.restaurants.map((x, j) => (j === i ? { ...x, [k]: v.trim ? v.trim() : v } : x)));
  const act = async (name, fn) => { setBusy(name); setErr(null); try { await fn(); } catch (e) { setErr(e.message); } finally { setBusy(null); } };
  /* Which POS: what the person picked last on this device, the one they just came back from signing in to, or the
     feed already connected; Toast until any of those says otherwise. */
  const [pos, setPos] = React.useState(preload?.choose ?? 'toast');
  const chose = React.useRef(false);
  React.useEffect(() => {
    if (preload) return;
    let saved = null;
    // Which POS a group uses is that group's: read only once this browser's storage is known to be theirs.
    try { saved = new URLSearchParams(window.location.search).get('pos') ?? (storageClaimed() ? window.localStorage.getItem(POS_KEY) : null); } catch { /* private mode */ }
    if (saved && POS_CHOICES.some((c) => c.id === saved)) { chose.current = true; setPos(saved); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = (id) => { chose.current = true; setPos(id); try { window.localStorage.setItem(POS_KEY, id); } catch { /* private mode */ } };
  return (
    <div className="cv-page">
      <PageHead over={`Connect your POS · ${eng.org?.name ?? ''}`} q="How does our POS data get in?"
        sub="Pick your POS and you see only the ways to bring its data in. Every way is read by the same code, and dropping files always works." />
      <div className="cv-col" style={{ gap: 8 }}>
        <span className="cv-h3" id="pos-pick">Which POS do you use?</span>
        <div className="cv-row" style={{ gap: 8, flexWrap: 'wrap' }} role="group" aria-labelledby="pos-pick">
          {POS_CHOICES.map((c) => (
            <button key={c.id} type="button" className="cv-row nowrap" aria-pressed={pos === c.id} onClick={() => choose(c.id)} data-pos={c.id} style={pickStyle(pos === c.id)}>
              {c.id !== 'other' && <BrandMark id={c.id} name={c.name} />}{c.name}
            </button>
          ))}
        </div>
      </div>
      <PosFeeds preload={preload?.pos ?? null} only={pos} onFound={(p) => { if (!chose.current) setPos(p); }} />
      {pos === 'toast' && <ToastImport compact />}
      {pos === 'toast' && <section className="cv-card" aria-labelledby="toast-api">
        <div className="cv-card-head">
          <div className="cv-row nowrap" style={{ gap: 10, alignItems: 'flex-start' }}><BrandMark id="toast" name="Toast" /><div className="cv-col" style={{ gap: 2 }}><span className="cv-h4" id="toast-api">Toast API credentials</span><span className="cv-xs cv-faint">Checked against Toast for real and stored sealed. The secret never leaves the server and is never exported.</span></div></div>
          {unknown ? null : seen ? <Pill tone={seen.status === 'connected' ? 'good' : 'bad'} icon={seen.status === 'connected' ? 'CircleCheck' : 'CircleX'}>{seen.status === 'connected' ? 'Credentials work' : 'Failing'}</Pill> : <Pill icon="CircleMinus">Not connected</Pill>}
        </div>
        {unknown && (read.failed ? <Failed what="the Toast connection" error={read.error} kept="Nothing was changed. Check it again before connecting, so a working connection isn’t replaced." onRetry={read.retry} /> : <Waiting what="the Toast connection" lines={2} />)}
        {!unknown && <>
        {!storeOk && <Callout tone="warn" icon="Lock">The server has no CREDENTIALS_KEY yet, so it won&apos;t store credentials. Add a random 32+ character CREDENTIALS_KEY in Vercel first.</Callout>}
        {err && <Callout tone="bad" icon="CircleX">{err}</Callout>}
        {seen ? (
          <>
            <dl className="cv-kv">
              <dt>API host</dt><dd>{seen.host}</dd>
              <dt>Client ID</dt><dd>{seen.clientId}</dd>
              <dt>Restaurants</dt><dd style={{ fontFamily: 'var(--font-sans)' }}>{seen.restaurants.map((r) => `${r.name} → ${rooms.find((x) => x.id === r.roomId)?.short ?? r.roomId}`).join(' · ')}</dd>
              <dt>Last checked</dt><dd>{new Date(seen.checkedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</dd>
            </dl>
            {seen.lastError && <Callout tone="bad" icon="CircleX">{seen.lastError}</Callout>}
            <SyncPanel st={seen} rooms={rooms} canRun={can(eng.viewer?.role, 'group.manage')} busy={busy} onRun={() => act('sync', async () => {
              const j = await jpost('/api/jobs', { job: 'sync' });
              const t = await fetch('/api/toast', { credentials: 'same-origin' }).then((r) => r.json());
              setSt(t.connection);
              await engine.hydrate();
              cv.toast(j.result?.ok ? 'Synced. Every figure now reads the newest Toast data.' : `Sync failed: ${j.result?.detail?.error ?? 'see the error above'}`);
            })} />
            <div className="cv-row" style={{ gap: 8 }}>
              <Button size="sm" variant="secondary" icon="RefreshCw" disabled={!!busy || !can(eng.viewer?.role, 'group.manage')} onClick={() => act('recheck', async () => { const j = await jpost('/api/toast/recheck'); setSt(j.connection); cv.toast(j.connection.status === 'connected' ? 'Toast accepted the credentials.' : 'Toast refused them. See the error.'); })}>{busy === 'recheck' ? 'Checking…' : 'Check again'}</Button>
              {isOwner && <Button size="sm" variant="ghost" icon="CircleMinus" disabled={!!busy} onClick={() => act('off', async () => { await jpost('/api/toast/disconnect'); setSt(null); cv.toast('Disconnected. The stored credentials were deleted.'); })}>Disconnect</Button>}
            </div>
          </>
        ) : seen === null && (
          <>
            <ol className="cv-col" style={{ gap: 4, margin: 0, paddingLeft: 18 }}>{HOW_TO.map((h) => <li key={h} className="cv-small">{h}</li>)}</ol>
            <div className="cv-col" style={{ gap: 8 }}>
              <label className="cv-col" style={{ gap: 4 }}><FieldLabel help="The address Toast shows beside your credentials in Toast Web, under Integrations, then Toast API access. For most restaurants it is ws-api.toasttab.com, already filled in. Only change it if Toast gave you a different one.">API hostname</FieldLabel><input className="input" value={form.host} onChange={(e) => set('host', e.target.value)} disabled={!isOwner} /></label>
              <label className="cv-col" style={{ gap: 4 }}><FieldLabel help="In Toast Web, open Integrations, then Toast API access, then Manage credentials. The Client ID is the long code listed beside the credentials you created. Copy and paste it.">Client ID</FieldLabel><input className="input" value={form.clientId} onChange={(e) => set('clientId', e.target.value)} disabled={!isOwner} autoComplete="off" /></label>
              <label className="cv-col" style={{ gap: 4 }}><FieldLabel help="Shown once, right after you create the credentials in Toast Web (Integrations, then Toast API access). If you didn’t save it, create a new secret there and paste that one.">Client secret</FieldLabel><input className="input" type="password" value={form.secret} onChange={(e) => set('secret', e.target.value)} disabled={!isOwner} autoComplete="new-password" /></label>
              <FieldLabel help="A GUID is Toast’s ID for one restaurant: 36 letters and numbers with dashes, like 1a2b3c4d-0000-0000-0000-123456789abc. It is in the email Toast sends when your API credentials activate, and in Toast Web under Integrations, then Toast API access. Paste one per restaurant and pick which location it is.">Restaurants (GUID → location)</FieldLabel>
              {form.restaurants.map((r, i) => (
                <span key={i} className="cv-row nowrap" style={{ gap: 6 }}>
                  <input className="input" style={{ flex: 1 }} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" value={r.guid} onChange={(e) => setR(i, 'guid', e.target.value)} disabled={!isOwner} aria-label={`Restaurant ${i + 1} GUID`} />
                  <select className="input" style={{ width: 'auto' }} value={r.roomId} onChange={(e) => setR(i, 'roomId', e.target.value)} disabled={!isOwner} aria-label={`Restaurant ${i + 1} room`}>{rooms.map((x) => <option key={x.id} value={x.id}>{x.short}</option>)}</select>
                  {check?.restaurants?.[i] && <Icon name={check.restaurants[i].ok ? 'CircleCheck' : 'CircleX'} size={16} />}
                </span>
              ))}
              {isOwner && form.restaurants.length < rooms.length && <span><Button size="sm" variant="ghost" icon="Plus" onClick={() => set('restaurants', [...form.restaurants, { guid: '', roomId: rooms[form.restaurants.length]?.id ?? rooms[0].id }])}>Add a restaurant</Button></span>}
              {check && !check.ok && <Callout tone="bad" icon="CircleX">{check.error || check.restaurants?.find((x) => !x.ok)?.error}</Callout>}
              {check?.ok && <Callout tone="good" icon="CircleCheck">Toast accepted these and can read {check.restaurants.map((x) => x.name).join(', ')}.</Callout>}
              {isOwner ? (
                <div className="cv-row" style={{ gap: 8 }}>
                  <Button variant="secondary" disabled={!!busy || !form.clientId || !form.secret} onClick={() => act('check', async () => setCheck(await jpost('/api/toast/check', form)))}>{busy === 'check' ? 'Checking with Toast…' : 'Check'}</Button>
                  <Button disabled={!!busy || !check?.ok || !storeOk} onClick={() => act('connect', async () => { const j = await jpost('/api/toast/connect', form); if (j.connected) { setSt(j.status); setForm((f) => ({ ...f, secret: '' })); cv.toast('Stored, sealed. Toast accepted the credentials.'); } else setCheck(j.check); })}>{busy === 'connect' ? 'Storing…' : 'Store the credentials'}</Button>
                </div>
              ) : <Callout icon="Lock">Only an owner can connect Toast.</Callout>}
            </div>
          </>
        )}
        </>}
      </section>}
      <StaffConnect rooms={rooms} isOwner={isOwner} canStore={storeOk} preload={preload?.staff ?? null} />
    </div>
  );
}

/* ================================================================ Connect the schedule */

/** The scheduling tools Coversight reads, and what the owner types for each. `fields`: [key, label, type, where to find it]. */
const SCHEDULERS = [
  { id: '7shifts', name: '7shifts', steps: ['In 7shifts, open Settings → Developer tools → Access tokens and create a token (read access is enough).', 'Paste it here and press Check. It’s stored sealed and never shown again.'], fields: [['token', 'Access token', 'password', 'In 7shifts, click your name at the top right, then Company settings, then Developer tools. Under Access tokens press Create token, give it a name, and copy the long code it shows. It is shown once.']] },
  { id: 'homebase', name: 'Homebase', steps: ['In Homebase, open Settings, then API, and create an API key.', 'Paste it here and press Check. It’s stored sealed and never shown again.'], fields: [['apiKey', 'API key', 'password', 'In Homebase on a computer, open Settings, scroll to API, and press Create API key. Copy the long code it shows. If you don’t see API in Settings, your Homebase plan may not include it: ask Homebase support to switch it on.']] },
  { id: 'sling', name: 'Toast Scheduling (Sling)', steps: ['Sign in here with a Sling admin’s email and password.', 'The password is used once and not kept: only the session Sling returns is stored, sealed.'], fields: [['email', 'Sling email', 'email', 'The email an owner or admin uses to sign in to Sling (app.getsling.com). A regular employee’s sign-in can’t see the whole schedule.'], ['password', 'Sling password', 'password', 'The password that goes with that Sling email. It is used once to sign in and is not kept. If you sign in to Sling with Google or Toast, set a Sling password first under your Sling profile.']] },
  { id: 'fourth', name: 'HotSchedules', steps: ['Ask Fourth for “Schedules API” access for your account. They send a root URL, a username and a password.', 'Type them here and press Check. They’re stored sealed and never shown again.'], fields: [['rootUrl', 'Root URL from Fourth', 'text', 'A web address that starts with https:// and ends in fourth.com or hotschedules.com. Fourth sends it when you ask your account manager or Fourth support for “Schedules API” access. It is not the address you use to open HotSchedules.'], ['username', 'Username', 'text', 'The Schedules API username in the same message from Fourth. It is made for the API and is different from your own HotSchedules sign-in.'], ['password', 'Password', 'password', 'The Schedules API password in the same message from Fourth, not your own HotSchedules password.']] },
  { id: 'square', name: 'Square Shifts', steps: ['Connect Square above first. The schedule comes in through the same sign-in.', 'Press Check to see your Square locations.'], fields: [] },
  { id: 'manual', name: 'No tool, enter by hand', steps: [], fields: [], manual: true },
];
const schedulerName = (id) => SCHEDULERS.find((x) => x.id === id)?.name ?? id;

/**
 * The staff schedule: who's on tonight, so Today can say whether staffing fits tonight's covers. One tool per group
 * (7shifts, Homebase, Toast Scheduling, HotSchedules or Square Shifts), read-only, checked against the tool and
 * stored sealed. Until one is connected (or while it's down) the floor enters "servers on" by hand on Today.
 */
function StaffConnect({ rooms, isOwner, canStore, preload = null }) {
  const cv = useCv();
  const [st, setSt] = React.useState(undefined);
  const [tool, setTool] = React.useState('7shifts');
  const [creds, setCreds] = React.useState({});
  const [check, setCheck] = React.useState(null);
  const [map, setMap] = React.useState({}); // roomId -> locationId
  const [roles, setRoles] = React.useState([]);
  const [busy, setBusy] = React.useState(null);
  const [err, setErr] = React.useState(null);
  const loaded = useLoad(preload ? null : () => fetchJson('/api/staff'), []);
  const read = preload ?? loaded;
  React.useEffect(() => { if (read.data) setSt(read.data.connection ?? null); }, [read.data]);
  const shown = st !== undefined ? st : read.data ? (read.data.connection ?? null) : undefined;
  const unknown = shown === undefined;
  const act = async (name, fn) => { setBusy(name); setErr(null); try { await fn(); } catch (e) { setErr(e.message); } finally { setBusy(null); } };
  const locations = Object.entries(map).filter(([, l]) => l).map(([roomId, locationId]) => ({ roomId, locationId }));
  const t = SCHEDULERS.find((x) => x.id === tool);
  /* Square Shifts rides on Square's sign-in, which needs Coversight's own Square keys: until they are set it is coming soon. */
  const soon = (id) => id === 'square' && read.data?.squareOn === false;
  const pick = (id) => { setTool(id); setCreds({}); setCheck(null); setMap({}); setRoles([]); setErr(null); };
  const filled = t.fields.every(([k]) => String(creds[k] ?? '').trim().length >= (k === 'token' || k === 'apiKey' ? 10 : 1));
  /* 7shifts keeps its own request shape; every other tool sends { provider, creds }. */
  const body = (action, extra = {}) => (tool === '7shifts' ? { action, token: creds.token, ...extra } : { action, provider: tool, creds, ...extra });
  const name = shown ? schedulerName(shown.provider) : t.name;
  return (
    <section className="cv-card" aria-labelledby="staff-api">
      <div className="cv-card-head">
        <div className="cv-row nowrap" style={{ gap: 10, alignItems: 'flex-start' }}>
          {shown && <BrandMark id={shown.provider === 'square' ? 'square-shifts' : shown.provider} name={name} />}
          <div className="cv-col" style={{ gap: 2 }}><span className="cv-h4" id="staff-api">{shown ? `${name} schedule` : 'Staff schedule'}</span><span className="cv-xs cv-faint">Who&apos;s on tonight, so Today can check staffing against covers. Read-only, checked against your scheduling tool and stored sealed. Without it, managers enter servers on by hand on Today.</span></div>
        </div>
        {unknown ? null : shown ? <Pill tone={shown.status === 'connected' ? 'good' : 'bad'} icon={shown.status === 'connected' ? 'CircleCheck' : 'CircleX'}>{shown.status === 'connected' ? 'Connected' : 'Failing'}</Pill> : <Pill icon="CircleMinus">Not connected</Pill>}
      </div>
      {unknown && (read.failed ? <Failed what="the schedule connection" error={read.error} kept="Nothing was changed. Check it again before connecting." onRetry={read.retry} /> : <Waiting what="the schedule connection" lines={2} />)}
      {err && <Callout tone="bad" icon="CircleX">{err}</Callout>}
      {shown ? (
        <>
          <dl className="cv-kv">
            <dt>Locations</dt><dd style={{ fontFamily: 'var(--font-sans)' }}>{shown.locations.map((l) => `${l.name} → ${rooms.find((x) => x.id === l.roomId)?.short ?? l.roomId}`).join(' · ')}</dd>
            <dt>Counts as servers</dt><dd style={{ fontFamily: 'var(--font-sans)' }}>{shown.serverRoles.length ? `${shown.serverRoles.length} role${shown.serverRoles.length === 1 ? '' : 's'}` : 'Every role'}</dd>
            <dt>Last checked</dt><dd>{new Date(shown.checkedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</dd>
          </dl>
          {shown.lastError && <Callout tone="bad" icon="CircleX">{shown.lastError} Managers can enter servers on by hand on Today meanwhile.</Callout>}
          {isOwner && <span><Button size="sm" variant="ghost" disabled={!!busy} onClick={() => act('off', async () => { await jpost('/api/staff', { action: 'disconnect' }); setSt(null); cv.toast(`Disconnected. What was stored for ${name} was deleted.`); })}>Disconnect</Button></span>}
        </>
      ) : shown === null && (isOwner ? (
        <div className="cv-col" style={{ gap: 8 }}>
          <span className="cv-small">Which scheduling tool do you use? Pick it, or choose to enter the schedule by hand.</span>
          <div className="cv-row" style={{ gap: 8, flexWrap: 'wrap' }} role="group" aria-label="Scheduling tool">
            {SCHEDULERS.map((x) => (
              <button key={x.id} type="button" className="cv-row nowrap" aria-pressed={tool === x.id} onClick={() => pick(x.id)} data-scheduler={x.id}
                style={pickStyle(tool === x.id)}>
                {!x.manual && <BrandMark id={x.id === 'square' ? 'square-shifts' : x.id} name={x.name} />}{x.name}{soon(x.id) && <span className="cv-xs cv-faint">Coming soon</span>}
              </button>
            ))}
          </div>
          {t.manual ? (
            <>
              <span className="cv-small cv-muted">That works. Managers type how many servers are on each night on Today, or you add the week&apos;s schedule on the Data page (typed, pasted or a file) and Coversight reads it from there.</span>
              <span><Button variant="secondary" onClick={() => cv.go('inputs')}>Add the schedule on the Data page</Button></span>
            </>
          ) : soon(tool) ? <Callout icon="CircleMinus">Square Shifts is coming soon. Until then, managers enter servers on by hand on Today, or add the schedule on the Data page.</Callout> : (
            <>
          <ol className="cv-col" style={{ gap: 4, margin: 0, paddingLeft: 18 }}>{t.steps.map((h) => <li key={h} className="cv-small">{h}</li>)}</ol>
          {t.fields.map(([k, label, type, help]) => (
            <label key={k} className="cv-col" style={{ gap: 4 }}><FieldLabel help={help}>{label}</FieldLabel><input className="input" type={type} value={creds[k] ?? ''} onChange={(e) => { setCreds((c) => ({ ...c, [k]: e.target.value })); setCheck(null); }} autoComplete={type === 'password' ? 'new-password' : 'off'} spellCheck={false} /></label>
          ))}
          {check && !check.ok && <Callout tone="bad" icon="CircleX">{check.error}</Callout>}
          {check?.ok && (
            <>
              <Callout tone="good" icon="CircleCheck">{t.name} accepted that. Match each location to a room.</Callout>
              {rooms.map((r) => (
                <label key={r.id} className="cv-row nowrap" style={{ gap: 6 }}><span className="cv-small" style={{ width: 120 }}>{r.short}</span>
                  <select className="input" style={{ flex: 1 }} value={map[r.id] ?? ''} onChange={(e) => setMap((m) => ({ ...m, [r.id]: e.target.value }))}>
                    <option value="">Not in {t.name}</option>{check.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                  </select>
                </label>
              ))}
              {check.roles.length > 0 && (
                <div className="cv-col" style={{ gap: 4 }}><span className="cv-small">Which roles count as servers on the floor? (none ticked = every role)</span>
                  <span className="cv-row" style={{ gap: 10, flexWrap: 'wrap' }}>{check.roles.map((ro) => (
                    <label key={ro.id} className="cv-small cv-row nowrap" style={{ gap: 4 }}><input type="checkbox" checked={roles.includes(ro.id)} onChange={(e) => setRoles((x) => (e.target.checked ? [...x, ro.id] : x.filter((y) => y !== ro.id)))} />{ro.name}</label>
                  ))}</span>
                </div>
              )}
            </>
          )}
          <div className="cv-row" style={{ gap: 8 }}>
            <Button variant="secondary" disabled={!!busy || !filled} onClick={() => act('check', async () => setCheck(await jpost('/api/staff', body('check'))))}>{busy === 'check' ? `Checking with ${t.name}…` : 'Check'}</Button>
            <Button disabled={!!busy || !check?.ok || !locations.length || !canStore} onClick={() => act('connect', async () => { const j = await jpost('/api/staff', body('connect', { companyId: check.companyId, locations, serverRoles: roles })); if (j.connected) { setSt(j.status); setCreds({}); cv.toast('Stored, sealed. Today now reads who is scheduled.'); } else setCheck(j.check); })}>{busy === 'connect' ? 'Storing…' : tool === '7shifts' ? 'Store the token' : 'Connect the schedule'}</Button>
          </div>
            </>
          )}
        </div>
      ) : <Callout icon="Lock">Only an owner can connect a scheduling tool.</Callout>)}
    </section>
  );
}

function CvConnect() {
  const eng = useEngine();
  if (eng.mode === 'server') return <CvConnectReal />;
  return <CvConnectDemo />;
}

function CvConnectDemo() {
  const cv = useCv();
  const canManage = can(cv.role, 'group.own');
  const [mode, setMode] = React.useState('status'); // status | form
  const [conn, setConn] = React.useState({ connected: true, state: 'syncing', rooms: ROOM_IDS, lastError: null, alerted: false });
  const [form, setForm] = React.useState({ host: 'ws-api.toasttab.com', clientId: '', secret: '', guids: '' });
  const [check, setCheck] = React.useState(null);
  const [mapping, setMapping] = React.useState({});
  const [busy, setBusy] = React.useState(null);
  const [confirmOff, setConfirmOff] = React.useState(false);
  const update = (k, v) => { setForm((f) => ({ ...f, [k]: v })); setCheck(null); };
  const ready = form.host && form.clientId && form.secret && form.guids.trim();
  const allGood = check && check.authenticated && check.restaurants.length > 0 && check.restaurants.every((r) => r.ok);
  const fillSample = () => {
    setForm({ host: 'ws-api.toasttab.com', clientId: SAMPLE_CLIENT, secret: 'sample-secret-shown-once', guids: ROOM_IDS.map((id) => pilotOf(id).toast.guid).join('\n') });
    setCheck(null);
  };
  const runCheck = () => {
    setBusy('check');
    setTimeout(() => {
      const c = checkCredentials(form);
      setCheck(c);
      if (c.authenticated) setMapping(Object.fromEntries(c.restaurants.filter((r) => r.ok).map((r) => [r.guid, r.id])));
      setBusy(null);
    }, 700);
  };
  const connect = () => {
    setBusy('connect');
    setTimeout(() => {
      setConn({ connected: true, state: 'pending', rooms: check.restaurants.map((r) => r.id), lastError: null, alerted: false });
      setForm((f) => ({ ...f, secret: '' }));
      setMode('status');
      setBusy(null);
      cv.toast('Simulated: on the live platform the first sync (13 weeks of history) would start within 15 minutes.');
    }, 800);
  };
  const firstSync = () => {
    setBusy('sync');
    setTimeout(() => { setConn((c) => ({ ...c, state: 'syncing' })); setBusy(null); }, 1400);
  };
  const pulled = conn.rooms.reduce((s, id) => {
    const b = pilotOf(id).toast.backfill;
    return { checks: s.checks + b.checks, shifts: s.shifts + b.shifts, weeks: b.weeks };
  }, { checks: 0, shifts: 0, weeks: 0 });
  const failing = conn.state === 'failing';
  const headline = !conn.connected ? 'Not connected' : failing ? 'Sync failing' : conn.state === 'pending' ? 'Connected — first sync pending' : 'Healthy (simulated: this is the sample walkthrough, no Toast calls are made)';

  return (
    <div className="cv-page">
      <PageHead over={`Connect your POS · ${GROUP_NAME}`} q="How does a restaurant's own Toast data get in?"
        sub="This is the live platform's onboarding, step for step. The owner creates read-only Standard API credentials in Toast Web and pastes them here. Check reads each restaurant without saving anything; Connect saves, and the first sync pulls 13 weeks of history." />
      {!canManage && <Callout icon="Lock">Only the restaurant owner can connect or change the Toast connection. Switch to the Owner view in the top bar to try it.</Callout>}

      <section className="cv-card">
        <div className="cv-card-head">
          <div className="cv-row" style={{ gap: 10 }}>
            <Icon name={failing ? 'TriangleAlert' : conn.connected ? 'PlugZap' : 'Plug'} size={20} />
            <div className="cv-col" style={{ gap: 2 }}>
              <span className="cv-h4">Toast · {headline}</span>
              {conn.connected && <span className="cv-xs cv-faint">Standard API access · client {SAMPLE_CLIENT.slice(0, 4)}… · ws-api.toasttab.com</span>}
            </div>
          </div>
          <Pill tone={failing ? 'bad' : !conn.connected ? 'neutral' : conn.state === 'pending' ? 'warn' : 'good'} icon={failing ? 'CircleX' : conn.state === 'pending' ? 'Hourglass' : conn.connected ? 'CircleCheck' : 'CircleMinus'}>
            {failing ? 'Failing' : !conn.connected ? 'Off' : conn.state === 'pending' ? 'Pending' : 'Healthy'}
          </Pill>
        </div>
        {conn.lastError && <Callout tone="bad" icon="CircleX">{conn.lastError}</Callout>}
        {conn.connected && (
          <dl className="cv-kv">
            <dt>History pulled</dt><dd>{conn.state === 'pending' ? '—' : `${pilotOf(conn.rooms[0]).toast.backfilledAt} · ${pulled.weeks} weeks`}</dd>
            <dt>Checks and shifts pulled</dt><dd>{conn.state === 'pending' ? '—' : `${pulled.checks.toLocaleString()} checks · ${pulled.shifts.toLocaleString()} shifts`}</dd>
            <dt>Last successful sync</dt><dd>{conn.state === 'pending' ? '—' : failing ? '6:45 pm' : pilotOf(conn.rooms[0]).toast.lastSyncAt}</dd>
            <dt>Locations</dt><dd style={{ fontFamily: 'var(--font-sans)' }}>{conn.rooms.map((id) => locOf(id).short).join(', ')}</dd>
          </dl>
        )}
        {canManage && (
          <div className="cv-row" style={{ gap: 8 }}>
            {conn.state === 'pending' && <Button size="sm" icon="RefreshCw" disabled={busy === 'sync'} onClick={firstSync}>{busy === 'sync' ? 'Pulling 13 weeks…' : 'Run the first sync now'}</Button>}
            <Button size="sm" variant="secondary" icon="PenLine" onClick={() => { setMode(mode === 'form' ? 'status' : 'form'); setCheck(null); }}>{mode === 'form' ? 'Cancel' : conn.connected ? 'Update credentials' : 'Connect Toast'}</Button>
            {conn.connected && !failing && conn.state === 'syncing' && (
              <Button size="sm" variant="ghost" icon="TriangleAlert" onClick={() => setConn((c) => ({ ...c, state: 'failing', lastError: TOAST_ERRORS.secret, alerted: true }))}>Simulate revoked credentials</Button>
            )}
            {conn.connected && !confirmOff && <Button size="sm" variant="ghost" icon="CircleMinus" onClick={() => setConfirmOff(true)}>Disconnect</Button>}
          </div>
        )}
        {confirmOff && (
          <Callout tone="warn" icon="CircleMinus">
            <span>Stop syncing from Toast? Data already pulled stays. </span>
            <span className="cv-row" style={{ gap: 8, marginTop: 8 }}>
              <Button size="sm" variant="secondary" onClick={() => { setConn({ connected: false, state: 'off', rooms: [], lastError: null, alerted: false }); setConfirmOff(false); cv.toast('Disconnected. Nothing new will sync until you connect again.'); }}>Disconnect</Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmOff(false)}>Keep syncing</Button>
            </span>
          </Callout>
        )}
        {conn.alerted && (
          <div className="cv-formula" style={{ fontSize: 'var(--text-xs)' }}>
            {`To: ALERT_EMAIL (the pilot runner)\nSubject: Toast sync failing — ${GROUP_NAME}\n\n${TOAST_ERRORS.secret}\nAt most one email per problem every 6 hours. Fix: the owner creates new credentials → Update credentials.`}
          </div>
        )}
      </section>

      {mode === 'form' && canManage && (
        <section className="cv-card">
          <div className="cv-card-head"><span className="cv-h4">Connect Toast</span><Button size="sm" variant="ghost" icon="FlaskConical" onClick={fillSample}>Fill in sample credentials</Button></div>
          <ol className="cv-small cv-muted" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7 }}>{HOW_TO.map((s) => <li key={s}>{s}</li>)}</ol>
          <div className="cv-grid g2">
            {[['host', 'API hostname', 'text'], ['clientId', 'Client ID', 'text'], ['secret', 'Client secret', 'password']].map(([k, label, type]) => (
              <label key={k} className="cv-col" style={{ gap: 4 }}>
                <span className="cv-small" style={{ fontWeight: 600 }}>{label}</span>
                <input className="input" type={type} value={form[k]} autoComplete="off" spellCheck={false} onChange={(e) => update(k, e.target.value)} />
              </label>
            ))}
          </div>
          <label className="cv-col" style={{ gap: 4 }}>
            <span className="cv-small" style={{ fontWeight: 600 }}>Restaurant GUIDs (one per line)</span>
            <textarea className="input" rows={3} value={form.guids} spellCheck={false} onChange={(e) => update('guids', e.target.value)} style={{ height: 'auto', padding: 10, fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)' }} />
          </label>
          {check && !check.authenticated && <Callout tone="bad" icon="CircleX">{check.error}</Callout>}
          {check && check.authenticated && (
            <div className="cv-col" style={{ gap: 6 }} role="status">
              {check.restaurants.map((r) => (
                <div key={r.guid} className="cv-row" style={{ gap: 10, justifyContent: 'space-between' }}>
                  <span className="cv-row" style={{ gap: 6 }}>
                    <Icon name={r.ok ? 'CircleCheck' : 'CircleX'} size={16} className={r.ok ? 'ok' : 'no'} />
                    <b>{r.ok ? r.name : r.guid}</b>
                    <span className="cv-small cv-muted">{r.ok ? ` · ${r.tz}` : ` — ${r.error}`}</span>
                  </span>
                  {r.ok && (
                    <select className="input" aria-label={`Location for ${r.name}`} style={{ width: 'auto', height: 32 }} value={mapping[r.guid] ?? ''} onChange={(e) => setMapping({ ...mapping, [r.guid]: e.target.value })}>
                      <option value="">New location</option>
                      {ROOM_IDS.map((id) => <option key={id} value={id}>Use “{locOf(id).short}”</option>)}
                    </select>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="cv-row" style={{ gap: 8 }}>
            <Button variant="secondary" disabled={!ready || !!busy} onClick={runCheck}>{busy === 'check' ? 'Checking…' : 'Check'}</Button>
            <Button disabled={!ready || !!busy || !allGood} onClick={connect}>{busy === 'connect' ? 'Connecting…' : 'Connect'}</Button>
            <span className="cv-xs cv-faint">Read-only. The secret is encrypted when saved and never shown again.</span>
          </div>
        </section>
      )}

      <div className="cv-grid g2">
        <section className="cv-card">
          <span className="cv-h4">What the connection gives you in two weeks</span>
          <ul className="cv-ul">
            <li><Icon name="Users" size={15} />Labor and overtime findings, from clock-ins and wages</li>
            <li><Icon name="Receipt" size={15} />Voids and comps against the room's own normal rate</li>
            <li><Icon name="UtensilsCrossed" size={15} />Menu margin and mix, once recipe costs are uploaded</li>
            <li><Icon name="Armchair" size={15} />Table turns, as estimated leads that never count toward recovered dollars</li>
          </ul>
        </section>
        <section className="cv-card">
          <span className="cv-h4">What not to promise yet</span>
          <ul className="cv-ul">
            <li><Icon name="Clock" size={15} />To-the-minute numbers. Data arrives in 15-minute polls until Toast partner access is approved.</li>
            <li><Icon name="ChefHat" size={15} />Ticket times. Toast's Standard API carries no kitchen-display timings.</li>
            <li><Icon name="Lock" size={15} />The client secret is sealed with the platform key, never returned, never exported.</li>
          </ul>
        </section>
      </div>
      <Callout icon="FileSpreadsheet">
        <span>Margin findings also need what each plate costs; Toast only knows the price. <button className="cv-link" onClick={() => cv.go('inputs', { kind: 'recipes' })}>Upload recipe costs</button> as a two-column sheet. Names that don't match a dish come back by name, and every upload is dated so older weeks keep their older costs.</span>
      </Callout>
    </div>
  );
}

export { CvConnect, CvConnectReal };
