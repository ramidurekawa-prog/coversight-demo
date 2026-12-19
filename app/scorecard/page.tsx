import type { Metadata } from 'next';

import { Claim } from '../../components/claim-chip';
import { PublicLayout } from '../../components/public/PublicLayout';
import s from '../../components/public/public.module.css';
import backtest from '../../lib/data/scorecard/backtest.json';
import { backtestSummary, LIVE_FLOOR, scorecardOpen } from '../../lib/data/scorecard.js';
import { publicScorecard } from '../../server/scorecard';

/* The public scorecard (lib/data/scorecard.js): forecast accuracy and proven savings across restaurants, with
   what was tested on past receipts kept apart from what real restaurants measured. Anyone may open it. */
export const dynamic = 'force-dynamic';
/* Listed by search engines only once proven savings stand on LIVE_FLOOR real restaurants (scorecardOpen); until then, not. */
export async function generateMetadata(): Promise<Metadata> {
  const open = scorecardOpen(await publicScorecard().catch(() => null));
  return { title: 'Scorecard · Coversight', description: 'How accurate Coversight’s forecast is and what its proven savings add up to, with every figure labelled by how it was measured.', robots: { index: open, follow: open } };
}

type Bt = ReturnType<typeof backtestSummary>;
const pct = (x: number | null | undefined) => (x == null ? 'n/a' : `${x}%`);
const usd = (cents: number) => `$${Math.round(cents / 100).toLocaleString('en-US')}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** Each store's day-ahead miss: Covercast (filled dot) against the usual-night guess (open ring), one row per store, best first. */
function StoreChart({ rows }: { rows: { store: number; wape: number; usualWape: number }[] }) {
  const sorted = [...rows].sort((a, b) => a.wape - b.wape);
  const max = Math.ceil(Math.max(...sorted.flatMap((r) => [r.wape, r.usualWape])) / 5) * 5;
  const W = 880, left = 64, right = 16, row = 14, top = 8, H = top + sorted.length * row + 28;
  const x = (v: number) => left + ((W - left - right) * v) / max;
  const ticks = Array.from({ length: max / 5 + 1 }, (_, i) => i * 5);
  return (
    <figure style={{ margin: 0 }}>
      <svg className={s.chart} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Day-ahead miss at each of ${sorted.length} stores: Covercast against the usual-night guess. Covercast is lower at ${sorted.filter((r) => r.wape < r.usualWape).length}.`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={top - 4} y2={H - 24} stroke="var(--border)" />
            <text x={x(t)} y={H - 8} fontSize="12" textAnchor="middle" fill="var(--fg-2)">{t}%</text>
          </g>
        ))}
        {sorted.map((r, i) => {
          const y = top + i * row + row / 2;
          return (
            <g key={r.store}>
              <text x={left - 8} y={y + 4} fontSize="12" textAnchor="end" fill="var(--fg-2)">Store {r.store}</text>
              <line x1={x(Math.min(r.wape, r.usualWape))} x2={x(Math.max(r.wape, r.usualWape))} y1={y} y2={y} stroke="var(--fg-3)" strokeWidth="1.5" />
              <circle cx={x(r.usualWape)} cy={y} r="4" fill="var(--surface)" stroke="var(--fg-3)" strokeWidth="1.5"><title>{`Store ${r.store}, usual-night guess: ${r.usualWape}%`}</title></circle>
              <circle cx={x(r.wape)} cy={y} r="4.5" fill="var(--fg-1)"><title>{`Store ${r.store}, Covercast: ${r.wape}%`}</title></circle>
            </g>
          );
        })}
      </svg>
      <figcaption className={s.legend}>
        <span><span className={s.key} style={{ background: 'var(--fg-1)' }} />Covercast</span>
        <span><span className={s.key} style={{ border: '1.5px solid var(--fg-3)' }} />Usual-night guess</span>
        <span>Typical miss a day ahead (lower is better)</span>
      </figcaption>
    </figure>
  );
}

export default async function ScorecardPage() {
  const bt: Bt = backtestSummary(backtest);
  const live = await publicScorecard();
  const cc = bt.covercast, pl = bt.pricelab;
  /* A live figure shows only once it is built from LIVE_FLOOR restaurants; below that its card is left out, not shown as zero. */
  const liveForecast = !!live?.database && !!live.forecast?.shown;
  const liveSavings = scorecardOpen(live);
  const liveStatements = !!live?.database && (live.statements?.groups ?? 0) >= LIVE_FLOOR;
  return (
    <PublicLayout>
      <section>
        <h1 className={s.h1}>How well Coversight’s numbers hold up</h1>
        <p className={s.sub}>Every figure here is worked out, not typed. What we tested on real restaurants’ past receipts is kept apart from what restaurants using Coversight have measured.</p>
        {!liveForecast && !liveSavings && <p className="cv-small cv-muted" data-scorecard="live-pending" style={{ margin: 0 }}>Results from restaurants using Coversight are added here once {LIVE_FLOOR} restaurants each have them, so no single restaurant can be read from them. Until then, everything below was tested on past receipts.</p>}
      </section>

      <section className="cv-col" style={{ gap: 12 }} aria-labelledby="sc-fc">
        <h2 id="sc-fc" className={s.h2}>Forecast accuracy</h2>
        <div className={s.grid}>
          {cc && (
            <article className="cv-card" data-scorecard="backtest-forecast">
              <div className="cv-card-head"><span className="cv-h4">Tested on past receipts</span><Claim k="sim" /></div>
              <div className={s.big}><span className="cv-fig lg">{pct(cc.wape)}</span><span className="cv-small cv-muted">typical miss a day ahead, against {pct(cc.usualWape)} for the usual-night guess</span></div>
              <dl className={s.stats}>
                <div><dt>Stores where it won</dt><dd>{cc.beat} of {cc.stores}</dd></div>
                <div><dt>Days within 10%</dt><dd>{pct(cc.within10)}</dd></div>
                <div><dt>Days within 20%</dt><dd>{pct(cc.within20)}</dd></div>
                <div><dt>80% range held</dt><dd>{pct(cc.range80)}</dd></div>
              </dl>
              <p className={s.note}>{plural(cc.days, 'day')} it never saw, scored a day ahead. Medians across stores. {bt.method?.covercast}</p>
            </article>
          )}
          {liveForecast && (
            <article className="cv-card" data-scorecard="live-forecast">
              <div className="cv-card-head"><span className="cv-h4">Live at restaurants</span><Claim k="obs" /></div>
              <div className={s.big}><span className="cv-fig lg">{pct(live!.forecast.wape)}</span><span className="cv-small cv-muted">typical miss a day ahead, forecasts as issued each night</span></div>
              <dl className={s.stats}>
                <div><dt>Restaurants</dt><dd>{live!.forecast.restaurants}</dd></div>
                <div><dt>80% range held</dt><dd>{pct(live!.forecast.coverage)}</dd></div>
              </dl>
              <p className={s.note}>Each night’s forecast is kept as it was made, then scored once the day is in the restaurant’s own sales. It is never re-made after the fact.</p>
            </article>
          )}
        </div>
        {cc && <article className="cv-card"><div className="cv-card-head"><span className="cv-h4">Store by store</span><Claim k="sim" /></div><StoreChart rows={cc.perStore} /></article>}
      </section>

      <section className="cv-col" style={{ gap: 12 }} aria-labelledby="sc-sv">
        <h2 id="sc-sv" className={s.h2}>Proven savings</h2>
        <div className={s.grid}>
          {liveSavings && (
            <article className="cv-card" data-scorecard="live-savings">
              <div className="cv-card-head"><span className="cv-h4">Verified at restaurants</span><Claim k="book" /></div>
              <div className={s.big}><span className="cv-fig lg">{usd(live!.savings.perRestaurantWeeklyCents!)}</span><span className="cv-small cv-muted">a week per restaurant, at the cautious end, across {plural(live!.savings.restaurants, 'restaurant')}</span></div>
              <dl className={s.stats}>
                <div><dt>Tests closed</dt><dd>{live!.tests.closed}</dd></div>
                <div><dt>Held up</dt><dd>{live!.tests.verified}</dd></div>
                <div><dt>Not proven</dt><dd>{live!.tests.rejected}</dd></div>
                <div><dt>Reversed later</dt><dd>{live!.tests.reversed}</dd></div>
              </dl>
              <p className={s.note}>A saving counts only after a test against a comparison picked ahead of time: matched restaurants, the guests who came, or the restaurant’s own alternating days. It counts at the cautious end of what was measured, is re-checked every week, and comes off if it slips. Tests that failed are counted here too.</p>
            </article>
          )}
          {pl && (
            <article className="cv-card" data-scorecard="backtest-prices">
              <div className="cv-card-head"><span className="cv-h4">Price changes, predicted on past receipts</span><Claim k="sim" /></div>
              <div className={s.big}><span className="cv-fig lg">{pct(pl.err)}</span><span className="cv-small cv-muted">typical miss on what sold after a price change, against {pct(pl.naiveErr)} for “same as last week”</span></div>
              <dl className={s.stats}>
                <div><dt>Price changes</dt><dd>{pl.changes.toLocaleString('en-US')}</dd></div>
                <div><dt>Closer than last week</dt><dd>{pct(pl.beatShare)}</dd></div>
                <div><dt>Range held</dt><dd>{pct(pl.inside)}</dd></div>
              </dl>
              <p className={s.note}>{bt.method?.pricelab} Medians across {plural(pl.stores, 'store')}.</p>
            </article>
          )}
        </div>
      </section>

      <section className="cv-col" style={{ gap: 12 }} aria-labelledby="sc-out">
        <h2 id="sc-out" className={s.h2}>Independent review</h2>
        <article className="cv-card" data-scorecard="statements">
          {liveStatements && <div className={s.big}><span className="cv-fig lg">{live!.statements.signed}</span><span className="cv-small cv-muted">monthly savings statements reviewed by an accountant outside the restaurant{live!.statements.declined ? `, ${live!.statements.declined} declined` : ''}</span></div>}
          <p className={s.note}>Each month the restaurant’s own controller matches every saving to the books. Then an accountant with no stake in the restaurant or in Coversight’s fee can review the same statement and sign off, or decline and say why. Declines are counted too. It is a review, not an audit.</p>
        </article>
      </section>

      <footer className={s.foot}>
        Past receipts: {bt.source?.name}, {bt.source?.years} ({bt.source?.cite}, {bt.source?.license}). These are quick-serve stores, not sit-down restaurants, and their “covers” are {bt.source?.covers}, so read them as how the math holds up on real, messy data, not as a promise for any one restaurant. Run {bt.run}. Live figures are read from restaurants using Coversight, never the sample group, and updated every few minutes.
      </footer>
    </PublicLayout>
  );
}
