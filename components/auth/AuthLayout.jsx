import { Icon } from '../kit';
import s from './auth.module.css';

/* The claim a figure carries, with its icon (never colour alone). Same words as components/screens/core.jsx. */
const CLAIM = {
  est: ['Estimated', 'CircleDashed'], mod: ['Modeled', 'Sigma'], cau: ['Causal', 'GitCompareArrows'],
  book: ['Bookable', 'BadgeCheck'], obs: ['Observed', 'Eye'], none: ['No claim', 'Ban'],
};

function SampleCard({ card }) {
  if (!card) return null;
  const [label, icon] = CLAIM[card.claim] || CLAIM.none;
  return (
    <figure className={s.card} aria-label="A card from the sample restaurant's Today page" style={{ margin: 0 }}>
      <div className={s.cardHead}>
        <span className={s.cardRoom}>Today · {card.room}</span>
        <span className={s.sampleTag}><Icon name="FlaskConical" size={12} />Sample restaurant</span>
      </div>
      <p className={s.cardTitle}>{card.title}</p>
      <p className={s.cardBody}>{card.body}</p>
      <div className={s.cardFoot}>
        {card.value && <span className={s.cardValue}>{card.value}</span>}
        <span className={`cv-claim ${card.claim}`}><Icon name={icon} size={12} />{label}</span>
        <span className={s.cardAction} aria-hidden="true">Review</span>
      </div>
    </figure>
  );
}

/** Every sign-in screen: the form column on the left, the navy panel on the right (desktop only). */
export function AuthLayout({ card, children }) {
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
      <aside className={s.panel} aria-label="What Coversight does">
        <div className={s.panelInner}>
          <p className={s.panelLine}>Find the money. Prove it worked.</p>
          <SampleCard card={card} />
          {card && <p className={s.panelNote}>Shown from the Rosewood sample group, a made-up restaurant. Your own numbers appear once your data is in.</p>}
        </div>
      </aside>
    </div>
  );
}
