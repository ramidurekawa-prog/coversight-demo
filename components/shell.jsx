'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import * as React from 'react';

import { CV_FOLDED, CV_NAV, CV_PAGES, CV_ROLES, CV_SETTINGS, canOpen, familyOf, GROUP_PAGES, navRoleFor, pageFromPath, pathFor, startPageFor } from '../lib/pages';
import { useRole } from './screens/states';
import { Button, Icon } from './kit';
import { ApprovalModal, Claim, cvApproval, CV_CLAIM, CV_D, CV_DS, CV_LOCS, CvCtx, DerivDrawer, Pill } from './screens/core';
import { engine, useEngine } from './engine';
import { AccountMenu } from './account-menu';
import { HelpHost, openHelp } from './help';
import { useClock } from './clock';
import { provenance } from '../lib/data/own';
import { agedFeeds, feedHealth } from '../lib/data/model';
import { onRealClock } from '../lib/data/room-clock';
import { CV_PAGE_DEPS } from './screens/extra';
import { PageAgent, SousButton, SousPanel } from './sous';
import { FULL_TOTAL_PAGES, FullTotal } from './screens/full-total';
import { SPOKEN_KINDS } from '../lib/data/speak';
import { SayHere, SayPanel } from './screens/say-here';
import { JumpBar } from './jump-bar';
import { formatProfile, hiddenPagesFor, pagesFor } from '../lib/ai/formats';
import { CommandPalette, SearchButton } from './command';
import { GROUP_NAME } from './screens/live';
import { useTodayCounts } from './screens/pages/today.badge';
import './shell.css';

/* The app chrome around every screen: the sidebar grouped by how often each
 * screen is used, and a top bar with the page, Sous (the AI teammate), one data-health notice
 * (only when something needs updating), the room switcher and quiet
 * utilities. Demo tools (finished product / build plan, view-as roles,
 * build gaps) sit in a strip that's hidden unless turned on with ?tools=1
 * (remembered in this browser; ?tools=0 hides it again) and always on the
 * build plan. Drawers, the approval modal and toasts live here so any
 * screen can open them through CvCtx. */

/** Demo tools on or off: ?tools=1 / ?tools=0, remembered per browser. Off by default. */
function useDemoTools() {
  const [on, setOn] = React.useState(false);
  React.useEffect(() => {
    let v = null;
    try {
      const q = new URLSearchParams(window.location.search).get('tools');
      if (q === '1' || q === '0') localStorage.setItem('cv-tools', q);
      v = localStorage.getItem('cv-tools');
    } catch {}
    setOn(v === '1');
  }, []);
  return on;
}

/** Today's badge: decisions left to make today, by the Today page's own rules. */
function TodayCount() {
  const c = useTodayCounts();
  if (!c.ready) return null;
  return <span className="count" title={`${c.ready} to decide today`} aria-label={`${c.ready} to decide today`}>{c.ready}</span>;
}

/** Which sidebar groups are open: the one holding the current page always, the rest as the person left them (kept in this browser). */
function useOpenGroups(current) {
  const [open, setOpen] = React.useState({ 'Every day': true });
  React.useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('cv-nav-open') || 'null');
      if (saved && typeof saved === 'object') setOpen(saved);
    } catch {}
  }, []);
  const toggle = (label) => setOpen((o) => {
    const next = { ...o, [label]: !(o[label] ?? label === current) };
    try { localStorage.setItem('cv-nav-open', JSON.stringify(next)); } catch {}
    return next;
  });
  return [(label) => open[label] ?? label === current, toggle];
}

const ROLE_NAME = { owner: 'Owner', admin: 'Admin', gm: 'GM', floor: 'Floor manager', regional: 'Regional manager', manager: 'Manager', accountant: 'Accountant', viewer: 'Viewer' };

/**
 * A sidebar group as this kind of place sees it (lib/ai/formats.js): a lever page the format has no use
 * for is left out, and the format's lead levers come first within their own stretch. The page in view
 * always stays, so a direct link to a left-out page still shows where you are. Full service is unchanged.
 */
function leverNav(g, fmt, here) {
  const gone = new Set(hiddenPagesFor(fmt.id));
  const lead = pagesFor(fmt.id).slice(0, fmt.lead.length);
  if (!g.sections || (!gone.size && !lead.length)) return g;
  const stretches = [{ label: null, items: [] }];
  for (const id of g.items) {
    if (g.sections[id]) stretches.push({ label: g.sections[id], items: [] });
    stretches.at(-1).items.push(id);
  }
  const rank = (id) => { const i = lead.indexOf(id); return i < 0 ? lead.length : i; };
  const items = [];
  const sections = {};
  for (const st of stretches) {
    const kept = st.items.filter((id) => !gone.has(id) || id === here).map((id, i) => ({ id, i })).sort((a, b) => rank(a.id) - rank(b.id) || a.i - b.i).map((x) => x.id);
    if (kept.length && st.label) sections[kept[0]] = st.label;
    items.push(...kept);
  }
  return { ...g, items, sections };
}

export function Sidebar({ page, role: demoRole, onNavigate, onSearch }) {
  const eng = useEngine();
  // Signed in, the groups follow the person's real role in the group; the "view as" picker only drives the browser-only demo.
  const role = eng.mode === 'server' && eng.viewer?.role ? navRoleFor(eng.viewer.role) : demoRole;
  const base = CV_ROLES[role];
  const gm = CV_D.profile.gm;
  const sampleRole = role === 'gm' ? { ...base, person: gm, sub: `GM · ${CV_D.profile.short}`, initials: gm.split(' ').map((w) => w[0]).join('') } : base;
  /* The sample's people (its owner, its GM) belong to the sample. In a real group the chip names the person's own role there. */
  const mine = eng.org && !eng.org.sample && eng.viewer ? { person: 'You', sub: `${ROLE_NAME[eng.viewer.role] || 'Member'} · ${eng.org.name}`, initials: String(eng.org.name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') } : null;
  const signedIn = eng.mode === 'server' && eng.viewer?.role;
  // The role named under the group is the person's real role there (an admin is not called Owner), never the demo picker's.
  const r = { ...(mine ? { ...sampleRole, ...mine } : sampleRole), ...(signedIn ? { label: ROLE_NAME[eng.viewer.role] || 'Member' } : {}) };
  const hide = r.hide || [];
  // The role in view may open only some pages (lib/pages.js PAGE_ACCESS): the others are not offered.
  const viewRole = useRole();
  const here = familyOf(page).parent;
  // The kind of place this room is ('brain.format') decides which lever pages show and which come first.
  const fmt = formatProfile(CV_D.profile);
  const groups = CV_NAV.filter((g) => !r.nav || r.nav.includes(g.label)).map((g) => leverNav({ ...g, items: g.items.filter((id) => !hide.includes(id) && canOpen(viewRole, id)) }, fmt, here)).filter((g) => g.items.length);
  const current = groups.find((g) => g.items.includes(here))?.label ?? null;
  const [isOpen, toggle] = useOpenGroups(current);
  return (
    <aside className="sidebar" aria-label="Main navigation">
      <div className="sb-head">
        <div className="cv-brand">
          <span className="glyph">
            <picture><source srcSet="/brand-mark-persimmon.webp" type="image/webp" /><img src="/brand-mark-persimmon-96.png" alt="" width="30" height="30" /></picture>
          </span>
          <span className="wm">Coversight</span>
        </div>
        <Workspace role={r} />
        <SearchButton onClick={onSearch} />
      </div>
      <div className="sb-scroll">
        {groups.map((g) => {
          if (g.solo) {
            return (
              <nav key={g.label} className="navsec cv-navhome" aria-label={g.label}>
                {g.items.map((id) => <Link key={id} href={pathFor(id)} className={`navitem ${here === id ? 'active' : ''}`} aria-current={here === id ? 'page' : undefined} onClick={onNavigate}>{CV_PAGES[id].title}</Link>)}
              </nav>
            );
          }
          const open = isOpen(g.label);
          const gid = `nav-${g.label.replace(/\W+/g, '-').toLowerCase()}`;
          return (
            <nav key={g.label} className="navsec" style={{ marginTop: 6 }} aria-label={g.label}>
              <button type="button" className={`cv-navgroup cv-navtoggle ${g.label === current ? 'here' : ''}`} aria-expanded={open} aria-controls={gid} onClick={() => toggle(g.label)}>
                <Icon name={open ? 'ChevronDown' : 'ChevronRight'} size={14} />
                <span>{g.label}</span>
                {!open && g.items.includes('today') && <TodayCount />}
              </button>
              <div id={gid} hidden={!open} className="cv-navitems">
                {g.items.map((id) => {
                  const p = CV_PAGES[id];
                  const active = here === id;
                  return (
                    <React.Fragment key={id}>
                      {g.sections?.[id] && <span className="cv-navsub">{g.sections[id]}</span>}
                      <Link
                        href={pathFor(id)}
                        className={`navitem ${active ? 'active' : ''}`}
                        aria-current={active ? 'page' : undefined}
                        onClick={onNavigate}
                      >
                        {p.navTitle || p.title}
                        {id === 'today' && <TodayCount />}
                      </Link>
                    </React.Fragment>
                  );
                })}
              </div>
            </nav>
          );
        })}
      </div>
      <div className="foot navsec">
        <button type="button" className="navitem" onClick={() => { onNavigate?.(); openHelp(); }}>Get help</button>
        {(eng.mode === 'server' && eng.viewer?.role ? canOpen(viewRole, CV_SETTINGS) : r.settings) && (
          <Link href={pathFor(CV_SETTINGS)} className={`navitem ${here === CV_SETTINGS ? 'active' : ''}`} aria-current={here === CV_SETTINGS ? 'page' : undefined} onClick={onNavigate}>
            Settings
          </Link>
        )}
        <div className="userchip">
          <span className="avatar">{r.initials}</span>
          <div className="col" style={{ lineHeight: 1.3 }}>
            <span style={{ fontWeight: 600, fontSize: 13 }}>{r.person}</span>
            <span className="faint" style={{ fontSize: 13 }}>
              {r.sub}
            </span>
          </div>
        </div>
      </div>
    </aside>
  );
}

/**
 * Tabs for pages that share one sidebar entry (CV_TABS). Drawn by the shell
 * above the page, so page files stay untouched and every tab keeps its URL.
 */
function PageTabs({ page }) {
  const role = useRole();
  const all = familyOf(page);
  // Tabs this role may not open are not offered (the page itself would say so).
  const f = all.tabs ? { ...all, tabs: all.tabs.filter(([id]) => id === all.tab || canOpen(role, id)) } : all;
  // A page folded into another one keeps a way back to it, where the tabs would be.
  const back = CV_FOLDED[page];
  if (!f.tabs && !back) return null;
  return (
    <nav className="cv-pagetabs" aria-label={`${CV_PAGES[f.parent].navTitle || CV_PAGES[f.parent].title} sections`}>
      {back && <Link href={pathFor(back)} className="back"><Icon name="ArrowLeft" size={15} />{CV_PAGES[back].navTitle || CV_PAGES[back].title}</Link>}
      {(back ? [] : f.tabs || []).map(([id, label]) => (
        <Link key={id} href={pathFor(id)} className={f.tab === id ? 'on' : ''} aria-current={f.tab === id ? 'page' : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  );
}

function LegendPop({ onClose }) {
  return (
    <div className="cv-pop" style={{ width: 320, padding: 14 }} role="dialog" aria-label="Claim strength">
      <div className="cv-col" style={{ gap: 10 }}>
        <span className="cv-over">How sure each dollar figure is</span>
        {['est', 'mod', 'cau', 'book', 'obs', 'calc'].map((k) => (
          <div key={k} className="cv-col" style={{ gap: 4 }}>
            <Claim k={k} />
            <span className="cv-xs cv-muted" style={{ lineHeight: 1.45 }}>
              {CV_CLAIM[k].tip}
            </span>
          </div>
        ))}
        <span className="cv-xs cv-faint">Tap any dotted-underlined figure to see how it&apos;s calculated.</span>
        <Button size="sm" variant="secondary" onClick={onClose}>
          Close
        </Button>
      </div>
    </div>
  );
}

/** The date and time, from the same running clock the page uses. */
/**
 * Fixes happen on the page itself (Ramidu, 2026-11-19). When the page in view
 * carries what a suggestion would open elsewhere, marked
 * data-agent-here="<page>", act on it here: a button is pressed, anything
 * else is scrolled to and focused. Returns false when the page has no such place.
 */
function actHere(target) {
  const el = typeof document !== 'undefined' && document.querySelector(`[data-agent-here="${target}"]`);
  if (!el) return false;
  if (el.tagName === 'BUTTON') { el.click(); return true; }
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
  el.focus({ preventScroll: true });
  return true;
}

/** The group in view, its size and the viewer's role: the line an enterprise
 * app keeps at the top of the sidebar so you always know whose data this is. */
function Workspace({ role }) {
  const eng = useEngine();
  const name = (eng.mode === 'server' && eng.org?.name) || GROUP_NAME;
  const n = CV_LOCS.filter((l) => l.id !== 'all').length;
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  return (
    <div className="cv-ws-row" title={name}>
      <span className="cv-ws-mark" aria-hidden="true">{initials}</span>
      <span className="cv-ws-text">
        <span className="cv-ws-name">{name}</span>
        <span className="cv-ws-sub">{n} location{n === 1 ? '' : 's'} · {role.label || role.person}</span>
      </span>
    </div>
  );
}

/** The same words on a phone, where the top bar has no room for the tag: one line above the page. */
/**
 * This group's data could not be read. Whatever was loaded before (at first load, the sample) must never pass for
 * this group's numbers, so the page is not drawn at all.
 */
function DataFailed() {
  return (
    <div className="cv-card" role="alert" style={{ margin: 24, display: 'grid', gap: 12, justifyItems: 'start' }}>
      <span className="cv-h4">We couldn’t load your restaurant’s data</span>
      <span>Nothing is shown, so no number here can be mistaken for yours. Reload the page. If it keeps happening, your data is safe and we need to look at it.</span>
      <Button variant="primary" icon="RefreshCw" onClick={() => window.location.reload()}>Reload</Button>
    </div>
  );
}

function OwnNote() {
  const eng = useEngine();
  if (eng.mode !== 'server' || eng.org?.sample) return null;
  const p = provenance(CV_D, { sample: false });
  return <p className="cv-ownnote" role="note" data-own={p.state}><b>{p.label}.</b> {p.short}<span className="sr-only"> {p.why}</span></p>;
}

function TopClock() {
  /* A room on its own data runs on the real clock, in its own time zone; only the sample has its own moment. */
  // The same clock the staffing call runs on (lib/data/room-clock.js): the sample's moment until real dates are typed in.
  const clock = useClock({ own: onRealClock(CV_D.room), tz: CV_D.room?.tz });
  return (
    <span className="sub cv-clock">
      <span>{clock.label}</span><span className="cv-clock-dot" aria-hidden="true">·</span><time className="cv-clock-time" aria-live="off">{clock.time}</time><SampleTag />
    </span>
  );
}

function TopBar({ page, loc, onLoc, role, onRole, go, onMenu, onAsk, tools }) {
  // The one freshness count Connections shows too: the room's feeds, with an old Toast export aged to stale.
  const stale = feedHealth(agedFeeds(CV_D.feeds)).stale;
  const [pop, setPop] = React.useState(null);
  const ref = React.useRef(null);
  React.useEffect(() => {
    const h = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setPop(null);
    };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  const l = CV_LOCS.find((x) => x.id === loc);
  const deps = CV_PAGE_DEPS[page];
  const parent = familyOf(page).parent;
  const crumbGroup = parent === CV_SETTINGS ? 'Settings' : CV_NAV.find((g) => !g.solo && g.items.includes(parent))?.label;
  return (
    <header className="topbar cv-top" ref={ref}>
      <button className="iconbtn cv-menu-btn" onClick={onMenu} aria-label="Open navigation">
        <Icon name="Menu" size={18} keep />
      </button>
      <div className="col" style={{ lineHeight: 1.25, minWidth: 0 }}>
        <div className="cv-crumbs">
          <span className="cv-crumb cv-hide-sm">{l.short}</span>
          <Icon name="ChevronRight" size={14} className="cv-crumb-sep cv-hide-sm" aria-hidden="true" />
          {crumbGroup && <><span className="cv-crumb cv-hide-sm">{crumbGroup}</span><Icon name="ChevronRight" size={14} className="cv-crumb-sep cv-hide-sm" aria-hidden="true" /></>}
        <h1>{CV_PAGES[page].navTitle && CV_PAGES[page].navTitle !== CV_PAGES[page].title
          ? <><span className="cv-title-long">{CV_PAGES[page].title}</span><span className="cv-title-short">{CV_PAGES[page].navTitle}</span></>
          : CV_PAGES[page].title}</h1>
        </div>
        <TopClock />
      </div>
      <div className="spacer" />
      {tools && deps && (
        <Link className="cv-health cv-hide-sm" href={`/build#${page}`} title="What has to be built behind this screen">
          <Icon name="Wrench" size={15} />
          Needs {deps.length} platform gap{deps.length === 1 ? '' : 's'}
        </Link>
      )}
      {stale > 0 && (
        <button className="cv-health cv-warnchip" onClick={() => go('sources')} aria-label={`${stale} source${stale === 1 ? ' needs' : 's need'} updating`} title="Some figures use data that is out of date. Open Sources to update it.">
          <i /><span className="cv-wl">{stale} source{stale === 1 ? ' needs' : 's need'} updating</span><span className="cv-ws" aria-hidden="true">{stale}</span>
        </button>
      )}
      {/* Not for a restaurant still filling in its first week: one typed day is not "data up to date". */}
      {stale === 0 && !CV_D.room?.blank && !(CV_D.room?.ownBase && !CV_D.week?.netKnown) && (
        <span className="cv-fresh cv-hide-sm" title="Every connected source has reported on time.">
          <i aria-hidden="true" />Data up to date
        </span>
      )}
      <SayHere page={page} />
      <SousButton onClick={onAsk} />
      <div className="cv-pop-wrap">
        <button className="locpick" onClick={() => setPop(pop === 'loc' ? null : 'loc')} aria-expanded={pop === 'loc'}>
          <Icon name="MapPin" size={15} color="var(--accent)" />
          {l.short}
          <Icon name="ChevronDown" size={15} color="var(--fg-3)" />
        </button>
        {pop === 'loc' && (
          <div className="cv-pop" role="menu">
            {CV_LOCS.map((x) => (
              <button
                key={x.id}
                role="menuitem"
                className={`opt ${x.id === loc ? 'on' : ''}`}
                onClick={() => {
                  onLoc(x.id);
                  setPop(null);
                }}
              >
                <Icon name={x.id === 'all' ? 'Building2' : 'Store'} size={16} />
                <span>
                  {x.name}
                  <small>{x.id === 'all' ? 'Oakland, Berkeley and Walnut Creek together' : `${x.addr} · ${x.seats} seats · GM ${x.gm}`}</small>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="cv-pop-wrap cv-hide-sm">
        <button className="iconbtn cv-quiet" data-tip="What Observed, Estimated and Modeled mean" onClick={() => setPop(pop === 'legend' ? null : 'legend')} aria-expanded={pop === 'legend'} aria-label="What the money labels mean">
          <Icon name="CircleHelp" size={17} keep />
        </button>
        {pop === 'legend' && <LegendPop onClose={() => setPop(null)} />}
      </div>
      {!tools && <ThemeButton />}
      <AccountControls />
      {tools && <div className="cv-role" role="tablist" aria-label="View as">
        {Object.entries(CV_ROLES).map(([k, r]) => (
          <button key={k} role="tab" aria-selected={role === k} className={role === k ? 'on' : ''} onClick={() => onRole(k)}>
            {r.label}
          </button>
        ))}
      </div>}
    </header>
  );
}

/** The sample group's own news, from its test records (teardown P2-26): what a real group's bell would have said. */
function sampleNotes(ds) {
  const year = String(ds?.now?.iso || '2026').slice(0, 4);
  const at = (s) => { const m = /([A-Z][a-z]{2}) (\d{1,2})/.exec(String(s || '')); return m ? new Date(`${m[1]} ${m[2]}, ${year} 09:00 UTC`).toISOString() : null; };
  const room = (id) => ds?.rooms?.[id]?.profile?.short || id;
  const out = [];
  for (const p of ds?.proof || []) {
    if (p.outcome === 'verified' && p.held) out.push({ id: `s:${p.id}`, sample: true, read: true, severity: 'good', title: `${p.title}: verified at ${room(p.loc)}`, body: `Counted from here on at the low end of what was measured.`, createdAt: at(p.since), link: `/packet/${p.id}` });
    if (p.outcome === 'reversed') out.push({ id: `s:${p.id}`, sample: true, read: true, severity: 'warn', title: `${p.title}: reversed at ${room(p.loc)}`, body: 'A guardrail broke, so it was taken out of every figure.', createdAt: at(p.held), link: `/packet/${p.id}` });
    if (p.paused) out.push({ id: `s:${p.id}:paused`, sample: true, read: true, severity: 'warn', title: `${p.title}: paused at ${room(p.loc)}`, body: 'It stopped counting until it is back inside its limit.', createdAt: at(p.held), link: `/packet/${p.id}` });
    if (p.outcome === 'ended') out.push({ id: `s:${p.id}`, sample: true, read: true, severity: 'info', title: `${p.title}: stopped early at ${room(p.loc)}`, body: 'Nothing was booked, so nothing was taken back.', createdAt: at(p.held), link: `/packet/${p.id}` });
  }
  return out.filter((n) => n.createdAt).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 4);
}

/** Signed in: which org, whether it's the sample, and sign out. No backend: the old demo label. */
function Bell() {
  const eng = useEngine();
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const wrap = React.useRef(null);
  /* Escape closes it, and so does a click anywhere else, such as opening the account menu (teardown P3-01). */
  React.useEffect(() => {
    if (!open) return undefined;
    const key = (e) => { if (e.key === 'Escape') setOpen(false); };
    const down = (e) => { if (wrap.current && !wrap.current.contains(e.target)) setOpen(false); };
    document.addEventListener('keydown', key);
    document.addEventListener('mousedown', down);
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('mousedown', down); };
  }, [open]);
  const sampleItems = React.useMemo(() => (eng.org?.sample ? sampleNotes(CV_DS) : []), [eng.org?.sample]);
  const items = eng.notes.items.length ? eng.notes.items : sampleItems;
  const unread = eng.notes.items.length ? eng.notes.unread : 0;
  const when = (d) => new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
  return (
    <span style={{ position: 'relative' }} ref={wrap}>
      <Button size="sm" variant="ghost" icon="Bell" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}>{unread ? String(unread) : ''}</Button>
      {open && (
        <div className="cv-card" role="dialog" aria-label="Notifications" style={{ position: 'absolute', right: 0, top: '110%', width: 360, maxHeight: 460, overflowY: 'auto', zIndex: 'var(--z-modal)', padding: 12, gap: 0, boxShadow: 'var(--shadow-lg)' }}>
          <div className="cv-row" style={{ justifyContent: 'space-between', paddingBottom: 8 }}>
            <span className="cv-h4">Notifications</span>
            <Button size="sm" variant="ghost" disabled={!unread} onClick={() => engine.markRead('all')}>Mark all read</Button>
          </div>
          {items.length === 0 ? <span className="cv-small cv-muted">Nothing yet. Test results, reversed savings and changes that don&apos;t show up in your Toast data land here.</span> : items.map((n) => (
            <button key={n.id} type="button" className="cv-col" onClick={() => { if (!n.sample) engine.markRead([n.id]); setOpen(false); if (n.link) router.push(n.link); }}
              style={{ gap: 2, padding: '10px 0', borderTop: '1px solid var(--border)', textAlign: 'left', background: 'none', border: 0, borderTopStyle: 'solid', cursor: 'pointer', opacity: n.read ? 0.6 : 1, width: '100%' }}>
              <span className="cv-small" style={{ fontWeight: n.read ? 400 : 700 }}><Icon name={n.severity === 'good' ? 'BadgeCheck' : n.severity === 'warn' ? 'MessageSquareWarning' : 'Info'} size={14} /> {n.title}</span>
              {n.body && <span className="cv-xs cv-muted">{n.body}</span>}
              <span className="cv-xs cv-faint">{when(n.createdAt)}</span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

function AccountPill() {
  const eng = useEngine();
  if (eng.mode === 'pending') return null;
  if (eng.mode !== 'server') {
    return (
      <span className="cv-strip-pill">
        <Pill icon="FlaskConical">Demo · sample restaurant group</Pill>
      </span>
    );
  }
  return (
    <span className="cv-strip-pill cv-row" style={{ gap: 8 }}>
      <Pill icon={eng.org?.sample ? 'FlaskConical' : 'Building2'}>{eng.org?.sample ? 'Sample group' : eng.org?.name}{eng.viewer?.anonymous ? ' · guest' : ''}</Pill>
    </span>
  );
}

/** Signed in: notifications and sign out, in the top bar. The sample demo has neither. */
function AccountControls() {
  const eng = useEngine();
  if (eng.mode !== 'server') return null;
  return (
    <span className="cv-row nowrap cv-acct" style={{ gap: 4 }}>
      {eng.saving && <span className="cv-xs cv-faint cv-hide-sm">Saving…</span>}
      <Bell />
      <AccountMenu />
    </span>
  );
}

/**
 * Whose numbers these are, beside the date. The sample group says "Sample data". A real group's
 * room says so too while any of it still stands on sample structure (lib/data/own.js), so a
 * number that is not the restaurant's own is never shown as if it were.
 */
function SampleTag() {
  const eng = useEngine();
  if (eng.mode === 'pending') return null;
  const p = provenance(CV_D, { sample: eng.mode !== 'server' || !!eng.org?.sample });
  if (p.state === 'sample') return <span className="cv-sampletag">{eng.viewer?.anonymous ? 'Sample data · guest' : 'Sample data'}</span>;
  return <span className="cv-sampletag" title={p.why} data-own={p.state}>{p.label}<span className="sr-only">. {p.why}</span></span>;
}

const THEMES = [['auto', 'Monitor', 'Match this device'], ['light', 'Sun', 'Light'], ['dark', 'Moon', 'Dark']];
function applyTheme(v) {
  window.dispatchEvent(new CustomEvent('cv-theme', { detail: v }));
  try { v === 'auto' ? localStorage.removeItem('cv-theme') : localStorage.setItem('cv-theme', v); } catch {}
  if (v === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = v;
}
/** One quiet button that steps Auto → Light → Dark. */
function ThemeButton() {
  const [t, setT] = React.useState('auto');
  React.useEffect(() => {
    try { setT(localStorage.getItem('cv-theme') || 'auto'); } catch {}
    const heard = (e) => setT(e.detail);
    window.addEventListener('cv-theme', heard);
    return () => window.removeEventListener('cv-theme', heard);
  }, []);
  const i = Math.max(0, THEMES.findIndex(([v]) => v === t));
  const nextT = THEMES[(i + 1) % THEMES.length];
  const label = `Appearance: ${THEMES[i][2]}. Switch to ${nextT[2].toLowerCase()}`;
  return (
    <button type="button" className="iconbtn cv-quiet cv-hide-sm" aria-label={label} data-tip={`Theme: ${THEMES[i][2].toLowerCase()}`} onClick={() => { setT(nextT[0]); applyTheme(nextT[0]); }}>
      <Icon name={THEMES[i][1]} size={17} keep />
    </button>
  );
}

/** Auto (follow the device), Light or Dark. Kept per browser; the page renders fine without storage. */
function ThemeSwitch() {
  const [t, setT] = React.useState('auto');
  React.useEffect(() => { try { setT(localStorage.getItem('cv-theme') || 'auto'); } catch {} }, []);
  const pick = (v) => { setT(v); applyTheme(v); };
  return (
    <span className="cv-theme" role="radiogroup" aria-label="Appearance">
      {[['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => (
        <button key={v} type="button" role="radio" aria-checked={t === v} className={t === v ? 'on' : ''} onClick={() => pick(v)}>{l}</button>
      ))}
    </span>
  );
}

function ModeStrip({ build }) {
  return (
    <nav className="cv-strip" aria-label="Demo view">
      <div className="seg" role="tablist" aria-label="View">
        <Link role="tab" aria-selected={!build} className={`cv-seg-link${!build ? ' on' : ''}`} href="/">
          Finished product
        </Link>
        <Link role="tab" aria-selected={build} className={`cv-seg-link${build ? ' on' : ''}`} href="/build">
          Build plan
        </Link>
      </div>
      <span className="note">
        {build ? (
          <>
            <b>Build plan:</b> what has to be built behind the finished screens, graded, in build order.
          </>
        ) : (
          <>
            <b>Finished product:</b> the product as designed, on a sample three-room restaurant group. Every figure is computed, labelled and clickable.
          </>
        )}
      </span>
      <span className="spacer" />
      <ThemeSwitch />
      <AccountPill />
    </nav>
  );
}

/** The sign-in screen renders on its own; everything else inside the app shell. */
export function Shell({ children }) {
  const pathname = usePathname();
  if (/^\/(login|reset-password|join|attest|scorecard)(\/|$)/.test(pathname || '')) return children;
  return <AppShell>{children}</AppShell>;
}

function AppShell({ children }) {
  const router = useRouter();
  const pathname = usePathname();
  const { page } = pageFromPath(pathname);
  const eng = useEngine();
  const tools = useDemoTools();
  const [allMode, setAllMode] = React.useState(false);
  const loc = allMode ? 'all' : eng.room;
  const [role, setRole] = React.useState('owner');
  const [deriv, setDeriv] = React.useState(null);
  const [approval, setApproval] = React.useState(null);
  const [toast, setToast] = React.useState(null);
  const [navOpen, setNavOpen] = React.useState(false);
  // The phone menu opens with the page in view (and its group open), so a lever page is never below the fold.
  React.useEffect(() => {
    if (!navOpen) return;
    const el = document.querySelector('aside.sidebar .navitem[aria-current="page"]') || document.querySelector('aside.sidebar .cv-navtoggle.here');
    el?.scrollIntoView?.({ block: 'center' });
  }, [navOpen]);
  // Sous: open or not (with a question handed over from the page's agent), and one conversation that follows the person across pages.
  const [ask, setAsk] = React.useState(null);
  // Figures told to Sous on any page: Say it opens over the page with the words in it.
  const [say, setSay] = React.useState('');
  const [sousTurns, setSousTurns] = React.useState([]);
  React.useEffect(() => { setSousTurns([]); }, [eng.room]);
  const scrollRef = React.useRef(null);
  const toastTimer = React.useRef(null);

  // Restore a viewer's room and inputs before first paint; the inline head
  // script hides the sample room until this has run, so nothing flashes.
  React.useLayoutEffect(() => {
    engine.hydrate().finally(() => document.documentElement.classList.remove('cv-pending', 'cv-slow'));
  }, []);

  // Each screen opens at the top, like a new page.
  React.useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    setNavOpen(false);
  }, [pathname]);
  /* The Why: a page reached from a Sous move opens where the move points (the same data-agent-here mark a
     fix in place uses), as soon as the page has drawn it. A page with no such place just opens at the top. */
  React.useEffect(() => {
    const want = arrive.current;
    if (!want || want !== page) return undefined;
    arrive.current = null;
    let tries = 0;
    let t = setTimeout(function look() {
      const el = document.querySelector(`[data-agent-here="${want}"]`);
      // Scroll to it and focus it; never press anything on the person's behalf on arrival.
      if (el && el.tagName !== 'BUTTON') { actHere(want); return; }
      if (!el && ++tries < 15) t = setTimeout(look, 120);
    }, 150);
    return () => clearTimeout(t);
  }, [page, pathname]);

  // Where a Sous move sent the person: once that page is up, it opens at the place the move is about.
  const arrive = React.useRef(/** @type {string | null} */ (null));
  const go = React.useCallback((p, params, opts) => { arrive.current = opts?.why ? p : null; router.push(pathFor(p, params)); }, [router]);
  // ⌘K / Ctrl+K opens Search or jump to, even while typing.
  const [cmd, setCmd] = React.useState(false);
  React.useEffect(() => {
    const k = (e) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); setCmd((v) => !v); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  // "/" opens Sous from anywhere, unless the person is typing.
  React.useEffect(() => {
    const k = (e) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      setAsk({});
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const pickRoom = React.useCallback((id) => { setAllMode(false); engine.setRoom(id); }, []);
  const showToast = React.useCallback((m) => {
    setToast(m);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4200);
  }, []);
  // A saved state that couldn't be loaded resets itself and says so once.
  React.useEffect(() => {
    if (eng.notice) { showToast(eng.notice); engine.dismissNotice(); }
  }, [eng.notice, showToast]);

  const ctx = React.useMemo(
    () => ({
      go,
      loc,
      room: eng.room,
      version: eng.version,
      pickRoom,
      role,
      openDeriv: (id) => setDeriv(id),
      approve: (id, onOk) => setApproval({ id, onOk }),
      toast: showToast,
      tools,
      ask: (q) => setAsk({ q: q || '' }),
    }),
    [go, loc, eng.room, eng.version, pickRoom, role, showToast, tools],
  );

  // A page this role may not open shows only why (PageGuard): its agent's moves aren't shown either.
  const allowed = canOpen(useRole(), page);
  // Home is the owner's. Anyone else who lands on it (a sign-in, a group switch, the logo) goes to their own start.
  const start = eng.mode === 'pending' ? null : startPageFor(eng.mode === 'server' ? eng.viewer?.role : null, role);
  const moving = page === 'home' && !!start && start !== 'home';
  React.useEffect(() => { if (moving) router.replace(pathFor(start)); }, [moving, start, router]);
  const pendingLoad = eng.mode === 'pending' || moving;
  const chooseRole = (r) => {
    setRole(r);
    go(CV_ROLES[r].home);
  };
  // Room screens walk through Oakland; group screens read every room.
  const chooseLoc = (id) => {
    if (id === 'all') {
      setAllMode(true);
      if (!GROUP_PAGES.includes(page)) go('portfolio');
      return;
    }
    pickRoom(id);
    // On the Scoreboard, picking one room opens its Day by day tab.
    if (page === 'portfolio') go('daily');
  };

  if (page === 'build') {
    return (
      <CvCtx.Provider value={ctx}>
        <ModeStrip build />
        <main className="cv-host">
          <h1 className="sr-only">Build plan</h1>
          <React.Fragment key={`${eng.room}-${eng.version}`}>{children}</React.Fragment>
        </main>
      </CvCtx.Provider>
    );
  }

  /* The group's data could not be loaded or read. The sidebar, the room picker and the counts would all be
     whatever was loaded before (at first load, the sample's), so none of it is drawn: only the message. */
  if (eng.failed) {
    return (
      <CvCtx.Provider value={ctx}>
        <div className="cv-host">
          <main id="cv-main" className="scroll" tabIndex={0} aria-label="Coversight"><DataFailed /></main>
        </div>
      </CvCtx.Provider>
    );
  }

  return (
    <CvCtx.Provider value={ctx}>
      <div className={tools ? 'cv-shellwrap' : 'cv-shellwrap cv-notools'}>
      {tools && <ModeStrip build={false} />}
      <div className="cv-host">
        <a className="cv-skip" href="#cv-main" onClick={(e) => { e.preventDefault(); document.getElementById('cv-main')?.focus(); }}>Skip to the page</a>
        <div className={`app cv-app ${navOpen ? 'nav-open' : ''}`}>
          <Sidebar page={page} role={role} onNavigate={() => setNavOpen(false)} onSearch={() => { setNavOpen(false); setCmd(true); }} />
          {navOpen && <div className="cv-scrim" style={{ zIndex: 'calc(var(--z-drawer) - 1)' }} onClick={() => setNavOpen(false)} />}
          <div className="content">
            <TopBar page={page} loc={loc} onLoc={chooseLoc} role={role} onRole={chooseRole} go={go} onMenu={() => setNavOpen(true)} onAsk={() => setAsk({})} tools={tools} />
            <main id="cv-main" className="scroll" ref={scrollRef} tabIndex={0} aria-label={CV_PAGES[page].title}>
              <OwnNote />
              <PageTabs page={page} />
              {/* Until the group's own data has loaded, the page and its agent are not drawn at all: what is underneath
                  would be the sample, hidden anyway (cv-pending), and working it out cost a phone seconds before the
                  restaurant's own page could start. */}
              {/* Every change found, added up once (lib/data/potential.js): the whole weekly prize leads every money page. */}
              {allowed && !pendingLoad && FULL_TOTAL_PAGES.has(page) && <FullTotal key={`total:${eng.room}:${eng.version}`} />}
              {allowed && !pendingLoad && <PageAgent key={`${eng.room}:${page}`} page={page} role={role} onOpen={(q, run, onYes) => (run && run.act.kind === 'approve' ? setApproval({ id: run.act.id, onOk: onYes }) : run && run.act.kind === 'go' ? (actHere(run.act.page) || go(run.act.page, run.act.goId ? { id: run.act.goId } : undefined, { why: true })) : setAsk({ q: q || '', run: run || null }))} />}
              {allowed && !pendingLoad && <JumpBar page={page} />}
              {pendingLoad ? <div className="cv-page" aria-busy="true"><span className="sr-only">Loading your restaurant’s data…</span></div> : <React.Fragment key={`${eng.room}-${eng.version}`}>{children}</React.Fragment>}
            </main>
          </div>
        </div>
      </div>
      </div>
      <HelpHost page={page} room={eng.room} roomName={CV_LOCS.find((x) => x.id === loc)?.short || null} pageTitle={CV_PAGES[page]?.title || 'this page'} />
      {cmd && <CommandPalette onClose={() => setCmd(false)} onGo={(p) => go(p)} onLoc={chooseLoc} />}
      {ask && <SousPanel onClose={() => setAsk(null)} go={go} role={role} tools={tools} page={page} first={ask.q || ''} run={ask.run || null} turns={sousTurns} setTurns={setSousTurns} onLoc={chooseLoc} onTheme={applyTheme} onSay={setSay} />}
      {say && <SayPanel key={say} kinds={SPOKEN_KINDS} first={say} onClose={() => setSay('')} />}
      {deriv && <DerivDrawer id={deriv} onClose={() => setDeriv(null)} />}
      {approval && (
        <ApprovalModal
          id={approval.id}
          eng={eng}
          onClose={() => setApproval(null)}
          onConfirm={(id) => {
            // Refused when this screen's last refresh failed: nothing is approved, the reason shows as a notice and the data reloads.
            if (engine.act('approvals', { ...(engine.saved('approvals') || {}), [id]: { at: new Date().toISOString() } }, { summary: `${cvApproval(id).title}: approved` }) === false) return false;
            approval.onOk && approval.onOk();
            void engine.createTask(id, cvApproval(id));
            showToast(`${cvApproval(id).title}: approved. The steps are on Today under "Being handled".`);
          }}
        />
      )}
      {toast && (
        <div className="cv-toast" role="status">
          <span className="tdot" />
          <span className="cv-small" style={{ flex: 1, lineHeight: 1.45 }}>
            {toast}
          </span>
          <button className="iconbtn" style={{ width: 26, height: 26 }} onClick={() => setToast(null)} aria-label="Dismiss">
            <Icon name="X" size={14} keep />
          </button>
        </div>
      )}
    </CvCtx.Provider>
  );
}
