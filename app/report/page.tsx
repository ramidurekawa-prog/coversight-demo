import { FreeReport } from '../../components/public/FreeReport';
import { SiteLayout } from '../../components/site/SiteLayout';
import s from '../../components/site/site.module.css';
import { pageMeta } from '../../lib/marketing/site.js';
import { visitReach } from '../../server/visits';

/* The free report (lib/data/audit.js), open to anyone: worked out in the visitor's browser, nothing uploaded. */
export const metadata = pageMeta({
  path: '/report/',
  title: 'Free report from your Toast data',
  description: 'Drop your Toast data export and see where your restaurant loses money on labor and service. It runs in your browser, and nothing is uploaded.',
});

export default function ReportPage() {
  return (
    <SiteLayout path="/report/">
      <section className={`${s.wrap} ${s.pagehead} ${s.noprint}`}>
        <div className={s.tight} style={{ gap: 16 }}>
          <h1 className={s.h1} style={{ maxWidth: '22ch' }}>See where your restaurant is losing money</h1>
          <p className={s.lede}>Drop in your Toast export. You’ll see the biggest leaks, a week of totals to check against Toast, and how we would have staffed your past shifts.</p>
        </div>
      </section>
      <div className={s.wrap} style={{ display: 'flex', flexDirection: 'column', gap: 48, paddingBottom: 96 }}><FreeReport visits={visitReach().open} /></div>
    </SiteLayout>
  );
}
