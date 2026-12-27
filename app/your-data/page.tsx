import { SiteLayout } from '../../components/site/SiteLayout';
import s from '../../components/site/site.module.css';
import { pageMeta } from '../../lib/marketing/site.js';

/* What happens to a restaurant's data, in plain words. Only what the app does today; the legal privacy policy is a
   separate page that Ramidu approves. */
export const metadata = pageMeta({
  path: '/your-data/',
  title: 'What happens to your restaurant’s data',
  description: 'What Coversight reads, who can see it, what it never does, and how to take your data out or have it deleted.',
});

const ANSWERS = [
  ['What do you read?', 'Orders, items sold, hours worked and, if you add them, invoices and counts. It comes from Toast, your scheduling tool or files you upload.'],
  ['Can you change anything in Toast?', 'No. Coversight drafts changes for a person to approve. Your team makes them in Toast or your schedule.'],
  ['Will you contact my guests or staff?', 'Never. Coversight talks only to the people you invite.'],
  ['Who can see my numbers?', 'The people you invite, and only what their role allows. You can limit a manager to one location. You can also require two-step sign-in for everyone.'],
  ['Does the free report upload my files?', 'No. Your browser reads them on your own computer. Nothing is sent to us or saved.'],
  ['Do you use AI?', 'Yes, for some answers and for reading photos of invoices. When it is on, the figures or photo needed go to our AI provider. Every number in an answer is checked against your records before you see it.'],
  ['Do other restaurants learn from my data?', 'Only if you say yes. It is off to start with. If you turn it on, what is shared has no name, dollars or prices, and you can turn it off again.'],
  ['Do you sell data?', 'No.'],
  ['How do I leave?', 'Export everything from Settings whenever you want. The owner can delete the restaurant and its data there too.'],
];

export default function YourDataPage() {
  return (
    <SiteLayout path="/your-data/">
      <section className={`${s.wrap} ${s.pagehead}`}>
        <div className={s.tight} style={{ gap: 16 }}>
          <h1 className={s.h1}>Your data stays yours</h1>
          <p className={s.lede}>What Coversight reads, who can see it, and how to take it back.</p>
        </div>
      </section>
      <section className={s.wrap} style={{ paddingBottom: 96 }} aria-label="Questions about your data">
        <div className={s.faq}>{ANSWERS.map(([q, a]) => <div key={q}><h2 className={s.h3}>{q}</h2><p className={s.p}>{a}</p></div>)}</div>
      </section>
    </SiteLayout>
  );
}
