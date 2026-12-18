'use client';

// Ways the POS data comes in by itself, with no Toast API key: Toast's nightly export (a key pair Coversight makes,
// added once in Toast Web) and Square or Clover (tap Connect, sign in there, come back). Each says what it does in
// one line, what the owner does next, and how it is running. Dropping the files on the Data page always works too.
import * as React from 'react';

import { Button } from '../kit';
import { Callout, CV_LOCS, Pill, useCv } from './core';
import { BrandMark } from './brand-mark';
import { FieldLabel } from './field-help';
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
        <div className="cv-row nowrap" style={{ gap: 10, alignItems: 'flex-start' }}>
          <BrandMark id="toast-sftp" name="Toast" />
          <div className="cv-col" style={{ gap: 2 }}>
            <span className="cv-h4" id="feed-toast">Toast nightly export</span>
            <span className="cv-xs cv-faint">Toast saves your sales and time-clock files every night. Coversight picks them up each morning. No API key needed.</span>
          </div>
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
          <label className="cv-col" style={{ gap: 4 }}><FieldLabel help="Toast gives you this when it switches on your nightly export. Ask Toast support (or your Toast rep) to “enable data exports over SFTP”; they reply with a username. It is not your Toast Web sign-in.">Username from Toast</FieldLabel><input className="input" value={username} onChange={(e) => setUsername(e.target.value)} disabled={!isOwner} autoComplete="off" spellCheck={false} /></label>
          <FieldLabel help="One ID per restaurant, in the same reply from Toast support as the username. It is usually a number and is also the name of that restaurant’s folder on Toast’s export server. Type it and pick which restaurant it is.">Export ID from Toast, and the restaurant it is for</FieldLabel>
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
  square: { name: 'Square', what: 'Sales, items, payments and time cards come in every night after you sign in with Square.', gaps: 'Square doesn’t count guests, so guests are estimated from the main dishes on each check and marked Estimated on every page. Overtime is worked out from clock hours and your state’s overtime line.' },
  clover: { name: 'Clover', what: 'Orders, payments and shifts come in every night after you sign in with Clover.', gaps: 'Clover doesn’t count guests, so guests are estimated from the main dishes on each check and marked Estimated on every page. Clover keeps no pay rates: type each person’s hourly rate once here and labor cost fills in. Voided items are read from Clover, and overtime is worked out from clock hours.' },
  spoton: { name: 'SpotOn', what: 'SpotOn Restaurant. Checks, guests, tables, voided items, pay and overtime come in every night with the API key SpotOn gives you.', gaps: 'Comps come in as discounts, and SpotOn doesn’t say why an item was voided.' },
  simphony: { name: 'Micros', what: 'Oracle MICROS Simphony. Checks, items, guests and time cards come in every night through an API account you make in Oracle.', gaps: 'Comps come in as discounts.' },
};
const MICROS_FIELDS = [
  ['authHost', 'Sign-in server address', 'text', 'A web address from Oracle that usually ends in oraclecloud.com or oracleindustry.com. Oracle calls it the identity or “OIDC” server. Whoever set up your API account (your Oracle partner or IT) has it.'],
  ['appHost', 'Application server address', 'text', 'The second address Oracle gives with the API account, for Reporting and Analytics. It also ends in oraclecloud.com or oracleindustry.com, and is different from the sign-in address.'],
  ['org', 'Enterprise short name', 'text', 'A short code for your company in Oracle, a few letters like RSW. You type the same code in the “Organization” or “Enterprise” box when you sign in to Reporting and Analytics.'],
  ['clientId', 'Client ID', 'text', 'A long code Oracle shows when the API account is created, in Reporting and Analytics under Warehouse, then API accounts. Copy and paste it.'],
  ['username', 'API account username', 'text', 'The username of the API account itself, made in Reporting and Analytics under API accounts. It is not your own Micros or Reporting sign-in.'],
  ['password', 'API account password', 'password', 'The password set for that API account. It is used once to sign in to Oracle and is not kept.'],
];

function OAuthFeed({ provider, st, on, rooms, isOwner, busy, act, setAll }) {
  const cv = useCv();
  const o = OAUTH[provider];
  const [map, setMap] = React.useState({});
  React.useEffect(() => { if (st) setMap(Object.fromEntries(st.locations.map((l) => [l.id, l.roomId ?? '']))); }, [st]);
  const unmatched = st ? st.locations.filter((l) => !l.roomId).length : 0;
  return (
    <section className="cv-card" aria-labelledby={`feed-${provider}`} data-feed={provider}>
      <div className="cv-card-head">
        <div className="cv-row nowrap" style={{ gap: 10, alignItems: 'flex-start' }}>
          <BrandMark id={provider} name={o.name} />
          <div className="cv-col" style={{ gap: 2 }}><span className="cv-h4" id={`feed-${provider}`}>{o.name}</span><span className="cv-xs cv-faint">{o.what}</span></div>
        </div>
        {st ? (unmatched ? <Pill tone="warn">Pick a restaurant</Pill> : <Pill tone="good">Connected</Pill>) : on ? <Pill>Not connected</Pill> : <Pill>Coming soon</Pill>}
      </div>
      {!st && !on && <span className="cv-small cv-muted">{o.name} sign-in isn&apos;t switched on for Coversight yet. Until it is, drop {o.name}&apos;s export files on the Data page.</span>}
      {!st && on && provider === 'simphony' && (isOwner ? <MicrosForm busy={busy} act={act} setAll={setAll} /> : <Callout icon="Lock">Only an owner can connect Micros.</Callout>)}
      {!st && on && provider === 'spoton' && (isOwner ? <SpotOnForm busy={busy} act={act} setAll={setAll} /> : <Callout icon="Lock">Only an owner can connect SpotOn.</Callout>)}
      {!st && on && provider !== 'simphony' && provider !== 'spoton' && (isOwner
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
          {provider === 'clover' && isOwner && <PayRates count={st.payRates ?? 0} busy={busy} act={act} setAll={setAll} />}
          <span className="cv-xs cv-faint">{o.gaps}</span>
          {isOwner && <span><Button size="sm" variant="ghost" disabled={!!busy} onClick={() => act(`off-${provider}`, async () => { setAll((await post('/api/pos/disconnect', { provider })).status); cv.toast(`Disconnected. The ${o.name} sign-in was deleted.`); })}>Disconnect</Button></span>}
        </div>
      )}
    </section>
  );
}

/** Clover keeps no pay rates: the owner types each person's hourly rate once, and labor cost fills in. Owner only. */
function PayRates({ count, busy, act, setAll }) {
  const cv = useCv();
  const [people, setPeople] = React.useState(null); // null = closed
  const [typed, setTyped] = React.useState({});
  const [bad, setBad] = React.useState(null);
  const open = () => act('pay-open', async () => {
    setBad(null);
    try {
      const j = await post('/api/pos/connect', { provider: 'clover', step: 'pay' });
      setPeople(j.people); setTyped(Object.fromEntries(j.people.map((p) => [p.name, p.rate == null ? '' : String(p.rate)])));
    } catch (e) { setBad(e.message); }
  });
  const rateOf = (v) => (String(v).trim() === '' ? null : Number(String(v).replace(/[$,\s]/g, '')));
  const wrong = people ? people.filter((p) => { const r = rateOf(typed[p.name] ?? ''); return r != null && !(Number.isFinite(r) && r >= 0 && r <= 300); }) : [];
  const save = () => act('pay-save', async () => {
    setBad(null);
    try {
      const j = await post('/api/pos/connect', { provider: 'clover', step: 'pay', rates: people.map((p) => ({ name: p.name, rate: rateOf(typed[p.name] ?? '') })) });
      setAll(j.status); setPeople(null); cv.toast('Pay rates saved. Labor cost is filled in from them.');
    } catch (e) { setBad(e.message); }
  });
  return (
    <div className="cv-col" style={{ gap: 8 }} data-pay-rates>
      <div className="cv-row" style={{ gap: 8, alignItems: 'center' }}>
        <span className="cv-small" style={{ flex: 1 }}>{count ? `Pay rates typed for ${count} ${count === 1 ? 'person' : 'people'}.` : 'No pay rates yet, so labor cost is blank.'}</span>
        {!people && <Button size="sm" variant="secondary" disabled={!!busy} onClick={open}>{busy === 'pay-open' ? 'Opening…' : count ? 'Change pay rates' : 'Add pay rates'}</Button>}
      </div>
      {people && people.length === 0 && <span className="cv-small cv-muted">No one has clocked in on Clover yet. Come back after the first night&apos;s run.</span>}
      {people && people.length > 0 && (
        <>
          <FieldLabel help="What each person is paid for one hour, before tips. Your payroll report or pay stubs have it. Leave a salaried person blank. Only owners can see these.">Pay per hour</FieldLabel>
          {people.map((p) => (
            <label key={p.name} className="cv-row nowrap" style={{ gap: 6 }}>
              <span className="cv-small" style={{ flex: 1 }}>{p.name}</span>
              <input className="input" style={{ width: 110, minHeight: 44 }} inputMode="decimal" placeholder="$ per hour" value={typed[p.name] ?? ''} onChange={(e) => setTyped((t) => ({ ...t, [p.name]: e.target.value }))} aria-label={`Pay per hour for ${p.name}`} aria-invalid={wrong.includes(p) || undefined} />
            </label>
          ))}
          {wrong.length > 0 && <Callout tone="bad" icon="CircleX">A pay rate is a dollar amount up to $300 an hour.</Callout>}
          <span className="cv-xs cv-faint">Labor cost becomes hours times these rates (Calculated). Overtime pay above the normal rate is not added.</span>
          <div className="cv-row" style={{ gap: 8 }}>
            <Button size="sm" variant="secondary" disabled={!!busy || wrong.length > 0} onClick={save}>{busy === 'pay-save' ? 'Saving…' : 'Save pay rates'}</Button>
            <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setPeople(null)}>Cancel</Button>
          </div>
        </>
      )}
      {people && people.length === 0 && <span><Button size="sm" variant="ghost" onClick={() => setPeople(null)}>Close</Button></span>}
      {bad && <Callout tone="bad" icon="CircleX">{bad}</Callout>}
    </div>
  );
}

/** Micros: the six things from the API account an Oracle admin makes. The password is used once and not kept. */
function MicrosForm({ busy, act, setAll }) {
  const cv = useCv();
  const [f, setF] = React.useState({ authHost: '', appHost: '', org: '', clientId: '', username: '', password: '' });
  const [bad, setBad] = React.useState(null); // shown on this card, where the person is typing
  const ready = MICROS_FIELDS.every(([k]) => f[k].trim());
  return (
    <div className="cv-col" style={{ gap: 8 }}>
      <ol className="cv-col" style={{ gap: 4, margin: 0, paddingLeft: 18 }}>
        <li className="cv-small">Ask whoever looks after your Micros (your Oracle partner or IT) for an &quot;API account&quot; for the Business Intelligence API.</li>
        <li className="cv-small">They send six things. Type them here and press Connect.</li>
      </ol>
      {MICROS_FIELDS.map(([k, label, type, help]) => (
        <label key={k} className="cv-col" style={{ gap: 4 }}><FieldLabel help={help}>{label}</FieldLabel>
          <input className="input" type={type} value={f[k]} onChange={(e) => setF((x) => ({ ...x, [k]: e.target.value }))} autoComplete={type === 'password' ? 'new-password' : 'off'} spellCheck={false} />
        </label>
      ))}
      {bad && <Callout tone="bad" icon="CircleX">{bad} Nothing was saved.</Callout>}
      <span className="cv-xs cv-faint">The password is used once to sign in to Oracle and is not kept.</span>
      <span><Button variant="secondary" disabled={!!busy || !ready} onClick={() => act('go-simphony', async () => { setBad(null); let j; try { j = await post('/api/pos/connect', { provider: 'simphony', step: 'save', ...f }); } catch (e) { setBad(e.message); return; } setAll(j.status); setF((x) => ({ ...x, password: '' })); cv.toast(j.matched ? 'Micros is connected. The first 13 weeks load tonight, or press Sync now.' : 'Micros is connected. Pick the restaurant for each location.'); })}>{busy === 'go-simphony' ? 'Signing in to Oracle…' : 'Connect Micros'}</Button></span>
    </div>
  );
}

const SPOTON_FIELDS = [
  ['apiKey', 'SpotOn API key', 'password', 'SpotOn makes this for you. Ask your SpotOn rep or SpotOn support for a “POS Export API key” so Coversight can read your reports. It is one long line of letters and numbers. The key can only read; it can’t change anything in SpotOn.'],
  ['locationIds', 'SpotOn location IDs', 'text', 'SpotOn sends these with the key: one ID for each restaurant the key can read. If you have more than one, type them with a comma between. If you only got a key, ask SpotOn which location IDs it covers.'],
];
/** SpotOn: the key SpotOn issues and the location IDs it covers. Each location is checked with SpotOn before anything is kept. */
function SpotOnForm({ busy, act, setAll }) {
  const cv = useCv();
  const [f, setF] = React.useState({ apiKey: '', locationIds: '' });
  const [bad, setBad] = React.useState(null);
  const ids = f.locationIds.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
  const ready = f.apiKey.trim().length >= 16 && ids.length > 0;
  return (
    <div className="cv-col" style={{ gap: 8 }}>
      <ol className="cv-col" style={{ gap: 4, margin: 0, paddingLeft: 18 }}>
        <li className="cv-small">Ask your SpotOn rep for a POS Export API key and your location IDs.</li>
        <li className="cv-small">Type them here and press Connect. The key is checked with SpotOn, stored sealed and never shown again.</li>
      </ol>
      {SPOTON_FIELDS.map(([k, label, type, help]) => (
        <label key={k} className="cv-col" style={{ gap: 4 }}><FieldLabel help={help}>{label}</FieldLabel>
          <input className="input" type={type} value={f[k]} onChange={(e) => setF((x) => ({ ...x, [k]: e.target.value }))} autoComplete={type === 'password' ? 'new-password' : 'off'} spellCheck={false} />
        </label>
      ))}
      {bad && <Callout tone="bad" icon="CircleX">{bad} Nothing was saved.</Callout>}
      <span><Button variant="secondary" disabled={!!busy || !ready} onClick={() => act('go-spoton', async () => { setBad(null); let j; try { j = await post('/api/pos/connect', { provider: 'spoton', step: 'save', apiKey: f.apiKey.trim(), locationIds: ids }); } catch (e) { setBad(e.message.replace(/ Nothing was saved\.$/, '')); return; } setAll(j.status); setF({ apiKey: '', locationIds: '' }); cv.toast(j.matched ? 'SpotOn is connected. The first weeks load tonight, or press Sync now.' : 'SpotOn is connected. Pick the restaurant for each location.'); })}>{busy === 'go-spoton' ? 'Checking with SpotOn…' : 'Connect SpotOn'}</Button></span>
    </div>
  );
}

/** Aloha has no open door for an app like this one: say so, and say what works today. */
function Aloha({ onFiles }) {
  return (
    <section className="cv-card" aria-labelledby="feed-aloha" data-feed="aloha">
      <div className="cv-card-head">
        <div className="cv-row nowrap" style={{ gap: 10, alignItems: 'flex-start' }}>
          <BrandMark id="aloha" name="Aloha" />
          <div className="cv-col" style={{ gap: 2 }}><span className="cv-h4" id="feed-aloha">Aloha</span><span className="cv-xs cv-faint">NCR Voyix Aloha. Aloha only lets approved partners connect, so for now its reports come in as files.</span></div>
        </div>
        <Pill>Files for now</Pill>
      </div>
      <span className="cv-small cv-muted">Export sales and labor from Aloha (Aloha Insight or your back-office reports) as CSV or Excel and drop them on the Data page. They are read the same way as everything else.</span>
      <span><Button variant="secondary" onClick={onFiles}>Drop Aloha files</Button></span>
    </section>
  );
}

/**
 * `preload` (tests only): the answer of GET /api/pos as useLoad would hold it.
 */
/** Any POS with no card of its own: its exports come in as files, read the same way as everything else. */
function OtherPos({ onFiles }) {
  return (
    <section className="cv-card" aria-labelledby="feed-other" data-feed="other">
      <div className="cv-card-head">
        <div className="cv-col" style={{ gap: 2 }}><span className="cv-h4" id="feed-other">Another POS</span><span className="cv-xs cv-faint">Revel or any other system that can export a report.</span></div>
        <Pill>Files</Pill>
      </div>
      <span className="cv-small cv-muted">Export sales by day, items sold and hours worked as CSV or Excel and drop them on the Data page. Coversight works out what each file is and shows it to you before anything is saved.</span>
      <span><Button variant="secondary" onClick={onFiles}>Drop your files</Button></span>
    </section>
  );
}

/** Systems that only let approved partners or their own app store connect: say so, and say what works today. */
export const POS_SOON = {
  touchbistro: { name: 'TouchBistro', why: 'TouchBistro has no open connection: it gives a key to each partner one by one, so Coversight has to be approved first.' },
  lightspeed: { name: 'Lightspeed Restaurant', why: 'Lightspeed connects through a sign-in that needs Coversight’s own app to be registered with Lightspeed first.' },
  shift4: { name: 'Shift4 Dine', why: 'Shift4 Dine (SkyTab) connects through the Shift4 Marketplace, which Coversight has to be listed in first.' },
};
function SoonPos({ id, onFiles }) {
  const x = POS_SOON[id];
  return (
    <section className="cv-card" aria-labelledby={`feed-${id}`} data-feed={id}>
      <div className="cv-card-head">
        <div className="cv-row nowrap" style={{ gap: 10, alignItems: 'flex-start' }}>
          <BrandMark id={id} name={x.name} />
          <div className="cv-col" style={{ gap: 2 }}><span className="cv-h4" id={`feed-${id}`}>{x.name}</span><span className="cv-xs cv-faint">{x.why}</span></div>
        </div>
        <Pill>Coming soon</Pill>
      </div>
      <span className="cv-small cv-muted">Until then, export sales, items sold and hours worked from {x.name} as CSV or Excel and drop them on the Data page. They are read the same way as everything else.</span>
      <span><Button variant="secondary" onClick={onFiles}>Drop {x.name} files</Button></span>
    </section>
  );
}

/**
 * `only`: the POS picked on the page (toast, square, clover, simphony, aloha, other); just that one's cards are drawn.
 * `onFound(provider)`: told once which sign-in feed is already connected, so the page can open on it.
 */
export function PosFeeds({ preload = null, only = 'toast', onFound = null }) {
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
  const found = st ? ['square', 'clover', 'simphony', 'spoton'].find((p) => st[p]) ?? null : null;
  React.useEffect(() => { if (found && onFound) onFound(found); }, [found]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!st) return read.failed ? <Failed what="the POS connections" error={read.error} kept="Nothing was changed." onRetry={read.retry} /> : <Waiting what="the POS connections" lines={3} />;
  const any = st['toast-sftp']?.checked?.ok || st.square || st.clover || st.simphony || st.spoton;
  return (
    <div className="cv-col" style={{ gap: 12 }} data-pos-feeds>
      {OAUTH[only] || only === 'toast' ? (
        <div className="cv-col" style={{ gap: 2 }}>
          <span className="cv-h3">Bring your data in by itself</span>
          <span className="cv-small cv-muted">Set this up once and your numbers refresh every night.</span>
        </div>
      ) : null}
      {err && <Callout tone="bad" icon="CircleX">{err}</Callout>}
      {only === 'toast' && <ToastNightly st={st['toast-sftp']} on={st.on['toast-sftp']} rooms={rooms} isOwner={isOwner} busy={busy} act={act} setAll={setAll} />}
      {OAUTH[only] && <OAuthFeed provider={only} st={st[only]} on={st.on[only]} rooms={rooms} isOwner={isOwner} busy={busy} act={act} setAll={setAll} />}
      {only === 'aloha' && <Aloha onFiles={() => cv.go('inputs')} />}
      {POS_SOON[only] && <SoonPos id={only} onFiles={() => cv.go('inputs')} />}
      {only === 'other' && <OtherPos onFiles={() => cv.go('inputs')} />}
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
