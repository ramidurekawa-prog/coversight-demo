'use client';

import * as React from 'react';

import { authClient } from '../../../lib/client/auth';
import { CodeInput } from '../../auth/CodeInput';
import { TwoStepSetup } from '../../auth/TwoStepSetup';
import { engine, useEngine } from '../../engine';
import { Button, Icon } from '../../kit';
import { Callout, PageHead, Pill, useCv } from '../core';
import { can, ROLE_LABEL } from '../../../lib/auth/roles.js';
import { STEP_UP_EVENTS } from '../../../lib/auth/step-up.js';
import { Failed, Held, Waiting, useHold } from '../states';
import { groupFetch } from '../../../lib/client/backend.js';

/* Sign-in security (a Settings tab). Left: your own sign-in, two-step,
 * passkeys and the devices signed in as you. Right, for owners and admins:
 * the group's rules, its company sign-in, who meets the rules, and the
 * security log. Every rule is the server's (server/security.ts, server/auth.ts);
 * this page only asks. */

const ROLE = ROLE_LABEL;
const METHOD = { password: 'Password', code: 'Email code', google: 'Google', passkey: 'Passkey', sso: 'Company sign-in', sample: 'Sample', authenticator: 'Authenticator app', 'backup-code': 'Backup code', oidc: 'OpenID Connect', saml: 'SAML' };
const EVENT = {
  'sign-in': 'Signed in', 'sign-in.failed': 'Sign-in failed', 'sign-out': 'Signed out', 'sessions.revoked': 'Signed out everywhere', 'session.revoked': 'Signed a device out',
  'code.sent': 'Sign-in code sent', 'code.held': 'Sign-in code held back', 'recovery.sent': 'Password reset sent', 'recovery.held': 'Password reset held back', 'password.reset': 'Password changed',
  'email.verified': 'Email confirmed', 'google.linked': 'Google linked', 'shared.ended': 'Shared device signed out', 'invite.refused': 'Invite refused',
  'two-step.on': 'Two-step turned on', 'two-step.off': 'Two-step turned off', 'two-step.passed': 'Second step passed', 'two-step.failed': 'Second step failed', 'backup-codes.new': 'New backup codes made',
  'passkey.added': 'Passkey added', 'passkey.removed': 'Passkey removed', 'sso.added': 'Company sign-in added', 'sso.verified': 'Company domain proved', 'sso.removed': 'Company sign-in removed',
  'sso.joined': 'Joined through company sign-in', 'policy.changed': 'Sign-in rules changed', 'session.policy-ended': 'Session ended by group rule',
  'two-step.reset': 'Two-step reset by an owner', 'scim.on': 'Automatic adding and removing turned on', 'scim.off': 'Automatic adding and removing turned off',
  'scim.added': 'Added by your identity provider', 'scim.removed': 'Removed by your identity provider', 'scim.refused': 'Identity provider refused: owners are managed here',
  // Confirms and the sensitive changes they let through (lib/auth/step-up.js).
  ...STEP_UP_EVENTS,
};
const BAD = new Set(['sign-in.failed', 'two-step.failed', 'recovery.held', 'code.held', 'invite.refused', 'scim.refused', 'identity.failed']);
const HOURS = { 8: '8 hours', 12: '12 hours', 24: '1 day', 168: '7 days', 720: '30 days' };
const field = { height: 40, padding: '0 12px', borderRadius: 'var(--r-ctl)', border: '1px solid var(--border-strong)', background: 'var(--surface)', color: 'var(--fg-1)', font: 'inherit', fontSize: 'var(--text-sm)', minWidth: 0 };
const row = { gap: 12, padding: '12px 0', borderTop: '1px solid var(--border)' };

const when = (t) => {
  if (!t) return 'Never';
  const d = new Date(t), mins = Math.round((Date.now() - d.getTime()) / 60e3);
  if (mins < 2) return 'Just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)} h ago`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};
const stamp = (t) => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

async function call(path, body, method) {
  const res = await groupFetch(path, { method: method || (body === undefined ? 'GET' : 'POST'), credentials: 'same-origin', headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

const Skel = ({ what = 'this' }) => <Waiting what={what} lines={2} />;
const Card = ({ id, title, right, children }) => (
  <section className="cv-card" aria-labelledby={id}>
    <div className="cv-card-head"><span className="cv-h4" id={id}>{title}</span>{right}</div>
    {children}
  </section>
);

/* "Confirm it's you": the server wants a recent sign-in before a change to how you sign in. With two-step on,
   the code from the app does it here; otherwise sign in again and come back. */
function Confirm({ twoStep, onOk, onCancel }) {
  const [code, setCode] = React.useState('');
  const [err, setErr] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const check = async (v = code) => {
    if (v.length !== 6 || busy) return;
    setBusy(true); setErr(null);
    const r = await authClient.twoFactor.verifyTotp({ code: v });
    setBusy(false);
    if (r.error) { setCode(''); setErr('That code didn’t match. Type the newest one.'); return; }
    onOk();
  };
  return (
    <Callout icon="Lock">
      <span className="cv-col" style={{ gap: 8 }}>
        <strong>Confirm it’s you</strong>
        {twoStep ? (
          <>
            <span>Type the 6-digit code from your authenticator app to make this change.</span>
            <span style={{ maxWidth: 320 }}><CodeInput id="cv-confirm-code" value={code} onChange={setCode} onComplete={check} invalid={!!err} disabled={busy} /></span>
            {err && <span className="cv-xs" role="alert" style={{ color: 'var(--error-600)' }}>{err}</span>}
            <span><Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button></span>
          </>
        ) : (
          <>
            <span>It has been more than 30 minutes since you signed in. Sign in again, then make this change.</span>
            <span className="cv-row" style={{ gap: 8 }}>
              <Button size="sm" variant="secondary" icon="LogOut" onClick={async () => { try { await authClient.signOut(); } catch { /* either way */ } window.location.assign('/login/?next=%2Fsecurity%2F'); }}>Sign in again</Button>
              <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
            </span>
          </>
        )}
      </span>
    </Callout>
  );
}

/* ------------------------------------------------------------ your sign-in */

function Mine({ me, reload }) {
  const cv = useCv();
  const [setup, setSetup] = React.useState(false);
  const [off, setOff] = React.useState(null);
  const [codes, setCodes] = React.useState(null);
  const [err, setErr] = React.useState(null);
  const [busy, setBusy] = React.useState(null);
  const [confirm, setConfirm] = React.useState(null);
  const [keyName, setKeyName] = React.useState('');
  const canKey = typeof window !== 'undefined' && !!window.PublicKeyCredential;

  /* Run a change; if the server wants a fresh sign-in first, ask, then run it again. */
  const guarded = async (name, fn) => {
    setErr(null); setBusy(name);
    const r = await fn();
    setBusy(null);
    if (r?.error?.code === 'CONFIRM_IDENTITY') { setConfirm({ retry: () => guarded(name, fn) }); return null; }
    if (r?.error) { setErr(r.error.code === 'INVALID_PASSWORD' ? 'That password isn’t right.' : r.error.code === 'TWO_STEP_REQUIRED_BY_GROUP' ? 'Your restaurant group requires two-step sign-in, so it stays on.' : r.error.code === 'ERROR_CEREMONY_ABORTED' || r.error.code === 'REGISTRATION_CANCELLED' ? 'Passkey setup was cancelled.' : r.error.message || 'That didn’t work. Try again.'); return null; }
    return r ?? {};
  };

  const turnOff = async (e) => {
    e.preventDefault();
    const r = await guarded('off', () => authClient.twoFactor.disable(me.hasPassword ? { password: off.password } : {}));
    if (r) { setOff(null); cv.toast('Two-step sign-in is off.'); reload(); }
  };
  const newCodes = async () => {
    const r = await guarded('codes', () => authClient.twoFactor.generateBackupCodes(me.hasPassword && off?.password ? { password: off.password } : {}));
    if (r?.data?.backupCodes) setCodes(r.data.backupCodes);
  };
  const addKey = async (e) => {
    e.preventDefault();
    const r = await guarded('key', () => authClient.passkey.addPasskey({ name: keyName.trim() || undefined }));
    if (r) { setKeyName(''); cv.toast('Passkey added.'); reload(); }
  };
  const removeKey = async (id) => { const r = await guarded(`rm-${id}`, () => authClient.passkey.deletePasskey({ id })); if (r) reload(); };
  const signOutDevice = async (id) => { setBusy(`dev-${id}`); try { await call('/api/account/security', { id }); reload(); } catch (x) { setErr(x.message); } setBusy(null); };
  const others = me.devices.filter((d) => !d.current);
  const signOutOthers = async () => { const r = await guarded('others', () => authClient.revokeOtherSessions()); if (r) { cv.toast('Signed out everywhere else.'); reload(); } };

  return (
    <div className="cv-col" style={{ gap: 16 }}>
      {confirm && <Confirm twoStep={me.twoStep} onCancel={() => setConfirm(null)} onOk={() => { const again = confirm.retry; setConfirm(null); again(); }} />}
      {err && <Callout tone="warn" icon="CircleX">{err}</Callout>}

      <Card id="sec-two" title="Two-step sign-in" right={<span className="cv-row nowrap" style={{ gap: 6 }}>{me.required && <Pill icon="Building2">Required by your group</Pill>}<Pill tone={me.twoStep ? 'good' : 'neutral'} icon={me.twoStep ? 'ShieldCheck' : 'Lock'}>{me.twoStep ? 'On' : 'Off'}</Pill></span>}>
        {me.twoStep ? (
          <div className="cv-col" style={{ gap: 12 }}>
            <span className="cv-small cv-muted">After your code or password, Coversight asks for a 6-digit code from the authenticator app on your phone.</span>
            {codes ? (
              <Callout tone="good" icon="KeyRound">
                <span className="cv-col" style={{ gap: 8 }}>
                  <strong>Your new backup codes. The old ones no longer work.</strong>
                  <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600, columns: 2, maxWidth: 320 }}>{codes.map((c) => <span key={c} style={{ display: 'block' }}>{c}</span>)}</span>
                  <span className="cv-row" style={{ gap: 8 }}>
                    <Button size="sm" variant="secondary" icon="Copy" onClick={() => { try { navigator.clipboard.writeText(codes.join('\n')); cv.toast('Codes copied.'); } catch { /* select them instead */ } }}>Copy</Button>
                    <Button size="sm" variant="ghost" onClick={() => setCodes(null)}>I saved them</Button>
                  </span>
                </span>
              </Callout>
            ) : off ? (
              <form className="cv-col" style={{ gap: 8 }} onSubmit={turnOff}>
                {me.hasPassword && <input style={{ ...field, maxWidth: 320 }} type="password" autoComplete="current-password" placeholder="Your password" aria-label="Your password" value={off.password} onChange={(e) => setOff({ password: e.target.value })} required />}
                <span className="cv-row" style={{ gap: 8 }}>
                  <Button size="sm" variant="secondary" type="submit" disabled={!!busy}>{busy === 'off' ? 'Turning off…' : 'Turn off two-step'}</Button>
                  <Button size="sm" variant="secondary" icon="KeyRound" onClick={newCodes} disabled={!!busy || (me.hasPassword && !off.password)}>Make new backup codes</Button>
                  <Button size="sm" variant="ghost" onClick={() => setOff(null)}>Cancel</Button>
                </span>
              </form>
            ) : (
              <span><Button size="sm" variant="secondary" icon="Settings" onClick={() => { setErr(null); setOff({ password: '' }); }}>Manage</Button></span>
            )}
          </div>
        ) : setup ? (
          <TwoStepSetup idPrefix="cv-sec-2s" onCancel={() => setSetup(false)} onDone={() => { setSetup(false); cv.toast('Two-step sign-in is on.'); reload(); }} onConfirm={async () => { try { await authClient.signOut(); } catch { /* either way */ } window.location.assign('/login/?next=%2Fsecurity%2F'); }} />
        ) : (
          <div className="cv-col" style={{ gap: 12 }}>
            <span className="cv-small cv-muted">Someone who gets your email or password still can’t get in. Takes about a minute with any authenticator app.</span>
            <span><Button icon="ShieldCheck" onClick={() => setSetup(true)}>Turn on two-step sign-in</Button></span>
          </div>
        )}
      </Card>

      <Card id="sec-keys" title="Passkeys" right={<Pill tone={me.passkeys.length ? 'good' : 'neutral'} icon="Fingerprint">{me.passkeys.length || 'None'}</Pill>}>
        <span className="cv-small cv-muted">Sign in with your fingerprint, face or device PIN. Nothing to type, and nothing a fake site can steal.</span>
        {me.passkeys.map((k) => (
          <div key={k.id} className="cv-row nowrap" style={row}>
            <Icon name="Fingerprint" size={18} />
            <span className="cv-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
              <span className="cv-small" style={{ fontWeight: 600 }}>{k.name}</span>
              <span className="cv-xs cv-faint">Added {k.createdAt ? stamp(k.createdAt) : 'earlier'}{k.synced ? ' · synced across your devices' : ' · this device only'}</span>
            </span>
            <Button size="sm" variant="ghost" icon="Trash2" disabled={!!busy} onClick={() => removeKey(k.id)} aria-label={`Remove passkey ${k.name}`}>Remove</Button>
          </div>
        ))}
        {canKey ? (
          <form className="cv-row" style={{ gap: 8 }} onSubmit={addKey}>
            <input style={{ ...field, flex: 1, minWidth: 160 }} placeholder="Name it, like “Office laptop”" aria-label="Passkey name" maxLength={60} value={keyName} onChange={(e) => setKeyName(e.target.value)} />
            <Button size="sm" variant="secondary" icon="Plus" type="submit" disabled={!!busy}>{busy === 'key' ? 'Waiting for your device…' : 'Add a passkey'}</Button>
          </form>
        ) : <span className="cv-xs cv-faint">This browser can’t make passkeys.</span>}
      </Card>

      <Card id="sec-dev" title="Where you’re signed in" right={<Pill icon="Monitor">{me.devices.length}</Pill>}>
        {me.devices.map((d) => (
          <div key={d.id} className="cv-row nowrap" style={row}>
            <Icon name={/iPhone|Android/.test(d.device) ? 'Smartphone' : /iPad/.test(d.device) ? 'Smartphone' : 'Laptop'} size={18} />
            <span className="cv-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
              <span className="cv-small" style={{ fontWeight: 600 }}>{d.device}</span>
              <span className="cv-xs cv-faint">{d.method ? `${METHOD[d.method] || d.method} · ` : ''}Active {when(d.lastSeen).toLowerCase()} · signed in {stamp(d.signedIn)}</span>
            </span>
            {d.current ? <Pill tone="good" icon="Check">This device</Pill> : <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => signOutDevice(d.id)}>Sign out</Button>}
          </div>
        ))}
        {others.length > 0 && <span><Button size="sm" variant="ghost" icon="LogOut" disabled={!!busy} onClick={signOutOthers}>Sign out everywhere else</Button></span>}
        <details>
          <summary className="cv-small" style={{ cursor: 'pointer', fontWeight: 600, minHeight: 32 }}>Recent activity on your account</summary>
          <div className="cv-col" style={{ gap: 0, marginTop: 8 }}>
            {me.events.length === 0 && <span className="cv-xs cv-faint">Nothing yet.</span>}
            {me.events.map((e) => (
              <div key={e.id} className="cv-row nowrap" style={{ gap: 8, padding: '6px 0', borderTop: '1px solid var(--border)' }}>
                <Icon name={BAD.has(e.action) ? 'CircleAlert' : 'Check'} size={14} color={BAD.has(e.action) ? 'var(--error-600)' : 'var(--fg-3)'} />
                <span className="cv-xs" style={{ flex: 1 }}>{EVENT[e.action] || e.action}{e.method ? ` · ${METHOD[e.method] || e.method}` : ''}{e.device ? ` · ${e.device}` : ''}</span>
                <span className="cv-xs cv-faint">{stamp(e.at)}</span>
              </div>
            ))}
          </div>
        </details>
      </Card>
    </div>
  );
}

/* ----------------------------------------------------------- the group */

/* A value to paste somewhere else: select-on-focus and a copy button. */
function Copyable({ label, value }) {
  const cv = useCv();
  const copy = () => { try { navigator.clipboard.writeText(value); cv.toast('Copied.'); } catch { /* select it instead */ } };
  return (
    <label className="cv-col" style={{ gap: 4 }}>
      <span className="cv-xs" style={{ fontWeight: 600 }}>{label}</span>
      <span className="cv-row nowrap" style={{ gap: 6 }}>
        <input readOnly style={{ ...field, flex: 1 }} value={value} onFocus={(e) => e.target.select()} />
        <Button size="sm" variant="secondary" icon="Copy" onClick={copy} aria-label={`Copy ${label}`} />
      </span>
    </label>
  );
}

function CompanySignIn({ org, reload }) {
  const cv = useCv();
  const [form, setForm] = React.useState(null);
  const [details, setDetails] = React.useState({});
  const [busy, setBusy] = React.useState(null);
  const [err, setErr] = React.useState(null);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const run = async (name, body) => {
    setBusy(name); setErr(null);
    try { const r = await call('/api/org/sso', body); setBusy(null); return r; } catch (x) { setErr(x.message); setBusy(null); return null; }
  };
  React.useEffect(() => {
    if (!org.canEdit) return;
    for (const p of org.providers) if (!details[p.providerId]) call('/api/org/sso', { action: 'details', providerId: p.providerId }).then((d) => setDetails((x) => ({ ...x, [p.providerId]: d }))).catch(() => {});
  }, [org.providers, org.canEdit]); // eslint-disable-line react-hooks/exhaustive-deps
  const add = async (e) => {
    e.preventDefault();
    const r = await run('add', { action: 'add', ...form });
    if (r) { setDetails((x) => ({ ...x, [r.providerId]: r })); setForm(null); reload(); }
  };
  const verify = async (providerId) => {
    const r = await run(`v-${providerId}`, { action: 'verify', providerId });
    if (r) { setDetails((x) => ({ ...x, [providerId]: r })); cv.toast('Domain proved. Company sign-in is live.'); reload(); }
  };
  const remove = async (providerId) => { if (await run(`r-${providerId}`, { action: 'remove', providerId })) reload(); };
  return (
    <Card id="sec-sso" title="Company sign-in" right={<Pill tone={org.providers.some((p) => p.verified) ? 'good' : 'neutral'} icon="Building2">{org.providers.some((p) => p.verified) ? 'Live' : org.providers.length ? 'Waiting on DNS' : 'Not set up'}</Pill>}>
      <span className="cv-small cv-muted">Let everyone at your company email domain sign in with the accounts you already manage (Okta, Microsoft Entra, Google Workspace and others). When someone leaves and you close their work account, they lose Coversight too.</span>
      {org.providers.map((p) => {
        const d = details[p.providerId];
        return (
          <div key={p.providerId} className="cv-col" style={{ ...row, gap: 8 }}>
            <div className="cv-row nowrap" style={{ gap: 8 }}>
              <span className="cv-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
                <span className="cv-small" style={{ fontWeight: 600 }}>{p.domain}</span>
                <span className="cv-xs cv-faint" style={{ overflowWrap: 'anywhere' }}>{METHOD[p.kind]} · {p.issuer}</span>
              </span>
              <Pill tone={p.verified ? 'good' : 'warn'} icon={p.verified ? 'Check' : 'Clock'}>{p.verified ? 'Domain proved' : 'Prove your domain'}</Pill>
            </div>
            {org.canEdit && d && (
              <div className="cv-col" style={{ gap: 8 }}>
                <Copyable label={p.kind === 'saml' ? '1. Paste into your identity provider as the ACS (reply) URL' : '1. Paste into your identity provider as the redirect URI'} value={d.callback} />
                {d.metadata && <Copyable label="Service provider metadata URL" value={d.metadata} />}
                {d.logout && <Copyable label="Single logout URL (optional, HTTP-POST): signing out at your provider signs them out here" value={d.logout} />}
                {d.record && (
                  <>
                    <span className="cv-xs" style={{ fontWeight: 600 }}>2. Add this TXT record where you manage DNS for {p.domain}</span>
                    <Copyable label="Name" value={d.record.name} />
                    <Copyable label="Value" value={d.record.value} />
                    <span className="cv-xs cv-faint">It proves the domain is yours. Until it is found, nobody is signed in through this provider.</span>
                  </>
                )}
              </div>
            )}
            {org.canEdit && (
              <span className="cv-row" style={{ gap: 8 }}>
                {!p.verified && <Button size="sm" variant="secondary" icon="RefreshCw" disabled={!!busy} onClick={() => verify(p.providerId)}>{busy === `v-${p.providerId}` ? 'Checking DNS…' : 'Check the record now'}</Button>}
                <Button size="sm" variant="ghost" icon="Trash2" disabled={!!busy} onClick={() => remove(p.providerId)}>Remove</Button>
              </span>
            )}
          </div>
        );
      })}
      {org.canEdit && !form && <span><Button size="sm" variant="secondary" icon="Plus" onClick={() => { setErr(null); setForm({ kind: 'oidc', domain: '', issuer: '', clientId: '', clientSecret: '', entryPoint: '', cert: '' }); }}>{org.providers.length ? 'Add another domain' : 'Set up company sign-in'}</Button></span>}
      {org.canEdit && form && (
        <form className="cv-col" style={{ gap: 8, borderTop: '1px solid var(--border)', paddingTop: 12 }} onSubmit={add}>
          <span className="cv-row" style={{ gap: 8 }}>
            <select style={field} value={form.kind} onChange={(e) => set('kind', e.target.value)} aria-label="Kind of identity provider">
              <option value="oidc">OpenID Connect (most providers)</option><option value="saml">SAML 2.0</option>
            </select>
            <input style={{ ...field, flex: 1, minWidth: 160 }} placeholder="Your email domain, like yourgroup.com" aria-label="Email domain" value={form.domain} onChange={(e) => set('domain', e.target.value)} required />
          </span>
          {form.kind === 'oidc' ? (
            <>
              <input style={field} type="url" placeholder="Issuer URL, like https://yourgroup.okta.com" aria-label="Issuer URL" value={form.issuer} onChange={(e) => set('issuer', e.target.value)} required />
              <input style={field} placeholder="Client ID" aria-label="Client ID" value={form.clientId} onChange={(e) => set('clientId', e.target.value)} required autoComplete="off" />
              <input style={field} type="password" placeholder="Client secret" aria-label="Client secret" value={form.clientSecret} onChange={(e) => set('clientSecret', e.target.value)} required autoComplete="off" />
            </>
          ) : (
            <>
              <input style={field} placeholder="Identity provider entity ID (issuer)" aria-label="Identity provider entity ID" value={form.issuer} onChange={(e) => set('issuer', e.target.value)} required />
              <input style={field} type="url" placeholder="Sign-in URL (SSO URL)" aria-label="Sign-in URL" value={form.entryPoint} onChange={(e) => set('entryPoint', e.target.value)} required />
              <input style={field} type="url" placeholder="Sign-out URL (optional)" aria-label="Sign-out URL, optional" value={form.logoutUrl || ''} onChange={(e) => set('logoutUrl', e.target.value)} />
              <textarea style={{ ...field, height: 96, padding: 12, fontSize: 'var(--text-xs)' }} placeholder="Signing certificate (X.509, starts with -----BEGIN CERTIFICATE-----)" aria-label="Signing certificate" value={form.cert} onChange={(e) => set('cert', e.target.value)} required />
            </>
          )}
          <span className="cv-xs cv-faint">The secret is stored encrypted and is never shown again.</span>
          <span className="cv-row" style={{ gap: 8 }}>
            <Button size="sm" variant="secondary" icon="Check" type="submit" disabled={!!busy}>{busy === 'add' ? 'Checking your provider…' : 'Save and get the DNS record'}</Button>
            <Button size="sm" variant="ghost" onClick={() => setForm(null)}>Cancel</Button>
          </span>
        </form>
      )}
      {err && <Callout tone="warn" icon="CircleX">{err}</Callout>}
    </Card>
  );
}

/* Automatic adding and removing of people from the identity provider (SCIM). Owners only. */
function AutoPeople({ live }) {
  const cv = useCv();
  const [st, setSt] = React.useState(null);
  const [secret, setSecret] = React.useState(null);
  const [busy, setBusy] = React.useState(null);
  const [err, setErr] = React.useState(null);
  const [sure, setSure] = React.useState(false);
  const [loadErr, setLoadErr] = React.useState(null);
  const loadScim = React.useCallback(() => { setLoadErr(null); call('/api/org/scim').then(setSt).catch((x) => setLoadErr(x.message)); }, []);
  React.useEffect(() => { loadScim(); }, [live, loadScim]);
  const run = async (action) => {
    setBusy(action); setErr(null);
    try {
      const r = await call('/api/org/scim', { action });
      setSt(r); setSecret(r.token || null); setSure(false);
      if (action === 'off') cv.toast('Turned off. The old secret no longer works.');
    } catch (x) { setErr(x.message); }
    setBusy(null);
  };
  return (
    <Card id="sec-scim" title="Add and remove people automatically" right={st ? <Pill tone={st.on ? 'good' : 'neutral'} icon="RefreshCw">{st.on ? 'On' : 'Off'}</Pill> : null}>
      <span className="cv-small cv-muted">Your identity provider adds people to this group when they start and removes them the moment their work account is closed. Nobody has to remember.</span>
      {!st ? (loadErr ? <Failed what="automatic sign-up" error={loadErr} kept="Nothing was turned on or off." onRetry={loadScim} /> : <Skel what="automatic sign-up" />) : !st.ready ? (
        <span className="cv-xs cv-faint">Set up company sign-in and prove your domain first. Only people at a proved domain can be added.</span>
      ) : (
        <>
          {st.on && <span className="cv-small"><strong>{st.managed}</strong> {st.managed === 1 ? 'person is' : 'people are'} managed by your provider.</span>}
          {(st.on || secret) && <Copyable label="1. SCIM address (base URL) for your identity provider" value={st.endpoint} />}
          {secret && (
            <>
              <Copyable label="2. Secret (bearer token)" value={secret} />
              <Callout tone="warn" icon="KeyRound">Copy the secret now. It is shown once and can’t be shown again; you can replace it any time.</Callout>
            </>
          )}
          <span className="cv-xs cv-faint">People join as floor managers, or as GMs if that is what you picked for colleagues with no invite. Owners are never removed by the provider, so a mistake there can’t lock you out.</span>
          <span className="cv-row" style={{ gap: 8 }}>
            {!st.on && <Button size="sm" variant="secondary" icon="KeyRound" disabled={!!busy} onClick={() => run('new-secret')}>{busy === 'new-secret' ? 'Making…' : 'Turn on and make a secret'}</Button>}
            {st.on && !sure && <Button size="sm" variant="secondary" icon="RefreshCw" disabled={!!busy} onClick={() => run('new-secret')}>{busy === 'new-secret' ? 'Making…' : 'Replace the secret'}</Button>}
            {st.on && !sure && <Button size="sm" variant="ghost" icon="CircleX" disabled={!!busy} onClick={() => setSure(true)}>Turn off</Button>}
            {st.on && sure && <Button size="sm" variant="secondary" icon="CircleX" disabled={!!busy} onClick={() => run('off')}>{busy === 'off' ? 'Turning off…' : 'Yes, turn it off'}</Button>}
            {st.on && sure && <Button size="sm" variant="ghost" onClick={() => setSure(false)}>Keep it on</Button>}
          </span>
        </>
      )}
      {err && <Callout tone="warn" icon="CircleX">{err}</Callout>}
    </Card>
  );
}

function Group({ org, me, reload }) {
  const cv = useCv();
  /* The group's rules are not changed from a page that is offline or whose last refresh failed. */
  const hold = useHold();
  const [draft, setDraft] = React.useState(org.policy);
  const [err, setErr] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { setDraft(org.policy); }, [org.policy]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(org.policy);
  const live = org.providers.some((p) => p.verified);
  const save = async () => {
    if (hold) return;
    setBusy(true); setErr(null);
    try { await call('/api/org/security', draft, 'PUT'); cv.toast('Sign-in rules saved.'); reload(); } catch (x) { setErr(x.message); }
    setBusy(false);
  };
  const Choice = ({ name, value, current, onPick, title, sub, disabled }) => (
    <label className="cv-row nowrap" style={{ gap: 10, alignItems: 'flex-start', minHeight: 44, cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.6 : 1 }}>
      <input type="radio" name={name} checked={current === value} disabled={disabled} onChange={() => onPick(value)} style={{ width: 18, height: 18, marginTop: 2, accentColor: 'var(--accent)' }} />
      <span className="cv-col" style={{ gap: 2 }}><span className="cv-small" style={{ fontWeight: 600 }}>{title}</span>{sub && <span className="cv-xs cv-faint">{sub}</span>}</span>
    </label>
  );
  const ro = !org.canEdit;
  return (
    <div className="cv-col" style={{ gap: 16 }}>
      <Card id="sec-rules" title="Your group’s sign-in rules" right={ro ? <Pill icon="Lock">Owners change these</Pill> : null}>
        <fieldset className="cv-col" style={{ gap: 4, border: 0, padding: 0, margin: 0 }}>
          <legend className="cv-small" style={{ fontWeight: 700, padding: 0, marginBottom: 4 }}>Who must use two-step sign-in?</legend>
          <Choice name="two" value="off" current={draft.twoStep} disabled={ro} onPick={(v) => setDraft({ ...draft, twoStep: v })} title="It’s each person’s choice" />
          <Choice name="two" value="admins" current={draft.twoStep} disabled={ro} onPick={(v) => setDraft({ ...draft, twoStep: v })} title="Owners and admins" sub="The people who see billing and change settings." />
          <Choice name="two" value="everyone" current={draft.twoStep} disabled={ro} onPick={(v) => setDraft({ ...draft, twoStep: v })} title="Everyone" sub="A passkey or your company sign-in counts." />
        </fieldset>
        <label className="cv-row" style={{ gap: 8, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
          <span className="cv-small" style={{ fontWeight: 700, flex: 1, minWidth: 180 }}>Sign people out after</span>
          <select style={field} value={draft.sessionHours} disabled={ro} onChange={(e) => setDraft({ ...draft, sessionHours: Number(e.target.value) })}>
            {org.sessionHours.map((h) => <option key={h} value={h}>{HOURS[h]}</option>)}
          </select>
        </label>
        <fieldset className="cv-col" style={{ gap: 4, border: 0, padding: '12px 0 0', margin: 0, borderTop: '1px solid var(--border)' }}>
          <legend className="cv-small" style={{ fontWeight: 700, padding: 0, marginBottom: 4, float: 'left', width: '100%' }}>Company sign-in</legend>
          <label className="cv-row nowrap" style={{ gap: 10, alignItems: 'flex-start', minHeight: 44, opacity: ro || !live ? 0.6 : 1 }}>
            <input type="checkbox" checked={draft.ssoOnly} disabled={ro || !live} onChange={(e) => setDraft({ ...draft, ssoOnly: e.target.checked })} style={{ width: 18, height: 18, marginTop: 2, accentColor: 'var(--accent)' }} />
            <span className="cv-col" style={{ gap: 2 }}><span className="cv-small" style={{ fontWeight: 600 }}>Make it the only way in</span><span className="cv-xs cv-faint">{live ? 'Owners keep a code or password, so a problem at your provider can’t lock the group out.' : 'Set up company sign-in and prove your domain first.'}</span></span>
          </label>
          <label className="cv-row" style={{ gap: 8, opacity: ro || !live ? 0.6 : 1 }}>
            <span className="cv-small" style={{ flex: 1, minWidth: 180 }}>A colleague signs in with no invite</span>
            <select style={field} value={draft.ssoJoin} disabled={ro || !live} onChange={(e) => setDraft({ ...draft, ssoJoin: e.target.value })}>
              <option value="invite">Waits for an invite</option><option value="floor">Joins as a floor manager</option><option value="gm">Joins as a GM</option>
            </select>
          </label>
        </fieldset>
        {err && <Failed save what="the sign-in rules" error={err} kept="The rules already in effect still apply. Your edits are still here." onRetry={save} busy={busy} />}
        {!ro && dirty && (
          <span className="cv-row" style={{ gap: 8 }}>
            <Button variant={me.twoStep ? 'primary' : 'secondary'} icon="Check" disabled={busy || !!hold} onClick={save}>{busy ? 'Saving…' : 'Save rules'}</Button>
            <Button variant="ghost" onClick={() => { setDraft(org.policy); setErr(null); }}>Undo</Button>
          </span>
        )}
        {!ro && dirty && <Held reason={hold} />}
      </Card>

      <CompanySignIn org={org} reload={reload} />
      {org.canEdit && <AutoPeople live={live} />}

    </div>
  );
}

/* Who meets the rules, and the log: wide tables, so they sit under the two columns. */
function GroupPeople({ org, reload }) {
  const cv = useCv();
  const hold = useHold();
  const [log, setLog] = React.useState(null);
  const [logState, setLogState] = React.useState(/** @type {null | 'loading' | { error: string }} */ (null));
  const [err, setErr] = React.useState(null);
  const [asking, setAsking] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const showLog = () => {
    setLogState('loading');
    call('/api/org/security?log=1').then((r) => { setLog(r.events); setLogState(null); }).catch((x) => setLogState({ error: x.message }));
  };
  const reset = async (p) => {
    if (hold) return;
    setBusy(true); setErr(null);
    try { await call('/api/org/security', { action: 'reset-two-step', userId: p.userId }); cv.toast(`${p.name} was signed out and can set up two-step again.`); setAsking(null); reload(); } catch (x) { setErr(x.message); }
    setBusy(false);
  };
  const short = org.people.filter((p) => p.must && !p.twoStep && !p.passkeys && !p.company);
  return (
    <div className="cv-col" style={{ gap: 16 }}>
      <Card id="sec-people" title="How your people sign in" right={short.length ? <Pill tone="warn" icon="CircleAlert">{short.length} to set up</Pill> : <Pill tone="good" icon="Check">All set</Pill>}>
        <div className="cv-tablewrap" tabIndex={0} role="region" aria-label="How your people sign in">
          <table className="cv-table">
            <thead><tr><th>Person</th><th>Role</th><th>Second step</th><th>Last sign-in</th>{org.canEdit && <th><span className="sr-only">Lost phone</span></th>}</tr></thead>
            <tbody>
              {org.people.map((p) => {
                const has = [p.twoStep && 'Authenticator', p.passkeys > 0 && `Passkey${p.passkeys > 1 ? 's' : ''}`, p.company && 'Company sign-in'].filter(Boolean);
                return (
                  <tr key={p.userId}>
                    <td style={{ fontWeight: 600 }}>{p.name}{p.you ? ' (you)' : ''}</td>
                    <td>{ROLE[p.role]}</td>
                    <td>{has.length ? <Pill tone="good" icon="ShieldCheck">{has.join(' + ')}</Pill> : <Pill tone={p.must ? 'warn' : 'neutral'} icon={p.must ? 'CircleAlert' : 'Lock'}>{p.must ? 'Needed at next sign-in' : 'None'}</Pill>}</td>
                    <td className="cv-muted">{when(p.lastSignIn)}</td>
                    {org.canEdit && (
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {p.twoStep && !p.you && (asking === p.userId ? (
                          <span className="cv-row nowrap" style={{ gap: 6, justifyContent: 'flex-end' }}>
                            <Button size="sm" variant="secondary" icon="Check" disabled={busy || !!hold} onClick={() => reset(p)}>{busy ? 'Resetting…' : 'Reset and sign them out'}</Button>
                            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAsking(null)}>Cancel</Button>
                          </span>
                        ) : <Button size="sm" variant="ghost" icon="KeyRound" onClick={() => { setErr(null); setAsking(p.userId); }} aria-label={`Lost phone: reset two-step for ${p.name}`}>Lost phone?</Button>)}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Held reason={asking ? hold : null} />
      </Card>

      <Card id="sec-log" title="Security log" right={<a className="btn btn-secondary btn-sm" style={{ textDecoration: 'none' }} href="/api/org/security?log=csv" download><Icon name="Download" size={14} />Download CSV</a>}>
        <span className="cv-small cv-muted">Sign-ins, failures, devices and rule changes for everyone in this group, kept 180 days.</span>
        {log === null ? (
          logState === 'loading' ? <Waiting what="the security log" lines={3} />
            : logState ? <Failed what="the security log" error={logState.error} kept="Nothing in it was lost; it just didn’t load." onRetry={showLog} />
              : <span><Button size="sm" variant="secondary" icon="History" onClick={showLog}>Show the last 200 events</Button></span>
        ) : (
          <div className="cv-tablewrap" tabIndex={0} role="region" aria-label="Security log" style={{ maxHeight: 360, overflowY: 'auto' }}>
            <table className="cv-table">
              <thead><tr><th>When</th><th>Who</th><th>What</th><th>Device</th></tr></thead>
              <tbody>
                {log.length === 0 && <tr><td colSpan={4} className="cv-muted">No sign-in events yet. Sign-ins, failures and rule changes show up here as they happen.</td></tr>}
                {log.map((e) => (
                  <tr key={e.id}>
                    <td className="cv-muted" style={{ whiteSpace: 'nowrap' }}>{stamp(e.at)}</td>
                    <td>{e.who || 'Unknown'}</td>
                    <td><span className="cv-row nowrap" style={{ gap: 6 }}><Icon name={BAD.has(e.action) ? 'CircleAlert' : 'Check'} size={14} color={BAD.has(e.action) ? 'var(--error-600)' : 'var(--fg-3)'} />{EVENT[e.action] || e.action}{e.method ? ` · ${METHOD[e.method] || e.method}` : ''}</span></td>
                    <td className="cv-muted">{e.device || ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {err && <Callout tone="warn" icon="CircleX">{err}</Callout>}
    </div>
  );
}

function CvSecurity() {
  const eng = useEngine();
  const [me, setMe] = React.useState(null);
  const [org, setOrg] = React.useState(undefined);
  const [err, setErr] = React.useState(null);
  const [orgErr, setOrgErr] = React.useState(null);
  const server = eng.mode === 'server';
  const groupWide = can(eng.viewer?.role, 'group.manage');
  // A group's rules that failed to load are never shown as "set by its owners" to the person who manages them.
  const load = React.useCallback(() => {
    call('/api/account/security').then(setMe).catch((e) => setErr(e.message));
    setOrgErr(null);
    if (groupWide) call('/api/org/security').then(setOrg).catch((e) => setOrgErr(e.message)); else setOrg(null);
  }, [groupWide]);
  React.useEffect(() => { if (server) load(); }, [server, load]);

  return (
    <div className="cv-page">
      <PageHead over="Sign-in security" q="Who can get in, and how?"
        sub="Add a second step to your own sign-in, see every device signed in as you, and set the rules for your whole group." />
      {!server ? (
        <Callout icon="Info">Sign-in security needs the Coversight server. This preview runs in your browser only, so there are no accounts to protect here.</Callout>
      ) : eng.viewer?.anonymous ? (
        <Callout icon="Lock">You’re looking around the sample as a guest, so there is no sign-in to protect. Sign out and create an account to set up two-step sign-in, passkeys and your group’s rules.</Callout>
      ) : err && !me ? (
        <Failed what="your sign-in settings" error={err} kept="Nothing was changed." onRetry={() => { setErr(null); load(); }} />
      ) : !me ? (
        <section className="cv-card"><Skel what="your sign-in settings" /></section>
      ) : (
        <>
          <div className="cv-grid g2" style={{ alignItems: 'start' }}>
            <Mine me={me} reload={load} />
            {org === undefined ? <section className="cv-card">{orgErr ? <Failed what="your group’s sign-in rules" error={orgErr} kept="The rules in effect haven’t changed." onRetry={load} /> : <Skel what="your group’s sign-in rules" />}</section> : org ? <Group org={org} me={me} reload={load} /> : (
              <Callout icon="Building2">Your group’s sign-in rules are set by its owners. {me.required ? 'They require two-step sign-in for your role.' : 'Nothing extra is required for your role right now.'}</Callout>
            )}
          </div>
          {org && <GroupPeople org={org} reload={load} />}
        </>
      )}
    </div>
  );
}

export { CvSecurity, Group as SecurityGroup, GroupPeople as SecurityPeople };
