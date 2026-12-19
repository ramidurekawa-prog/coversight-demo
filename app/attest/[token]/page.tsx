import type { Metadata } from 'next';

import { Claim } from '../../../components/claim-chip';
import { AttestForm } from '../../../components/public/AttestForm';
import { PublicLayout } from '../../../components/public/PublicLayout';
import s from '../../../components/public/public.module.css';
import { loadAttestation } from '../../../server/attest';
import { getDb, hasDatabase } from '../../../server/db/client';

/* An outside accountant's one-time link (lib/data/attest.js): the restaurant's approved savings statement for
   one month, exactly as approved, and their answer. No sign-in; the link is the key, and it shows nothing else. */
export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Savings statement · Coversight', robots: { index: false, follow: false } };

const usd = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const month = (p: string) => new Date(`${p}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

const CLOSED: Record<string, string> = {
  expired: 'This link has expired. Ask the restaurant to send a new one.',
  superseded: 'The restaurant changed this month’s statement after sending it, so this one can no longer be signed. Ask them for the new one.',
};

export default async function AttestPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const found = hasDatabase() ? await loadAttestation(getDb(), token).catch(() => null) : null;
  if (!found) {
    return (
      <PublicLayout>
        <h1 className={s.h1}>This link is not open</h1>
        <p className={s.sub}>It may have been replaced by a newer one. Ask the restaurant to send the link again.</p>
      </PublicLayout>
    );
  }
  const st = found.statement;
  const d = found.decision;
  return (
    <PublicLayout right={<span className="cv-xs cv-muted">Statement <span className={s.code}>{found.code}</span></span>}>
      <section>
        <h1 className={s.h1}>{st.group}: savings statement, {month(st.period)}</h1>
        <p className={s.sub}>The restaurant asks you, as an accountant outside it, to check these savings against its books and sign off, or decline and say why. This is a review of these figures, not an audit, and it does not ask for an opinion on the restaurant’s financial statements.</p>
      </section>
      <article className="cv-card">
        <div className={s.big}><span className="cv-fig lg">{usd(st.totals.reconciledCents)}</span><span className="cv-small cv-muted">counted for {month(st.period)}, matched to the books</span><Claim k="book" /></div>
        <dl className={s.stats}>
          <div><dt>Measured</dt><dd>{usd(st.totals.measuredCents)}</dd></div>
          <div><dt>Not in the books, not counted</dt><dd>{usd(st.totals.notInBooksCents)}</dd></div>
          <div><dt>Savings</dt><dd>{st.lines.length}</dd></div>
        </dl>
        <p className={s.note}>{st.rule} Approved inside the group{st.approvedBy ? ` by ${st.approvedBy}` : ''}{st.approvedAt ? ` on ${day(st.approvedAt)}` : ''}{st.approval ? `, version ${st.approval}` : ''}.</p>
      </article>
      <section className="cv-card flush">
        <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Each saving">
          <table className="cv-table">
            <thead><tr><th>Saving</th><th>Location</th><th>How it was measured</th><th className="r">Days</th><th className="r">Measured</th><th className="r">Books show</th><th className="r">Counted</th></tr></thead>
            <tbody>
              {st.lines.map((l: { title: string; room: string; method: string; days: number; measuredCents: number; booksCents: number | null; countedCents: number }, i: number) => (
                <tr key={i}>
                  <td style={{ fontWeight: 600 }}>{l.title}</td><td>{l.room}</td><td className="cv-small">{l.method}</td><td className="r">{l.days}</td>
                  <td className="r">{usd(l.measuredCents)}</td><td className="r">{l.booksCents == null ? 'not entered' : usd(l.booksCents)}</td><td className="r" style={{ fontWeight: 600 }}>{usd(l.countedCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {found.state === 'signed' && d ? (
        <article className="cv-card" data-attest-state="signed">
          <div className="cv-card-head"><span className="cv-h4">Signed off</span><Claim k="book" label="Independent review" /></div>
          <p className="cv-small" style={{ margin: 0 }}>{d.name}{d.firm ? `, ${d.firm}` : ''}{d.credential ? ` (${d.credential})` : ''}, on {day(d.at)}. Statement {found.code}.</p>
          {d.note && <p className="cv-small cv-muted" style={{ margin: 0 }}>{d.note}</p>}
        </article>
      ) : found.state === 'declined' && d ? (
        <article className="cv-card" data-attest-state="declined">
          <span className="cv-h4">Declined</span>
          <p className="cv-small" style={{ margin: 0 }}>{d.name}{d.firm ? `, ${d.firm}` : ''}, on {day(d.at)}: {d.note}</p>
        </article>
      ) : CLOSED[found.state ?? ''] ? (
        <article className="cv-card" data-attest-state={found.state ?? ''}><p className="cv-small" style={{ margin: 0 }}>{CLOSED[found.state ?? '']}</p></article>
      ) : (
        <AttestForm token={token} />
      )}
      <p className={s.note}>{found.state === 'requested' ? `Open until ${day(found.expiresAt)}. ` : ''}The statement code is made from the statement’s contents, so the same code always means these exact lines.</p>
    </PublicLayout>
  );
}
