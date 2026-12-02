import { Icon } from '../kit';
import s from './auth.module.css';

/** An invite that no longer works: what happened and what to do next. */
export function InviteProblemView({ text }) {
  return (
    <>
      <div>
        <h1 className={s.heading}>This invite can’t be used</h1>
        <p className={s.lede}>{text}</p>
      </div>
      <a className={s.primary} href="/login/" style={{ textDecoration: 'none' }}>Go to sign in</a>
      <p className={s.small}><Icon name="Info" size={12} /> Already in the group? Sign in as usual.</p>
    </>
  );
}
