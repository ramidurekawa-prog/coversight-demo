import { SiteLayout } from '../../components/site/SiteLayout';
import { VisitForm } from '../../components/site/VisitForm';
import s from '../../components/site/site.module.css';
import { pageMeta } from '../../lib/marketing/site.js';
import { visitReach } from '../../server/visits';

/* Where ads, emails and one-pagers point: ask for a ten-minute visit. The form shows only when a request would arrive. */
export const metadata = pageMeta({
  path: '/visit/',
  title: 'Ten minutes at your restaurant',
  description: 'We come by between lunch and dinner, show you how Coversight plans a night, and help you get your free report.',
});

export default function VisitPage() {
  const { open, phone } = visitReach();
  return (
    <SiteLayout path="/visit/">
      <section className={`${s.wrap} ${s.pagehead} ${s.split}`}>
        <div className={s.stack}>
          <h1 className={s.h1}>Ten minutes, at your restaurant</h1>
          <p className={s.lede}>We’ll stop by between lunch and dinner and show you how Coversight would staff a night. If you like it, we’ll help you get your files from Toast for the free report.</p>
          <p className={s.p}>We visit restaurants around the Bay Area. Farther away, we’ll do it by phone.</p>
          {phone && <p className={s.p}>Prefer to call or text? <a className={s.link} href={`tel:${phone.replace(/[^\d+]/g, '')}`}>{phone}</a></p>}
        </div>
        {open ? <VisitForm /> : (
          <div className={`${s.panel} ${s.form}`}>
            <h2 className={s.h3}>Visit requests open soon</h2>
            <p className={s.p}>Until then, you can look around a sample restaurant or run the free report on your own Toast files.</p>
            <div className={s.acts}><a className="btn btn-primary" href="/login/?step=look">Try the sample restaurant</a><a className="btn btn-secondary" href="/report/">Get your free report</a></div>
          </div>
        )}
      </section>
    </SiteLayout>
  );
}
