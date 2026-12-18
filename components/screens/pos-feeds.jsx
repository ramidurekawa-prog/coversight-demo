'use client';

// Ways the POS data comes in by itself, with no Toast API key: Toast's nightly export (a key pair Coversight makes,
// added once in Toast Web) and Square or Clover (tap Connect, sign in there, come back). Each says what it does in
// one line, what the owner does next, and how it is running. Dropping the files on the Data page always works too.
import * as React from 'react';

import { Button } from '../kit';
import { Callout, CV_LOCS, Pill, useCv } from './core';
import { engine, useEngine } from '../engine';
import { can } from '../../lib/auth/roles.js';
import { groupFetch } from '../../lib/client/backend.js';
import { Failed, Waiting, fetchJson, useLoad } from './states';

async function post(url, body) {
  const r = await groupFetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}

const STATE = { off: ['Waiting for the first run', 'neutral'], backfilling: ['Loading 13 weeks', 'warn'], live: ['Running every night', 'good'], failing: ['Stopped', 'bad'] };
const ago = (t) => { if (!t) return 'not yet'; const m = Math.round((Date.now() - Date.parse(t)) / 6e4); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const roomName = (rooms, id) => rooms.find((r) => r.id === id)?.short ?? id;

function SyncLine({ sync, rooms }) {
  const [label, tone] = STATE[sync?.state] ?? STATE.off;
  const held = Object.entries(sync?.rooms ?? {});
  return (
    <div className="cv-col" style={{ gap: 4 }} data-feed-sync={sync?.state ?? 'off'}>
      <span className="cv-row" style={{ gap: 8, flexWrap: 'wrap' }}><Pill tone={tone}>{label}</Pill><span className="cv-xs cv-faint">Last run {ago(sync?.at)}</span></span>
      {sync?.error && <Callout tone="bad" icon="CircleX">{sync.error} Dropping the files on the Data page still works meanwhile.</Callout>}
      {held.length > 0 && <span className="cv-xs cv-faint">{held.map(([id, d]) => `${roomName(rooms, id)}: ${d.days} days${d.newest ? `, newest ${d.newest}` : ''}${d.missing ? `, ${d.missing} still to load` : ''}`).join(' · ')}</span>}
    </div>
  );
}

/* ---------------------------------------------------------------- Toast nightly export */
function ToastNightly({ st, on, rooms, isOwner, busy, act, setAll }) {
  const cv = useCv();
  const [username, setUsername] = React.useState(st?.username ?? '');
  const [exports, setExports] = React.useState(st?.exports?.length ? st.exports : [{ exportId: '', roomId: rooms[0]?.id ?? '' }]);
  React.useEffect(() => { if (st?.username) setUsername(st.username); if (st?.exports?.length) setExports(st.exports); }, [st?.username, st?.exports]);
  const setE = (i, k, v) => setExports((xs) => xs.map((x, j) => (j === i ? { ...x, [k]: v.trim() } : x)));
  const copy = async () => { try { await navigator.clipboard.writeText(st.publicKey); cv.toast('Key copied. Paste it in Toast Web.'); } catch { cv.toast('Select the key and copy it.'); } };
  const ready = username.trim().length > 1 && exports.every((e) => e.exportId && e.roomId);
  return (
    <section className="cv-card" aria-labelledby="feed-toast" data-feed="toast-sftp">
      <div className="cv-card-head">
        <div className="cv-col" style={{ gap: 2 }}>
          <span className="cv-h4" id="feed-toast">Toast nightly export</span>
          <span className="cv-xs cv-faint">Toast saves your sales and time-clock files every night. Coversight picks them up each morning. No API key needed.</span>
        </div>
        {st?.checked?.ok ? <Pill tone="good">Connected</Pill> : st ? <Pill tone="warn">Almost there</Pill> : <Pill>Not set up</Pill>}
      </div>
      {!on && <Callout tone="warn" icon="Lock">The server has no CREDENTIALS_KEY yet, so it can&apos;t keep a key safely.</Callout>}
      {!isOwner && !st && <Callout icon="Lock">Only an owner can set this up.</Callout>}
      {isOwner && on && !st && (
        <div className="cv-col" style={{ gap: 8 }}>
          <span className="cv-small">Step 1 of 3: make a key for Toast. It takes a few seconds.</span>
          <span><Button variant="secondary" disabled={!!busy} onClick={() => act('key', async () => setAll((await post('/api/pos/connect', { provider: 'toast-sftp', step: 'key' })).status))}>{busy === 'key' ? 'Making the key…' : 'Make the key'}</Button></span>
        </div>
      )}
      {st && (
        <div className="cv-col" style={{ gap: 10 }}>
          <ol className="cv-col" style={{ gap: 6, margin: 0, paddingLeft: 18 }}>
            <li className="cv-small">In Toast Web, open Reports, then Settings, then SSH keys. Add this key.
              <span className="cv-col" style={{ gap: 6, marginTop: 6 }}>
                <textarea className="input" readOnly rows={3} value={st.publicKey} aria-label="Key for Toast" onFocus={(e) => e.target.select()} style={{ height: 'auto', padding: 8, fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)' }} />
                <span><Button size="sm" variant="secondary" onClick={copy}>Copy the key</Button></span>
              </span>
            </li>
            <li className="cv-small">Ask Toast support to turn on the nightly data export. They send you a username and an export ID for each restaurant.</li>
            <li className="cv-small">Type them here and press Connect.</li>
          </ol>
          <label className="cv-col" style={{ gap: 4 }}><span className="cv-small">Username from Toast</span><input className="input" value={username} onChange={(e) => setUsername(e.target.value)} disabled={!isOwner} autoComplete="off" spellCheck={false} /></label>
          <span className="cv-small">Export ID from Toast, and the restaurant it is for</span>
          {exports.map((e, i) => (
            <span key={i} className="cv-row nowrap" style={{ gap: 6 }}>
              <input className="input" style={{ flex: 1 }} placeholder="Export ID" value={e.exportId} onChange={(ev) => setE(i, 'exportId', ev.target.value)} disabled={!isOwner} aria-label={`Export ID ${i + 1}`} spellCheck={false} />
              <select className="input" style={{ width: 'auto' }} value={e.roomId} onChange={(ev) => setE(i, 'roomId', ev.target.value)} disabled={!isOwner} aria-label={`Restaurant for export ${i + 1}`}>{rooms.map((x) => <option key={x.id} value={x.id}>{x.short}</option>)}</select>
            </span>
          ))}
          {isOwner && exports.length < rooms.length && <span><Button size="sm" variant="ghost" onClick={() => setExports((xs) => [...xs, { exportId: '', roomId: rooms[xs.length]?.id ?? rooms[0].id }])}>Add a restaurant</Button></span>}
          {st.checked && (st.checked.ok
            ? <Callout tone="good" icon="CircleCheck">{st.checked.error ?? `Connected. ${st.checked.folders} nightly file${st.checked.folders === 1 ? '' : 's'} found.`}</Callout>
            : <Callout tone="bad" icon="CircleX">{st.checked.error}</Callout>)}
          {st.checked?.ok && <SyncLine sync={st.sync} rooms={rooms} />}
          <span className="cv-xs cv-faint">Toast keeps each night&apos;s files for 7 days, so drop one 13-week export on the Data page once to fill in the history.</span>
          {isOwner && (
            <div className="cv-row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <Button variant="secondary" disabled={!!busy || !ready} onClick={() => act('save', async () => { const j = await post('/api/pos/connect', { provider: 'toast-sftp', step: 'save', username, exports }); setAll(j.status); cv.toast(j.checked.ok ? 'Connected to Toast’s nightly export.' : 'Saved. Toast didn’t let us in yet: see why below.'); })}>{busy === 'save' ? 'Trying Toast…' : st.checked ? 'Try again' : 'Connect'}</Button>
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => act('off-toast', async () => { setAll((await post('/api/pos/disconnect', { provider: 'toast-sftp' })).status); cv.toast('Stopped. The key was deleted; remove it in Toast Web too.'); })}>Stop</Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------- Square and Clover */
const OAUTH = {
  square: { name: 'Square', what: 'Sales, items, payments and time cards come in every night after you sign in with Square.', gaps: 'Square doesn’t count guests or split overtime, so those stay blank, never guessed.' },
  clover: { name: 'Clover', what: 'Orders, payments and shifts come in every night after you sign in with Clover.', gaps: 'Clover doesn’t count guests or keep pay rates, so covers and labor cost stay blank, never guessed.' },
};

function OAuthFeed({ provider, st, on, rooms, isOwner, busy, act, setAll }) {
  const cv = useCv();
  const o = OAUTH[provider];
  const [map, setMap] = React.useState({});
  React.useEffect(() => { if (st) setMap(Object.fromEntries(st.locations.map((l) => [l.id, l.roomId ?? '']))); }, [st]);
  const unmatched = st ? st.locations.filter((l) => !l.roomId).length : 0;
  return (
    <section className="cv-card" aria-labelledby={`feed-${provider}`} data-feed={provider}>
      <div className="cv-card-head">
        <div className="cv-col" style={{ gap: 2 }}><span className="cv-h4" id={`feed-${provider}`}>{o.name}</span><span className="cv-xs cv-faint">{o.what}</span></div>
        {st ? (unmatched ? <Pill tone="warn">Pick a restaurant</Pill> : <Pill tone="good">Connected</Pill>) : on ? <Pill>Not connected</Pill> : <Pill>Coming soon</Pill>}
      </div>
      {!st && !on && <span className="cv-small cv-muted">{o.name} sign-in isn&apos;t switched on for Coversight yet. Until it is, drop {o.name}&apos;s export files on the Data page.</span>}
      {!st && on && (isOwner
        ? <span><Button variant="secondary" disabled={!!busy} onClick={() => act(`go-${provider}`, async () => { const j = await post('/api/pos/connect', { provider, step: 'start' }); window.location.assign(j.url); })}>{busy === `go-${provider}` ? `Opening ${o.name}…` : `Connect ${o.name}`}</Button></span>
        : <Callout icon="Lock">Only an owner can connect {o.name}.</Callout>)}
      {st && (
        <div className="cv-col" style={{ gap: 10 }}>
          {st.locations.length === 0 && <Callout tone="warn" icon="TriangleAlert">{o.name} didn&apos;t list any locations. Disconnect and connect again, or ask {o.name} support.</Callout>}
          {st.locations.map((l) => (
            <label key={l.id} className="cv-row nowrap" style={{ gap: 6 }}>
              <span className="cv-small" style={{ flex: 1 }}>{l.name}</span>
              <select className="input" style={{ width: 'auto' }} value={map[l.id] ?? ''} disabled={!isOwner} onChange={(e) => setMap((m) => ({ ...m, [l.id]: e.target.value }))} aria-label={`Restaurant for ${l.name}`}>
                <option value="">Not used</option>{rooms.map((x) => <option key={x.id} value={x.id}>{x.short}</option>)}
              </select>
            </label>
          ))}
          {isOwner && st.locations.some((l) => (l.roomId ?? '') !== (map[l.id] ?? '')) && (
            <span><Button size="sm" variant="secondary" disabled={!!busy} onClick={() => act(`rooms-${provider}`, async () => { setAll((await post('/api/pos/connect', { provider, step: 'rooms', locations: Object.entries(map).map(([id, roomId]) => ({ id, roomId: roomId || null })) })).status); cv.toast('Saved. Tonight’s run loads it.'); })}>Save</Button></span>
          )}
          <SyncLine sync={st.sync} rooms={rooms} />
          <span className="cv-xs cv-faint">{o.gaps}</span>
          {isOwner && <span><Button size="sm" variant="ghost" disabled={!!busy} onClick={() => act(`off-${provider}`, async () => { setAll((await post('/api/pos/disconnect', { provider })).status); cv.toast(`Disconnected. The ${o.name} sign-in was deleted.`); })}>Disconnect</Button></span>}
        </div>
      )}
    </section>
  );
}

/**
 * `preload` (tests only): the answer of GET /api/pos as useLoad would hold it.
 */
export function PosFeeds({ preload = null }) {
  const cv = useCv();
  const eng = useEngine();
  const isOwner = can(eng.viewer?.role, 'group.own');
  const canRun = can(eng.viewer?.role, 'group.manage');
  const rooms = CV_LOCS.filter((l) => l.id !== 'all');
  const loaded = useLoad(preload ? null : () => fetchJson('/api/pos'), [eng.org?.id]);
  const read = preload ?? loaded;
  const [all, setAll] = React.useState(undefined);
  React.useEffect(() => { if (read.data) setAll(read.data); }, [read.data]);
  const st = all ?? read.data;
  const [busy, setBusy] = React.useState(null);
  const [err, setErr] = React.useState(null);
  const act = async (name, fn) => { setBusy(name); setErr(null); try { await fn(); } catch (e) { setErr(e.message); } finally { setBusy(null); } };
  // Back from Square or Clover's sign-in: say how it went once, then tidy the address.
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const q = new URLSearchParams(window.location.search);
    const p = q.get('pos');
    if (!p || !OAUTH[p]) return;
    if (q.get('error')) setErr(q.get('error'));
    else if (q.get('connected')) cv.toast(Number(q.get('matched')) ? `${OAUTH[p].name} is connected. The first 13 weeks load tonight, or press Sync now.` : `${OAUTH[p].name} is connected. Pick the restaurant for each location.`);
    try { window.history.replaceState(window.history.state, '', window.location.pathname); } catch { /* no history */ }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!st) return read.failed ? <Failed what="the POS connections" error={read.error} kept="Nothing was changed." onRetry={read.retry} /> : <Waiting what="the POS connections" lines={3} />;
  const any = st['toast-sftp']?.checked?.ok || st.square || st.clover;
  return (
    <div className="cv-col" style={{ gap: 12 }} data-pos-feeds>
      <div className="cv-col" style={{ gap: 2 }}>
        <span className="cv-h3">Bring your data in by itself</span>
        <span className="cv-small cv-muted">Set one of these up once and your numbers refresh every night. No API key needed.</span>
      </div>
      {err && <Callout tone="bad" icon="CircleX">{err}</Callout>}
      <ToastNightly st={st['toast-sftp']} on={st.on['toast-sftp']} rooms={rooms} isOwner={isOwner} busy={busy} act={act} setAll={setAll} />
      <div className="cv-grid g2">
        <OAuthFeed provider="square" st={st.square} on={st.on.square} rooms={rooms} isOwner={isOwner} busy={busy} act={act} setAll={setAll} />
        <OAuthFeed provider="clover" st={st.clover} on={st.on.clover} rooms={rooms} isOwner={isOwner} busy={busy} act={act} setAll={setAll} />
      </div>
      {any && canRun && (
        <span><Button size="sm" variant="secondary" disabled={!!busy} onClick={() => act('sync', async () => {
          const j = await post('/api/jobs', { job: 'sync' });
          setAll(await fetchJson('/api/pos'));
          await engine.hydrate();
          cv.toast(j.result?.ok ? 'Synced. Every figure now reads the newest data.' : 'The sync stopped. See why above.');
        })}>{busy === 'sync' ? 'Syncing…' : 'Sync now'}</Button></span>
      )}
    </div>
  );
}
