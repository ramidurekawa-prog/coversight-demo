import { Claim } from '../../components/claim-chip';
import { MainActs, SiteLayout } from '../../components/site/SiteLayout';
import s from '../../components/site/site.module.css';
import { OFFER } from '../../lib/marketing/offer.js';
import { pageMeta } from '../../lib/marketing/site.js';
import { visitReach } from '../../server/visits';

/* How a saving is proven, in an owner's words. Everything here is a rule the app already holds itself to: server/proof.ts
   (windows, guardrails, weekly re-checks), server/results.ts (locked results), lib/data/billing.js billable(). */
export const metadata = pageMeta({
  path: '/how-we-prove-it/',
  title: 'How we prove a change made you money',
  description: 'We compare your days after a change with similar days that didn’t change, count the low end of the range, and take the result back out if it slips.',
});

const STEPS = [
  ['Set the rules first', 'Before anything changes, the test says what will be measured, for how long, and what would stop it. Those rules can’t move once it starts.'],
  ['Compare like with like', 'A rainy Tuesday isn’t a sunny one. Your changed days are read against similar days in your own restaurant that didn’t change.'],
  ['Watch what could get worse', 'Fewer servers can mean slower tables. If tables, tickets or the average check slip past the limit, the saving doesn’t count.'],
  ['Count the low end', 'Every measurement is a range. We use the bottom of it, so the number your accountant sees is the cautious one.'],
  ['Keep checking', 'A saving that held in June can fade by August. Each one is checked again every week, and comes out of your total if it slips.'],
];

const WORDS = [
  ['est', 'We spotted it in your numbers. Nothing has changed yet.'],
  ['mod', 'Worked out from your own history, such as how a price change usually affects orders.'],
  ['sim', 'Replayed on days that already happened. Useful for judging us, and never counted as money made.'],
  ['book', 'Measured after a real change, at the low end. This is the only kind we call a saving.'],
] as const;

export default function HowWeProveItPage() {
  return (
    <SiteLayout path="/how-we-prove-it/">
      <section className={`${s.wrap} ${s.pagehead}`}>
        <div className={s.tight} style={{ gap: 16 }}>
          <h1 className={s.h1} style={{ maxWidth: '20ch' }}>How we know a change made you money</h1>
          <p className={s.lede}>Sales go up and down on their own. Before we call anything a saving, it has to beat your own ordinary days.</p>
        </div>
      </section>

      <section className={s.wrap} style={{ paddingBottom: 96 }} aria-label="The steps">
        <ol className={s.how}>{STEPS.map(([t, w]) => <li key={t}><h2 className={s.h3}>{t}</h2><p className={s.p}>{w}</p></li>)}</ol>
      </section>

      <section className={s.sunken} aria-labelledby="h-words">
        <div className={`${s.wrap} ${s.section} ${s.split}`}>
          <div className={s.stack}>
            <h2 id="h-words" className={s.h2}>Every dollar says how sure we are</h2>
            <p className={s.p}>Each one carries a label, so a good guess never passes for money in the bank. These are the four you’ll see most.</p>
          </div>
          <div className={s.panel}><ul className={s.rows}>{WORDS.map(([k, w]) => <li key={k} style={{ gridTemplateColumns: '116px minmax(0, 1fr)' }}><Claim k={k} /><span className={s.p}>{w}</span></li>)}</ul></div>
        </div>
      </section>

      <section className={`${s.wrap} ${s.section} ${s.split}`} aria-labelledby="h-limits">
        <h2 id="h-limits" className={s.h2}>What we can’t promise</h2>
        <div className={s.stack}>
          <p className={s.p}>Some changes have nothing fair to compare them with. We show you before and after for those, and leave them out of your savings.</p>
          <p className={s.p}>Your free {OFFER.freeDays} days won’t prove a saving either. They show how close our calls came to what really happened, so you can judge us before you change a thing.</p>
          <p className={s.p}>Once a result is recorded it can’t be edited, by you or by us. A correction is added as a new version, and the old one stays on file.</p>
          <MainActs visits={visitReach().open} />
        </div>
      </section>
    </SiteLayout>
  );
}
