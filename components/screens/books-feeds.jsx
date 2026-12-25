'use client';

// What a POS doesn't hold: invoices, pay, delivery-app statements, bookings, stock. The person picks what they want
// coming in by itself and sees the tools for it. MarginEdge opens with the restaurant's own key, so it works today;
// a tool that only lets approved partners in, or waits on Coversight's own keys, reads "Coming soon" and says what
// to do until then. Files on the Data page keep working for all of it.
import * as React from 'react';

import { Button } from '../kit';
import { Callout, Pill, useCv } from './core';
import { BrandMark } from './brand-mark';
import { FieldLabel } from './field-help';
import { groupFetch } from '../../lib/client/backend.js';
import { Failed, Waiting, fetchJson, useLoad } from './states';

async function post(url, body) {
  const r = await groupFetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}

/** What each choice brings, the tools for it, and what works until a tool is ready. `live` tools have a form below. */
export const MORE_DATA = [
  { id: 'invoices', name: 'Invoices and supplier prices', brings: 'What you paid for each item, so Coversight can spot a supplier price going up.',
    tools: [{ id: 'marginedge', name: 'MarginEdge', live: true }, { id: 'quickbooks', name: 'QuickBooks' }, { id: 'restaurant365', name: 'Restaurant365' }, { id: 'xtrachef', name: 'xtraCHEF by Toast' }],
    until: 'Until then, drop invoices on the Data page: a photo, a PDF or your supplier’s file.' },
  { id: 'payroll', name: 'Pay rates and overtime', brings: 'What each hour costs, for the POS systems that don’t send pay rates.',
    tools: [{ id: 'gusto', name: 'Gusto' }, { id: 'adp', name: 'ADP' }, { id: 'toast-payroll', name: 'Toast Payroll' }, { id: 'square-payroll', name: 'Square Payroll' }],
    until: 'Until then, drop your payroll or labor report on the Data page.' },
  { id: 'delivery', name: 'Delivery apps', brings: 'What each app sold, what it kept and what it refunded.',
    tools: [{ id: 'doordash', name: 'DoorDash' }, { id: 'ubereats', name: 'Uber Eats' }, { id: 'grubhub', name: 'Grubhub' }],
    until: 'Until then, download each app’s statement and drop it on the Data page.' },
  { id: 'bookings', name: 'Reservations', brings: 'How many guests are booked, so the forecast knows about a big night early.',
    tools: [{ id: 'opentable', name: 'OpenTable' }, { id: 'resy', name: 'Resy' }, { id: 'sevenrooms', name: 'SevenRooms' }, { id: 'tock', name: 'Tock' }],
    until: 'Until then, Covercast forecasts from your own past nights.' },
  { id: 'stock', name: 'Stock counts, recipes and waste', brings: 'What is on the shelf, what goes in each dish and what was thrown away.',
    tools: [{ id: 'marketman', name: 'MarketMan' }, { id: 'restaurant365', name: 'Restaurant365' }, { id: 'xtrachef', name: 'xtraCHEF by Toast' }],
    until: 'Until then, add counts, recipes and waste on the Data page: typed, said out loud or as a file.' },
];

export const pickStyle = (on) => ({ gap: 8, minHeight: 44, padding: '6px 12px', borderRadius: 'var(--r-ctl)', border: `1px solid ${on ? 'var(--accent)' : 'var(--border-strong)'}`, background: on ? 'var(--surface-sunken)' : 'var(--surface)', color: 'var(--fg-1)', fontSize: 'var(--text-sm)', fontWeight: 600, cursor: 'pointer', alignItems: 'center' });

const STATE = { off: ['Waiting for the first run', 'neutral'], backfilling: ['Loading 13 weeks', 'warn'], live: ['Running every night', 'good'], failing: ['Stopped', 'bad'], held: ['Needs a look', 'bad'] };
const KEY_HELP = 'In MarginEdge on a computer, a MarginEdge admin opens Setup, then API (or asks MarginEdge support to turn the API on), and makes a key. It is one long line of letters and numbers. Copy all of it. The key can only read; it can’t change anything in MarginEdge.';

/** MarginEdge: paste the key, match each MarginEdge restaurant to a room, done. */
function MarginEdge({ st, on, rooms, isOwner, setAll }) {
  const cv = useCv();
  const [key, setKey] = React.useState('');
  const [bad, setBad] = React.useState(null);
  const [busy, setBusy] = React.useState(null);
  const [map, setMap] = React.useState(null); // unit id -> room id
  const units = st?.units ?? [];
  const chosen = map ?? Object.fromEntries(units.map((u) => [u.id, u.roomId ?? '']));
  const act = async (name, fn) => { setBusy(name); setBad(null); try { await fn(); } catch (e) { setBad(e.message); } finally { setBusy(null); } };
  const [label, tone] = STATE[st?.sync?.state] ?? STATE.off;
  const unmatched = units.length > 0 && !units.some((u) => u.roomId);
  return (
    <div className="cv-col" style={{ gap: 8, padding: 12, border: '1px solid var(--border)', borderRadius: 'var(--r-box)' }} data-more-tool="marginedge">
      <div className="cv-row" style={{ gap: 10, justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div className="cv-row nowrap" style={{ gap: 10, alignItems: 'flex-start' }}>
          <BrandMark id="marginedge" name="MarginEdge" />
          <div className="cv-col" style={{ gap: 2 }}><span className="cv-h4">MarginEdge</span><span className="cv-xs cv-faint">Your invoices, line by line, every night. Read-only, with your own key, stored sealed.</span></div>
        </div>
        {st ? <Pill tone={unmatched ? 'warn' : tone}>{unmatched ? 'Match a restaurant' : label}</Pill> : <Pill icon="CircleMinus">Not connected</Pill>}
      </div>
      {bad && <Callout tone="bad" icon="CircleX">{bad}</Callout>}
      {st ? (
        <>
          {st.sync?.error && <Callout tone="bad" icon="CircleX">{st.sync.error}</Callout>}
          {units.map((u) => (
            <label key={u.id} className="cv-row nowrap" style={{ gap: 6 }}><span className="cv-small" style={{ width: 160 }}>{u.name}</span>
              <select className="input" style={{ flex: 1 }} disabled={!isOwner} value={chosen[u.id] ?? ''} onChange={(e) => setMap({ ...chosen, [u.id]: e.target.value })} aria-label={`Restaurant for ${u.name}`}>
                <option value="">Not one of ours</option>{rooms.map((r) => <option key={r.id} value={r.id}>{r.short ?? r.name ?? r.id}</option>)}
              </select>
            </label>
          ))}
          {st.sync?.at && <span className="cv-xs cv-faint">Last run {new Date(st.sync.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}. The first run reads 13 weeks of invoices; after that, only what is new.</span>}
          {isOwner && (
            <div className="cv-row" style={{ gap: 8 }}>
              {map && <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => act('rooms', async () => { const j = await post('/api/pos/connect', { provider: 'marginedge', step: 'rooms', units: units.map((u) => ({ id: u.id, roomId: chosen[u.id] || null })) }); setAll(j.status); setMap(null); cv.toast('Saved. Invoices load on tonight’s run.'); })}>Save the match</Button>}
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => act('off', async () => { const j = await post('/api/pos/disconnect', { provider: 'marginedge' }); setAll(j.status); cv.toast('Disconnected. The key was deleted; the invoices already loaded stay.'); })}>Disconnect</Button>
            </div>
          )}
        </>
      ) : !on ? <Callout icon="CircleMinus">MarginEdge can’t be connected on this server yet, because it has nowhere safe to keep a key. Dropping invoices on the Data page works.</Callout>
        : !isOwner ? <span className="cv-small cv-muted">An owner connects MarginEdge.</span> : (
          <>
            <ol className="cv-col" style={{ gap: 4, margin: 0, paddingLeft: 18 }}>
              <li className="cv-small">Ask a MarginEdge admin to make an API key.</li>
              <li className="cv-small">Paste it here and press Connect. It is checked with MarginEdge, stored sealed and never shown again.</li>
            </ol>
            <label className="cv-col" style={{ gap: 4 }}><FieldLabel help={KEY_HELP}>MarginEdge API key</FieldLabel>
              <input className="input" type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="new-password" spellCheck={false} />
            </label>
            <span><Button variant="secondary" disabled={!!busy || key.trim().length < 16} onClick={() => act('go', async () => { const j = await post('/api/pos/connect', { provider: 'marginedge', step: 'save', apiKey: key.trim() }); setAll(j.status); setKey(''); cv.toast(j.units?.some((u) => u.roomId) ? 'MarginEdge is connected. Invoices load on tonight’s run.' : 'MarginEdge is connected. Match each location to a restaurant.'); })}>{busy === 'go' ? 'Checking' : 'Connect'}</Button></span>
          </>
        )}
    </div>
  );
}

/**
 * @param {{ rooms: { id: string, short?: string, name?: string }[], isOwner: boolean, preload?: object | null }} props
 * `preload` (tests only): the answer of GET /api/pos as useLoad would hold it, with `choose` to open a topic.
 */
export function MoreData({ rooms, isOwner, preload = null }) {
  const cv = useCv();
  const [topic, setTopic] = React.useState(preload?.choose ?? 'invoices');
  const [all, setAll] = React.useState(undefined);
  const loaded = useLoad(preload ? null : () => fetchJson('/api/pos'), []);
  const read = preload ?? loaded;
  const status = all ?? read.data;
  const books = status?.books;
  const t = MORE_DATA.find((x) => x.id === topic) ?? MORE_DATA[0];
  return (
    <section className="cv-card" aria-labelledby="more-data">
      <div className="cv-card-head">
        <div className="cv-col" style={{ gap: 2 }}><span className="cv-h4" id="more-data">Everything your POS doesn&apos;t hold</span><span className="cv-xs cv-faint">Invoices, pay, delivery apps, bookings and stock live in other tools. Pick one to see how it comes in.</span></div>
      </div>
      <div className="cv-row" style={{ gap: 8, flexWrap: 'wrap' }} role="group" aria-label="What to bring in">
        {MORE_DATA.map((x) => <button key={x.id} type="button" aria-pressed={topic === x.id} onClick={() => setTopic(x.id)} data-more={x.id} style={pickStyle(topic === x.id)}>{x.name}</button>)}
      </div>
      <span className="cv-small">{t.brings}</span>
      {t.tools.some((x) => x.live) && (!status ? (read.failed ? <Failed what="the MarginEdge connection" error={read.error} kept="Nothing was changed." onRetry={read.retry} /> : <Waiting what="the MarginEdge connection" lines={2} />)
        : <MarginEdge st={books?.marginedge ?? null} on={books?.on?.marginedge !== false} rooms={rooms} isOwner={isOwner} setAll={setAll} />)}
      <ul className="cv-col" style={{ gap: 6, margin: 0, padding: 0, listStyle: 'none' }}>
        {t.tools.filter((x) => !x.live).map((x) => (
          <li key={x.id} className="cv-row nowrap" style={{ gap: 10, justifyContent: 'space-between', minHeight: 44 }} data-more-tool={x.id}>
            <span className="cv-row nowrap" style={{ gap: 10 }}><BrandMark id={x.id} name={x.name} /><span className="cv-small" style={{ fontWeight: 600 }}>{x.name}</span></span>
            <Pill>Coming soon</Pill>
          </li>
        ))}
      </ul>
      <span className="cv-small cv-muted">{t.until}</span>
      {topic !== 'bookings' && <span><Button variant="secondary" onClick={() => cv.go('inputs')}>Add it on the Data page</Button></span>}
    </section>
  );
}
