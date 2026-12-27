import { Claim } from '../../components/claim-chip';
import { BrandMark } from '../../components/screens/brand-mark';
import { MainActs, SiteLayout } from '../../components/site/SiteLayout';
import { Night } from '../../components/site/Night';
import s from '../../components/site/site.module.css';
import { OFFER } from '../../lib/marketing/offer.js';
import { leaks, nights, results, SAMPLE_NAME } from '../../lib/marketing/scene.js';
import { pageMeta } from '../../lib/marketing/site.js';
import { visitReach } from '../../server/visits';

/* Coversight's public front page. It shows the product on the sample restaurant (lib/marketing/scene.js, worked out by
   the app's own model and labelled a sample) and says only what the product does today. No customer numbers, logos or
   quotes until real ones exist (CLAUDE.md: never fabricate business outcomes). */
export const metadata = pageMeta({
  path: '/welcome/',
  title: 'How many servers do you need tonight?',
  description: `Coversight reads your Toast sales and shows your manager who to keep and who to send home, hour by hour. Then it checks whether the change paid. First ${OFFER.freeDays} days free.`,
});

const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const WORKS_WITH = [['toast', 'Toast'], ['7shifts', '7shifts'], ['homebase', 'Homebase'], ['sling', 'Sling']] as const;

/** One measured result on a dollar line: the guess before, the range measured after, and the low end that counts. */
function Measured({ r }: { r: ReturnType<typeof results>['held'] }) {
  const from = Math.floor((r.low - 60) / 50) * 50, to = Math.ceil((Math.max(r.high, r.estimate) + 40) / 50) * 50;
  const x = (v: number) => `${((v - from) / (to - from)) * 100}%`;
  return (
    <div className={s.scale} role="img" aria-label={`Expected ${usd(r.estimate)} a week. Measured ${usd(r.low)} to ${usd(r.high)}. ${usd(r.counted)} counts.`}>
      <span className={s.axis} />
      <span className={s.band} style={{ left: x(r.low), right: `calc(100% - ${x(r.high)})` }} />
      <span className={s.mark} style={{ left: x(r.estimate) }}>Expected {usd(r.estimate)}</span>
      <span className={`${s.mark} ${s.below}`} style={{ left: x(r.counted) }}>We count {usd(r.counted)}</span>
    </div>
  );
}

export default function WelcomePage() {
  const visits = visitReach().open;
  const { held, back } = results();
  return (
    <SiteLayout>
      <section className={`${s.wrap} ${s.hero}`}>
        <div className={s.stack}>
          <h1 className={s.h1}>How many servers do you need tonight?</h1>
          <p className={s.lede}>Coversight reads your Toast sales and shows your manager who to keep and who to send home, hour by hour. Then it checks whether the change really made you money.</p>
          <MainActs visits={visits} />
          <p className={s.small}>Free for the first {OFFER.freeDays} days, then ${OFFER.founding} a month per location.</p>
        </div>
        <Night nights={nights()} place={SAMPLE_NAME} />
      </section>

      <section className={s.sunken} aria-labelledby="w-leaks">
        <div className={`${s.wrap} ${s.section} ${s.split}`}>
          <div className={s.stack}>
            <h2 id="w-leaks" className={s.h2}>Then it goes after the rest of your costs</h2>
            <p className={s.p}>Supplier prices creep. A dish stays at last year’s price while the salmon goes up. Coversight reads your invoices, menu and orders, and puts the biggest fix first with what it could be worth.</p>
            <p className={s.p}>Your manager approves each change. Coversight never edits Toast or your schedule on its own.</p>
          </div>
          <div className={s.panel}>
            <div className={s.panelhead}><strong>Worth a look this week</strong><span className={s.small}>{SAMPLE_NAME}, sample</span></div>
            <ul className={s.rows}>
              {leaks().map((l) => (
                <li key={l.id}><span className={s.title}>{l.title}</span><span className={s.right}><span className={s.money}>{usd(l.weekly)} a week</span><Claim k={l.claim} /></span></li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className={s.ink} aria-labelledby="w-proof">
        <div className={`${s.wrap} ${s.section} ${s.split}`}>
          <div className={s.stack}>
            <h2 id="w-proof" className={s.h2}>Every change gets checked, including the ones that fail</h2>
            <p className={s.p}>After a change, Coversight compares your days with similar days that didn’t change. We count the low end of what we measure. If a result slips later, we take it back out.</p>
            <a className={s.link} href="/how-we-prove-it/">See how we prove it</a>
          </div>
          <div className={s.stack} style={{ gap: 40, alignItems: 'stretch' }}>
            <p className={s.small}>Two changes from the sample restaurant group</p>
            <div className={s.result}>
              <h3 className={s.h3}>{held.title}</h3>
              <p className={s.p}>Measured at {usd(held.low)} to {usd(held.high)} a week.</p>
              <Measured r={held} />
            </div>
            <div className={s.result}>
              <h3 className={s.h3}>{back.title}</h3>
              <p className={s.p}>Tables took {back.seen} minutes to turn, past the {back.limit}-minute limit set for the test. We took {usd(back.removed)} back out of the total.</p>
            </div>
          </div>
        </div>
      </section>

      <section className={`${s.wrap} ${s.section}`} aria-labelledby="w-start">
        <div className={s.stack} style={{ gap: 48, alignItems: 'stretch' }}>
          <h2 id="w-start" className={s.h2}>See it on your own numbers before you pay</h2>
          <ol className={s.steps}>
            <li><span className={s.pay}>Free</span><h3 className={s.h3}>A report from your past weeks</h3><p className={s.p}>Bring a Toast export and see where money is leaking. If you don’t have the files yet, <a className={s.link} href="/report/#files">here is how to get them</a>.</p></li>
            <li><span className={s.pay}>Free</span><h3 className={s.h3}>{OFFER.freeDays} days alongside your team</h3><p className={s.p}>Coversight makes its call before each shift and you run the floor your way. At the end you see how close it was.</p></li>
            <li><span className={s.pay}>${OFFER.founding} <small>a month per location</small></span><h3 className={s.h3}>Your manager starts using it</h3><p className={s.p}>Approve a change, and Coversight measures it. Stop any month. <a className={s.link} href="/pricing/">What’s included</a></p></li>
          </ol>
          <div className={s.tight}>
            <p className={s.small}>Reads sales from Toast and schedules from 7shifts, Homebase or Sling. You can also upload files or type a day in.</p>
            <ul className={s.logos}>{WORKS_WITH.map(([id, name]) => <li key={id}><BrandMark id={id} name={name} />{name}</li>)}</ul>
          </div>
        </div>
      </section>

      <section className={s.sunken} aria-labelledby="w-visit">
        <div className={`${s.wrap} ${s.section}`}>
          <div className={s.stack}>
            <h2 id="w-visit" className={s.h2}>{visits ? 'Ten minutes, between lunch and dinner' : 'Start with last month’s numbers'}</h2>
            <p className={s.lede}>{visits ? 'If you’re in the Bay Area, we’ll come to you, show you tonight’s plan on the sample restaurant and help you get your files from Toast.' : 'The free report reads your Toast export in your own browser. Your files are never uploaded.'}</p>
            <MainActs visits={visits} />
          </div>
        </div>
      </section>
    </SiteLayout>
  );
}
