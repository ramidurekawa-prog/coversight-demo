import { Icon } from '../../components/kit';
import { HoursToCover } from '../../components/site/HoursToCover';
import { MainActs, SiteLayout } from '../../components/site/SiteLayout';
import s from '../../components/site/site.module.css';
import { OFFER } from '../../lib/marketing/offer.js';
import { pageMeta, siteUrl } from '../../lib/marketing/site.js';
import { visitReach } from '../../server/visits';

/* The price: one plan, every price from lib/marketing/offer.js. */
export const metadata = pageMeta({
  path: '/pricing/',
  title: `Pricing: $${OFFER.founding} a month per location`,
  description: `One plan with everything included. First ${OFFER.freeDays} days free, then $${OFFER.founding} a month per location for the first ${OFFER.foundingCount} restaurants. Month to month.`,
});

const INCLUDED = [
  'Tonight’s servers, hour by hour, and next week’s schedule',
  'A forecast of guests and sales for each service',
  'Fixes for menu prices, supplier prices, food used, giveaways, tables, kitchen speed and delivery',
  'A check on every change you make, with a statement for your accountant',
  'Sous, who answers questions about your numbers',
  'Logins for your managers and your accountant',
];

const FAQ = [
  { q: 'What happens when the free days end?', a: `You choose. Say yes and the $${OFFER.founding} starts. Say no and you owe nothing.` },
  { q: 'Will I see proven savings in the first month?', a: 'No. The free month shows how close our calls were to what happened. Proving a saving takes weeks of your own days after a change is made.' },
  { q: `What happens after ${OFFER.holdMonths} months?`, a: `Your price moves to the regular $${OFFER.regular}, and we tell you at least 30 days before.` },
  { q: 'Do you take a cut of what I save?', a: 'No. You pay the monthly price and keep what you save.' },
  { q: 'Does Toast charge anything?', a: 'Toast has its own fees for some ways of sharing data. We’ll tell you which ones apply before you connect. Uploading export files works too.' },
  { q: 'I have more than one restaurant. Is there a group price?', a: 'Each location pays the same price today, and you see them side by side. If you run three or more, talk to us first.' },
  { q: 'Can I cancel?', a: 'Any month. You can export your data first, and we delete it when you ask.' },
];

/** The same price and answers, for search engines and assistants. Every value is ours, and "<" is escaped so none can close the tag. */
const jsonLd = () => JSON.stringify({
  '@context': 'https://schema.org',
  '@graph': [
    { '@type': 'SoftwareApplication', name: 'Coversight', applicationCategory: 'BusinessApplication', operatingSystem: 'Web', url: siteUrl(), offers: { '@type': 'Offer', price: String(OFFER.founding), priceCurrency: 'USD', url: `${siteUrl()}/pricing/`, description: `A month per location, for the first ${OFFER.foundingCount} restaurants, held ${OFFER.holdMonths} months. First ${OFFER.freeDays} days free. Regular price $${OFFER.regular}.` } },
    { '@type': 'FAQPage', mainEntity: FAQ.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) },
  ],
}).replace(/</g, '\\u003c');

export default function PricingPage() {
  const visits = visitReach().open;
  return (
    <SiteLayout path="/pricing/">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd() }} />
      <section className={`${s.wrap} ${s.pagehead}`}>
        <div className={s.stack} style={{ gap: 40, alignItems: 'stretch' }}>
          <div className={s.tight} style={{ gap: 16 }}>
            <h1 className={s.h1}>One price, everything included</h1>
            <p className={s.lede}>Try it free for {OFFER.freeDays} days on your own restaurant. Pay by the month after that, and stop when you like.</p>
          </div>
          <div className={`${s.panel} ${s.plan}`}>
            <div>
              <h2 className={s.h3}>Founding restaurants</h2>
              <p className={s.tight} style={{ margin: 0 }}><span className={s.big}>${OFFER.founding}</span><span className={s.p}>a month per location</span></p>
              <p className={s.p}>For the first {OFFER.foundingCount} restaurants. Your price is held for {OFFER.holdMonths} months from your first bill. After those {OFFER.foundingCount}, new restaurants pay ${OFFER.regular}.</p>
              <MainActs visits={visits} />
            </div>
            <div>
              <h2 className={s.h3}>What you get</h2>
              <ul className={s.checks}>{INCLUDED.map((t) => <li key={t}><Icon name="Check" size={20} color="currentColor" style={undefined} className="" />{t}</li>)}</ul>
              <p className={s.small}>There is no setup fee, and you can add as many people as you need.</p>
            </div>
          </div>
        </div>
      </section>

      <section className={s.sunken} aria-labelledby="p-worth">
        <div className={`${s.wrap} ${s.section} ${s.split}`} style={{ alignItems: 'center' }}>
          <div className={s.stack}>
            <h2 id="p-worth" className={s.h2}>What it costs in server hours</h2>
            <p className={s.p}>A quick way to judge the price: think of the last slow night, and how many hours you paid for that nobody needed.</p>
          </div>
          <HoursToCover monthly={OFFER.founding} />
        </div>
      </section>

      <section className={`${s.wrap} ${s.section}`} aria-labelledby="p-faq">
        <div className={s.stack} style={{ gap: 40, alignItems: 'stretch' }}>
          <h2 id="p-faq" className={s.h2}>Questions owners ask</h2>
          <div className={s.faq}>{FAQ.map((f) => <div key={f.q}><h3 className={s.h3}>{f.q}</h3><p className={s.p}>{f.a}</p></div>)}</div>
        </div>
      </section>
    </SiteLayout>
  );
}
