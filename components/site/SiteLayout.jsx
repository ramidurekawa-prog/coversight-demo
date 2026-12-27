import s from './site.module.css';

const PAGES = [
  { path: '/how-we-prove-it/', name: 'How we prove it' },
  { path: '/pricing/', name: 'Pricing', always: true },
  { path: '/your-data/', name: 'Your data' },
];

/**
 * The public website's frame: the mark, four links, the page, the foot. No app data is loaded.
 * @param {{ path?: string, children?: import('react').ReactNode }} props `path`: the page in view.
 */
export function SiteLayout({ path = '', children }) {
  const here = (p) => (p === path ? { 'aria-current': /** @type {const} */ ('page') } : {});
  return (
    <div className={s.page}>
      <a className={s.skip} href="#main">Skip to the page</a>
      <header className={`${s.wrap} ${s.top} ${s.noprint}`}>
        <a className={s.brand} href="/welcome/">
          <picture><source srcSet="/brand-mark-persimmon.webp" type="image/webp" /><img src="/brand-mark-persimmon-96.png" alt="" width="30" height="30" /></picture>
          Coversight
        </a>
        <nav className={s.nav} aria-label="Coversight">
          {PAGES.map((p) => <a key={p.path} className={p.always ? undefined : s.wide} href={p.path} {...here(p.path)}>{p.name}</a>)}
          <a href="/login/">Sign in</a>
        </nav>
      </header>
      <main id="main">{children}</main>
      <footer className={`${s.footer} ${s.noprint}`}><div className={`${s.wrap} ${s.foot}`}>
        <span>Coversight, Bay Area, California</span>
        <nav aria-label="More">
          {PAGES.map((p) => <a key={p.path} href={p.path}>{p.name}</a>)}
          <a href="/report/">Free report</a>
          <a href="/login/?step=look">Sample restaurant</a>
        </nav>
      </div></footer>
    </div>
  );
}

/**
 * The one thing a page asks for: a visit when requests can be received (server/visits.ts), else the free report.
 * @param {{ visits: boolean, plain?: boolean }} props `plain`: no filled button, where the page already shows one.
 */
export function MainActs({ visits, plain = false }) {
  const kind = plain ? 'btn btn-secondary' : 'btn btn-primary';
  return (
    <div className={s.acts}>
      <a className={kind} href={visits ? '/visit/' : '/report/'}>{visits ? 'Have us stop by' : 'Get your free report'}</a>
      <a className="btn btn-secondary" href="/login/?step=look">Try the sample restaurant</a>
    </div>
  );
}
