import s from './public.module.css';

/**
 * A page anyone may open, outside the app: the Coversight mark and one column. No app data is loaded.
 * @param {{ right?: import('react').ReactNode, children?: import('react').ReactNode }} props
 */
export function PublicLayout({ right = null, children }) {
  return (
    <div className={s.page}>
      <header className={s.top}>
        <a className={s.brand} href="/welcome/">
          <picture><source srcSet="/brand-mark-persimmon.webp" type="image/webp" /><img src="/brand-mark-persimmon-96.png" alt="" width="30" height="30" /></picture>
          Coversight
        </a>
        {right}
      </header>
      <main className={s.main}>{children}</main>
    </div>
  );
}
