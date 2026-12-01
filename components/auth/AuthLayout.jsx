import s from './auth.module.css';

/** Every sign-in screen: the Coversight mark and one centered form column, on every screen size. */
export function AuthLayout({ children }) {
  return (
    <div className={s.page}>
      <main className={s.formSide}>
        <div className={s.column}>
          <a className={s.brand} href="/">
            <picture><source srcSet="/brand-mark-persimmon.webp" type="image/webp" /><img src="/brand-mark-persimmon-96.png" alt="" width="30" height="30" /></picture>
            Coversight
          </a>
          {children}
        </div>
      </main>
    </div>
  );
}
