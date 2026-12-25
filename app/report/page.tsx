import type { Metadata } from 'next';

import { FreeReport } from '../../components/public/FreeReport';
import { PublicLayout } from '../../components/public/PublicLayout';
import s from '../../components/public/public.module.css';

/* The free Profitability Audit (lib/data/audit.js), open to anyone: worked out in the visitor's browser, nothing uploaded. */
export const metadata: Metadata = {
  title: 'Free profitability report from your Toast data · Coversight',
  description: 'Drop your Toast data export and see where your restaurant loses money on labor and service. Worked out in your browser; nothing is uploaded.',
};

export default function ReportPage() {
  return (
    <PublicLayout right={<nav className={s.nav} aria-label="Coversight"><a href="/welcome/">How it works</a><a href="/login/">Sign in</a></nav>}>
      <section className={s.hero}>
        <h1 className={s.display}>See where your restaurant loses money, from your own Toast data</h1>
        <p className={s.sub}>Free, no sign-up. You get a short report: our numbers checked against your Toast totals, where money is leaking on labor and service, and what a smarter staffing call would have cost on your own past shifts.</p>
      </section>
      <FreeReport />
    </PublicLayout>
  );
}
