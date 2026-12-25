import type { Metadata } from 'next';

import { Claim } from '../../components/claim-chip';
import { PublicLayout } from '../../components/public/PublicLayout';
import s from '../../components/public/public.module.css';

/* Coversight's public front page. Only what the product does today and what the offer is: no customer
   numbers, logos or quotes until real ones exist (CLAUDE.md: never fabricate business outcomes). */
export const metadata: Metadata = {
  title: 'Coversight · Staff every shift right, and see which changes paid',
  description: 'Coversight reads your Toast data, tells your manager what to change before each shift, and measures every change on your own days. Free report, free shadow month.',
};

const JOBS = [
  { name: 'Today', what: 'One short list before you open: what happened last night, what’s planned, and the one thing to fix first. Approve with a tap.' },
  { name: 'Service', what: 'Tonight’s guests by hour, and how many servers each hour needs. It says when to send someone home or call someone in, with your state’s pay rules checked.' },
  { name: 'This week', what: 'Sales, food cost and labor on one scorecard, green or red, with the best ready fix for each.' },
];

const STEPS = [
  { n: '1', title: 'Free report', what: 'Drop your Toast export. In minutes you see where money is leaking and what a smarter staffing call would have cost on your own past shifts.' },
  { n: '2', title: 'Free shadow month', what: 'Coversight runs on your data every day for 30 days and makes its calls. You change nothing and pay nothing.' },
  { n: '3', title: 'Live, and proven', what: 'Your manager approves changes. Each one is measured on your own days against a fair comparison. Only results that hold up are called savings.' },
];

const PLANS = [
  { name: 'Founding restaurant', price: '$249', note: 'a month per location, locked for 12 months. First 25 restaurants. Everything in Pro.', picked: true },
  { name: 'Core', price: '$349', note: 'a month per location. Today, Service, This week, findings and Covercast, the nightly forecast.' },
  { name: 'Pro', price: '$499', note: 'a month per location. Core plus every lever, approvals and proof of results.' },
];

export default function WelcomePage() {
  return (
    <PublicLayout right={<nav className={s.nav} aria-label="Coversight"><a href="/scorecard/">Scorecard</a><a href="/login/">Sign in</a></nav>}>
      <section className={s.hero}>
        <h1 className={s.display}>Staff every shift right, and see which changes actually paid</h1>
        <p className={s.sub}>Coversight reads your Toast data, tells your manager what to change before each shift, and measures every change on your own days. Built for sit-down restaurants that want to keep more of every dollar without more reports to read.</p>
        <div className={s.ctas}>
          <a className="btn btn-primary" href="/report/">Get your free report</a>
          <a className="btn btn-secondary" href="#how">How it works</a>
        </div>
        <p className={s.note}>No sign-up for the report. Your files are read in your browser and never uploaded.</p>
      </section>

      <section className="cv-col" style={{ gap: 12 }} aria-labelledby="w-jobs">
        <h2 id="w-jobs" className={s.h2}>Three screens your manager actually opens</h2>
        <div className={s.grid}>
          {JOBS.map((j) => (
            <article key={j.name} className="cv-card"><h3 className={s.h3}>{j.name}</h3><p className={s.p}>{j.what}</p></article>
          ))}
        </div>
        <p className={s.p}>Behind them, Coversight looks at labor, service speed, tables, menu prices, supplier prices and giveaways together, so a labor cut that would slow service and cost you guests is never recommended.</p>
      </section>

      <section className="cv-col" style={{ gap: 12 }} aria-labelledby="w-proof">
        <h2 id="w-proof" className={s.h2}>Every dollar says how sure we are</h2>
        <div className={s.grid}>
          <article className="cv-card"><Claim k="est" /><p className={s.p}>A leak found in your own numbers, before anything changed.</p></article>
          <article className="cv-card"><Claim k="sim" /><p className={s.p}>Replayed on your past days. Never counted as money made.</p></article>
          <article className="cv-card"><Claim k="book" label="Verified" /><p className={s.p}>Measured after a change, against a comparison, at the cautious end of the range. Only this is ever called savings.</p></article>
        </div>
        <p className={s.p}>Results are locked once written, so nobody can edit them later. You can export all of it. See how the forecast holds up on the public <a href="/scorecard/">scorecard</a>.</p>
      </section>

      <section id="how" className="cv-col" style={{ gap: 12 }} aria-labelledby="w-how">
        <h2 id="w-how" className={s.h2}>How it starts</h2>
        <ol className={s.steps}>
          {STEPS.map((st) => (
            <li key={st.n} className="cv-card"><span className={s.num}>Step {st.n}</span><h3 className={s.h3}>{st.title}</h3><p className={s.p}>{st.what}</p></li>
          ))}
        </ol>
      </section>

      <section className="cv-col" style={{ gap: 12 }} aria-labelledby="w-price">
        <h2 id="w-price" className={s.h2}>Price</h2>
        <div className={s.grid}>
          {PLANS.map((p) => (
            <article key={p.name} className={`cv-card ${p.picked ? s.picked : ''}`}>
              <h3 className={s.h3}>{p.name}</h3>
              <span className={s.price}>{p.price}</span>
              <p className={s.p}>{p.note}</p>
            </article>
          ))}
        </div>
        <p className={s.p}>The report and the first 30 days are free. No setup fee, month to month after that. Groups of 3 or more locations: ask us.</p>
      </section>

      <section className="cv-col" style={{ gap: 12 }} aria-labelledby="w-data">
        <h2 id="w-data" className={s.h2}>Your data stays yours</h2>
        <ul className={s.list}>
          <li>Export everything any time. We delete it when you ask.</li>
          <li>We never sell it. Learning from other restaurants, without your name and with no prices or dollars, is off unless you turn it on.</li>
          <li>Coversight never changes anything in Toast or your schedule by itself, and never contacts your guests or staff. A person approves every change.</li>
          <li>Built for Toast. Oracle Simphony connects with your own reporting account, and Square and Clover are on the way. Schedules come from 7shifts, Homebase, Sling or Square. No connection? Upload exports or type a day in.</li>
        </ul>
      </section>

      <section className="cv-card" aria-labelledby="w-start">
        <h2 id="w-start" className={s.h2}>Start with your own numbers</h2>
        <p className={s.p}>Five minutes with your Toast export shows whether Coversight is worth a month of your time.</p>
        <div className={s.ctas}><a className="btn btn-secondary" href="/report/">Get your free report</a></div>
      </section>
      <p className={s.foot}>Coversight · Bay Area, California · <a href="/scorecard/">Scorecard</a> · <a href="/login/">Sign in</a></p>
    </PublicLayout>
  );
}
