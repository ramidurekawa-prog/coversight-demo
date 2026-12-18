'use client';

import * as React from 'react';

import { Button, Icon } from '../../kit';
import { CV_LOCS, Callout, PageHead, Pill, useCv } from '../core';
import { CV_ROLES } from '../../../lib/pages';
import { useEngine } from '../../engine';
import { can, needsRooms, ROLE_LABEL } from '../../../lib/auth/roles.js';
import { changingGroup, groupFetch, leaveFor } from '../../../lib/client/backend.js';
import { Empty, Failed, Held, Waiting, useHold } from '../states';

/* Team & groups: which groups you belong to (and switching), starting your own
 * group, the people in this one, invite links, roles and rooms. */

const roomRole = needsRooms;
const ROLE = ROLE_LABEL;
const inputStyle = { height: 32, padding: '0 8px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-strong)', background: 'var(--surface)', color: 'var(--fg-1)', font: 'inherit', fontSize: 'var(--text-sm)' };

async function call(path, body, changing) {
  /* Every request names the group this tab shows, except the one whose job is to change group.
     `changing`: this request is the one changing group (changingGroup()); groupFetch releases it if this tab turns out to be showing another group. */
  const send = path === '/api/orgs/switch' ? fetch : groupFetch;
  const res = await send(path, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, changing);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

function RoomPicks({ value, onChange }) {
  const rooms = CV_LOCS.filter((l) => l.id !== 'all');
  return (
    <span className="cv-row" style={{ gap: 6, flexWrap: 'wrap' }}>
      {rooms.map((r) => (
        <label key={r.id} className="cv-row nowrap cv-small" style={{ gap: 4 }}>
          <input type="checkbox" checked={value.includes(r.id)} onChange={(e) => onChange(e.target.checked ? [...value, r.id] : value.filter((x) => x !== r.id))} />{r.short}
        </label>
      ))}
    </span>
  );
}

/* `initial`: what /api/orgs answered, for a render that runs no effects (tests); the page always loads its own. */
function Groups({ initial = null }) {
  const eng = useEngine();
  const hold = useHold();
  const [orgs, setOrgs] = React.useState(initial);
  const [form, setForm] = React.useState({ name: '', rooms: [{ name: '', seats: 80 }] });
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState(null);
  const [loadErr, setLoadErr] = React.useState(null);
  const loadOrgs = React.useCallback(() => { setLoadErr(null); call('/api/orgs').then(setOrgs).catch((e) => setLoadErr(e.message)); }, []);
  React.useEffect(() => { if (!initial) loadOrgs(); }, [loadOrgs, initial]);
  const go = async (orgId) => { if (hold) return; const failed = changingGroup(); try { await call('/api/orgs/switch', { orgId }); } catch (x) { failed(); setErr(x.message); return; } leaveFor('/'); };
  const create = async (e) => {
    e.preventDefault();
    if (hold) return;
    setBusy(true); setErr(null);
    /* Making a group moves this browser into it. Until this answers, "you are in another group" on some other request is expected and must not replace the way to the Data page. */
    const failed = changingGroup();
    try {
      await call('/api/orgs', { name: form.name, rooms: form.rooms.map((r) => ({ name: r.name, seats: Number(r.seats) || 1 })) }, failed);
      leaveFor('/inputs/');
    } catch (x) { failed(); setErr(x.message); setBusy(false); }
  };
  const setRoom = (i, k, v) => setForm({ ...form, rooms: form.rooms.map((r, j) => (j === i ? { ...r, [k]: v } : r)) });
  return (
    <section className="cv-card" aria-labelledby="groups-head">
      <div className="cv-card-head"><span className="cv-h4" id="groups-head">Your groups</span></div>
      {!orgs ? (loadErr ? <Failed what="your groups" error={loadErr} onRetry={loadOrgs} /> : <Waiting what="your groups" lines={2} />) : (
        <div className="cv-col" style={{ gap: 0 }}>
          {orgs.orgs.map((o) => (
            <div key={o.id} className="cv-row nowrap" style={{ gap: 10, padding: '8px 0', borderTop: '1px solid var(--border)' }}>
              <Icon name={o.sample ? 'FlaskConical' : 'Building2'} size={16} />
              <span className="cv-small" style={{ flex: 1, fontWeight: o.id === orgs.current ? 700 : 400 }}>{o.name}</span>
              <Pill>{ROLE[o.role]}</Pill>
              {o.id === orgs.current ? <Pill tone="good" icon="Check">Viewing</Pill> : <Button size="sm" variant="secondary" disabled={!!hold} onClick={() => go(o.id)}>Switch</Button>}
            </div>
          ))}
        </div>
      )}
      {eng.viewer?.anonymous ? (
        <Callout icon="Lock">Create an account (sign out, then “Create an account”) to start your own group. Sample guests can’t.</Callout>
      ) : (
        <form className="cv-col" style={{ gap: 8, borderTop: '1px solid var(--border)', paddingTop: 12 }} onSubmit={create}>
          <span className="cv-small" style={{ fontWeight: 600 }}>Start your own group</span>
          <span className="cv-xs cv-faint">{orgs?.blank
            ? 'Each location starts empty: it shows only its own numbers, once you add its sales, schedule or Toast exports on Data.'
            : 'Each location starts on sample numbers so every page works today, labelled as such; loading its Toast exports on the Data page replaces them with its own.'}</span>
          <input style={inputStyle} placeholder="Group name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required minLength={2} maxLength={80} aria-label="Group name" />
          {form.rooms.map((r, i) => (
            <span key={i} className="cv-row nowrap" style={{ gap: 8 }}>
              <input style={{ ...inputStyle, flex: 1 }} placeholder={`Room ${i + 1} name`} value={r.name} onChange={(e) => setRoom(i, 'name', e.target.value)} required maxLength={60} aria-label={`Room ${i + 1} name`} />
              <input style={{ ...inputStyle, width: 90 }} type="number" min={1} max={2000} value={r.seats} onChange={(e) => setRoom(i, 'seats', e.target.value)} aria-label={`Room ${i + 1} seats`} />
              <span className="cv-xs cv-faint">seats</span>
              {form.rooms.length > 1 && <Button size="sm" variant="ghost" icon="Trash2" aria-label={`Remove location ${i + 1}`} onClick={() => setForm({ ...form, rooms: form.rooms.filter((_, j) => j !== i) })} />}
            </span>
          ))}
          <span className="cv-row" style={{ gap: 8 }}>
            {form.rooms.length < 12 && <Button size="sm" variant="ghost" icon="Plus" onClick={() => setForm({ ...form, rooms: [...form.rooms, { name: '', seats: 80 }] })}>Add a location</Button>}
            <Button size="sm" icon="Check" type="submit" disabled={busy || !!hold}>{busy ? 'Creating…' : 'Create the group'}</Button>
          </span>
          <Held reason={hold} />
        </form>
      )}
      {err && <Failed save what="that change" error={err} kept="Nothing changed. What you typed is still here." />}
    </section>
  );
}

/* `initial`: what /api/team answered, for a render that runs no effects (tests); the page always loads its own. */
function People({ initial = null }) {
  const cv = useCv();
  const eng = useEngine();
  /* The sample group's own people (teardown P2-27): the owner the sidebar names and each location's GM, shown, not editable. */
  const sampleTeam = eng.org?.sample ? [
    { key: 'owner', name: CV_ROLES.owner.person, role: 'Owner', where: 'All locations' },
    ...CV_LOCS.filter((l) => l.id !== 'all' && l.gm).map((l) => ({ key: l.id, name: l.gm, role: 'GM', where: l.short || l.name })),
    { key: 'acct', name: CV_ROLES.accountant.person, role: 'Accountant', where: 'All locations' },
  ] : [];
  /* Changes to who is in the group wait while the page is offline or its numbers failed to refresh, so nobody is removed or invited from a stale list. */
  const hold = useHold();
  const [team, setTeam] = React.useState(initial);
  const [err, setErr] = React.useState(null);
  const [inv, setInv] = React.useState({ role: 'gm', rooms: [], email: '' });
  const [link, setLink] = React.useState(null);
  const [edit, setEdit] = React.useState(null);
  const [loadErr, setLoadErr] = React.useState(null);
  const load = React.useCallback(() => { setLoadErr(null); return call('/api/team').then(setTeam).catch((e) => setLoadErr(e.message)); }, []);
  React.useEffect(() => { if (!initial) load(); }, [load, initial]);
  const canManage = team && can(team.role, 'group.manage');
  const run = (p) => hold ? Promise.resolve(null) : p().then((t) => { if (t.people) setTeam((x) => ({ ...x, ...t })); setErr(null); return t; }).catch((e) => { setErr(e.message); return null; });
  const invite = async (e) => {
    e.preventDefault();
    const r = await run(() => call('/api/team/invites', { role: inv.role, rooms: roomRole(inv.role) ? inv.rooms : null, email: inv.email.trim() || null }));
    if (r?.link) { setLink({ url: new URL(r.link, window.location.origin).toString(), to: inv.email.trim() || null, mailed: !!r.mail }); setInv({ role: 'gm', rooms: [], email: '' }); }
  };
  const roomName = (id) => CV_LOCS.find((l) => l.id === id)?.short || id;
  if (!team) return <section className="cv-card">{loadErr ? <Failed what="the people in this group" error={loadErr} kept="No one was added, changed or removed." onRetry={load} /> : <Waiting what="the people in this group" lines={3} />}</section>;
  return (
    <section className="cv-card" aria-labelledby="people-head">
      <div className="cv-card-head"><span className="cv-h4" id="people-head">People in this group</span><Pill icon="Users">{team.people.length}</Pill></div>
      <div className="cv-col" style={{ gap: 0 }}>
        {team.people.map((p) => (
          <div key={p.userId} className="cv-col" style={{ gap: 6, padding: '10px 0', borderTop: '1px solid var(--border)' }}>
            <div className="cv-row nowrap" style={{ gap: 10 }}>
              <span className="cv-col" style={{ gap: 2, flex: 1 }}>
                <span className="cv-small" style={{ fontWeight: 600 }}>{p.guest ? `You, viewing the sample as ${CV_ROLES.owner.person}` : p.name}{p.you && !p.guest ? ' (you)' : ''}</span>
                <span className="cv-xs cv-faint">{p.email || '—'}{roomRole(p.role) && p.rooms ? ` · ${p.rooms.map(roomName).join(', ')}` : ''}</span>
              </span>
              <Pill>{ROLE[p.role]}</Pill>
              {canManage && !p.you && <Button size="sm" variant="ghost" icon="Pencil" onClick={() => setEdit(edit?.userId === p.userId ? null : { userId: p.userId, role: p.role, rooms: p.rooms || [] })}>Change</Button>}
              {p.you && team.people.length > 1 && <Button size="sm" variant="ghost" disabled={!!hold} onClick={async () => { const r = await run(() => call(`/api/team/members/${p.userId}/remove`, {})); if (r?.left) leaveFor('/'); }}>Leave</Button>}
            </div>
            {edit?.userId === p.userId && (
              <div className="cv-row" style={{ gap: 8, paddingLeft: 4 }}>
                <select style={inputStyle} value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value })} aria-label="Role">
                  {Object.entries(ROLE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
                {roomRole(edit.role) && <RoomPicks value={edit.rooms} onChange={(rooms) => setEdit({ ...edit, rooms })} />}
                <Button size="sm" icon="Check" disabled={!!hold} onClick={async () => { if (await run(() => call(`/api/team/members/${p.userId}`, { role: edit.role, rooms: roomRole(edit.role) ? edit.rooms : null }))) { setEdit(null); cv.toast('Role saved.'); } }}>Save</Button>
                <Button size="sm" variant="ghost" icon="Trash2" disabled={!!hold} onClick={async () => { if (await run(() => call(`/api/team/members/${p.userId}/remove`, {}))) { setEdit(null); cv.toast('Removed from the group and signed out everywhere. Their login stays.'); } }}>Remove from group</Button>
                <Held reason={hold} />
              </div>
            )}
          </div>
        ))}
      </div>
      {sampleTeam.length > 0 && (
        <div className="cv-col" style={{ gap: 0 }} aria-label="The sample group’s team">
          {sampleTeam.map((p) => (
            <div key={p.key} className="cv-row nowrap" style={{ gap: 10, padding: '10px 0', borderTop: '1px solid var(--border)' }}>
              <span className="cv-col" style={{ gap: 2, flex: 1 }}>
                <span className="cv-small" style={{ fontWeight: 600 }}>{p.name}</span>
                <span className="cv-xs cv-faint">{p.where} · part of the sample</span>
              </span>
              <Pill>{p.role}</Pill>
            </div>
          ))}
        </div>
      )}
      {team.people.length === 1 && !sampleTeam.length && (
        <Empty title="No one else is in this group yet">{canManage ? 'Invite your GM, floor manager or accountant below. Each sees only what their role allows.' : 'An owner or admin can invite people here.'}</Empty>
      )}
      {canManage && (
        <>
          {team.invites.length > 0 && (
            <div className="cv-col" style={{ gap: 4 }}>
              <span className="cv-over">Open invites</span>
              {team.invites.map((i) => (
                <div key={i.id} className="cv-row nowrap" style={{ gap: 8 }}>
                  <span className="cv-small" style={{ flex: 1 }}>{ROLE[i.role]}{i.rooms ? ` · ${i.rooms.map(roomName).join(', ')}` : ''}{i.email ? ` · ${i.email}` : ''} <span className="cv-xs cv-faint">expires {new Date(i.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span></span>
                  <Button size="sm" variant="ghost" disabled={!!hold} onClick={() => run(() => call(`/api/team/invites/${i.id}/revoke`, {}))}>Revoke</Button>
                </div>
              ))}
            </div>
          )}
          <form className="cv-col" style={{ gap: 8, borderTop: '1px solid var(--border)', paddingTop: 12 }} onSubmit={invite}>
            <span className="cv-small" style={{ fontWeight: 600 }}>Invite someone</span>
            <span className="cv-row" style={{ gap: 8 }}>
              <select style={inputStyle} value={inv.role} onChange={(e) => setInv({ ...inv, role: e.target.value })} aria-label="Invite role">
                <option value="gm">GM (their locations only)</option><option value="floor">Floor manager (their locations)</option><option value="regional">Regional manager (their locations)</option><option value="accountant">Accountant (the books, every location)</option><option value="admin">Admin (every location)</option>{team.role === 'owner' && <option value="owner">Owner</option>}
              </select>
              <input style={{ ...inputStyle, flex: 1, minWidth: 180 }} type="email" placeholder={roomRole(inv.role) ? 'Email (optional: only they can use the link)' : 'Email (needed: only they can use the link)'} required={!roomRole(inv.role)} value={inv.email} onChange={(e) => setInv({ ...inv, email: e.target.value })} aria-label="Invite email" />
            </span>
            {roomRole(inv.role) && <RoomPicks value={inv.rooms} onChange={(rooms) => setInv({ ...inv, rooms })} />}
            <span><Button size="sm" icon="UserPlus" type="submit" disabled={!!hold || (roomRole(inv.role) && !inv.rooms.length) || (!roomRole(inv.role) && !inv.email.trim())}>Create invite link</Button></span>
            <Held reason={hold} />
          </form>
          {link && (
            <Callout tone="good" icon="Link">
              <span className="cv-col" style={{ gap: 6 }}>
                <span>{link.to && link.mailed ? `We’re emailing this link to ${link.to}. You can also send it yourself.` : link.to ? `Email isn’t set up for Coversight, so nothing was sent. Copy this link and send it to ${link.to} yourself.` : 'Send this link.'} It works once and expires in 14 days; it won’t be shown again.{link.to ? ` Only ${link.to} can use it.` : ''}</span>
                <span className="cv-row nowrap" style={{ gap: 6 }}>
                  <input readOnly style={{ ...inputStyle, flex: 1 }} value={link.url} aria-label="Invite link" onFocus={(e) => e.target.select()} />
                  <Button size="sm" variant="secondary" icon="Copy" onClick={() => { try { navigator.clipboard.writeText(link.url); cv.toast('Link copied.'); } catch { /* select it instead */ } }}>Copy</Button>
                </span>
              </span>
            </Callout>
          )}
        </>
      )}
      {err && <Failed save what="that change" error={err} kept="Nothing changed. What you typed is still here." />}
    </section>
  );
}

function CvTeam() {
  const eng = useEngine();
  return (
    <div className="cv-page">
      {/* Short on purpose (simulated user test #91): what each role sees is said where it is chosen, in the invite list. */}
      <PageHead over="Team & groups" q="Who can see what?" sub="Invite people and choose what each one sees." />
      {eng.mode !== 'server' ? (
        <>
          <section className="cv-card" aria-labelledby="sample-people">
            <div className="cv-card-head"><span className="cv-h4" id="sample-people">People in this group</span><Pill icon="FlaskConical">Sample</Pill></div>
            <div className="cv-col" style={{ gap: 0 }}>
              {Object.values(CV_ROLES).map((r, i) => (
                <div key={r.label} className="cv-row" style={{ justifyContent: 'space-between', padding: '12px 0', borderTop: i ? '1px solid var(--border)' : 0 }}>
                  <span style={{ fontWeight: 600 }}>{r.person}</span>
                  <span className="cv-small cv-muted">{r.sub}</span>
                </div>
              ))}
            </div>
          </section>
          <Callout icon="Info">These are the sample group’s people. Accounts and invites need the server; this preview is running in your browser only.</Callout>
        </>
      ) : (
        <div className="cv-grid g2" style={{ alignItems: 'start' }}>
          <People />
          <Groups />
        </div>
      )}
    </div>
  );
}

export { CvTeam, People as TeamPeople, Groups as TeamGroups };
