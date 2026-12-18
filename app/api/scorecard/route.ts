// The public scorecard as data (the page is /scorecard): the backtest summary and the live half, floors applied.
// No sign-in; nothing in it names or can single out a restaurant. Not cached by the network (no API route is);
// server/scorecard.ts keeps the live half in memory for a few minutes.
import backtest from '../../../lib/data/scorecard/backtest.json';
import { backtestSummary } from '../../../lib/data/scorecard.js';
import { publicScorecard } from '../../../server/scorecard';

export const dynamic = 'force-dynamic';

export async function GET() {
  const { perStore: _p, ...covercast } = backtestSummary(backtest).covercast ?? { perStore: null };
  const bt = backtestSummary(backtest);
  return Response.json({ backtest: { ...bt, covercast: bt.covercast ? covercast : null }, live: await publicScorecard() }, { headers: { 'Cache-Control': 'no-store' } });
}
