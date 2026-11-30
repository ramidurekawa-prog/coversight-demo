'use client';

import { CV_D, cvMoney, useCv } from '../core';
import { DenseChannels } from '../dense-sections';
import { AllGood, Bars, Chip, LeverPage, MoveCard, Notes, Playbook, SeeWhy, leverStyles as s, useLevers } from '../lever';

/* ================================================================ Delivery
 * What each way of selling leaves you. The headline is the Lever Check card's
 * (what delivery keeps of every $100); the one move is the delivery markup,
 * shown as a range because no delivery price here has ever moved. */
function CvChannels() {
  const cv = useCv();
  const lever = useLevers()('channels');
  const C = CV_D.chan;
  const dine = C.channels.find((c) => c.k === 'dine');
  const worst = [...C.delivery].filter((c) => c.sales > 0).sort((a, b) => a.per100 - b.per100)[0];
  const hasDelivery = C.delivery.some((c) => c.sales > 0);
  const offBy = C.total - CV_D.week.net;
  const fix = lever?.fix;
  const shown = C.channels.filter((c) => !c.none);
  const delSales = C.delivery.reduce((t, c) => t + c.sales, 0);
  const delPer100 = delSales ? (C.delivery.reduce((t, c) => t + c.contrib, 0) / delSales) * 100 : 0;
  const gap = dine ? Math.round(dine.per100) - Math.round(delPer100) : 0;
  const title = !hasDelivery ? 'No delivery sales this week'
    : gap > 0 ? `Delivery keeps ${cvMoney(gap)} less of every $100 than the dining room`
    : 'Delivery keeps as much as the dining room';

  return (
    <LeverPage name="Delivery" lever={lever} title={title}
      chips={<>
        {hasDelivery && <Chip icon="Bike">Delivery is {(C.deliveryShare * 100).toFixed(0)}% of sales</Chip>}
        {C.deliveryRefunds > 0 && <Chip tone="bad" icon="TriangleAlert">{cvMoney(Math.round(C.deliveryRefunds))} refunded this week</Chip>}
      </>}
      move={fix ? (
        <MoveCard page="channels" fix={fix} title="Charge 10% more on the delivery apps"
          why="Your delivery menu charges dine-in prices, but the apps keep a big cut. A small markup is normal on delivery."
          aim="It’s a range because no delivery price here has ever moved. A 6-week test, with takeout as the comparison, narrows it."
          cta="Review the markup" icon="Tag" onAct={() => cv.approve('delivery-markup')} />
      ) : (
        <AllGood title={hasDelivery ? 'Delivery is paying its way' : 'Nothing to fix here yet'}
          body={hasDelivery ? 'No change is worth testing right now. We’ll tell you here if the apps’ cut or refunds start to climb.' : 'When delivery orders show up in your sales, this page shows what each app really leaves you.'} />
      )}
      picture={<>
        <div className={s.picHead}><h3 className={s.picTitle}>What you keep from every $100</h3><span className={s.small}>This week, after food, app fees, packaging and refunds</span></div>
        <p className={s.picLead}>{worst && dine ? <>The same plate keeps <b className={s.badWord}>{cvMoney(Math.round(worst.per100))}</b> on {worst.name} and <b className={s.okWord}>{cvMoney(Math.round(dine.per100))}</b> in the dining room.</> : 'Every way you sell, side by side.'}</p>
        <Bars label="What each way of selling keeps from every $100" rows={shown.map((c) => ({ key: c.k, label: c.name, sub: `${cvMoney(Math.round(c.sales))} a week`, frac: Math.max(0, c.per100) / 100, text: `${cvMoney(Math.round(c.per100))} kept`, tone: c.per100 < 50 ? 'bad' : 'good' }))} />
        <div className={s.legend}><span><i className={s.lgOk} />Keeps $50 or more</span><span><i className={s.lgBad} />Keeps less than $50</span></div>
      </>}>
      <SeeWhy hint="Every cost by channel, month by month, how it’s worked out">
        <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Scrollable table">
          <table className="cv-table">
            <thead><tr><th>Channel</th><th className="r">Sales a week</th><th className="r">Orders</th><th className="r">Food</th><th className="r">App or card fees</th><th className="r">Packaging</th><th className="r">Refunds</th><th className="r">Left over</th></tr></thead>
            <tbody>
              {C.channels.map((c) => (
                <tr key={c.k}>
                  <td style={{ fontWeight: 600 }}>{c.name}</td>
                  <td className="r">{cvMoney(Math.round(c.sales))}</td>
                  <td className="r">{Math.round(c.orders)}</td>
                  <td className="r">{cvMoney(Math.round(c.food))}</td>
                  <td className="r">{cvMoney(Math.round(c.fees))} <span className="cv-xs cv-faint">{Math.round(c.fee * 1000) / 10}%</span></td>
                  <td className="r">{cvMoney(Math.round(c.packaging))}</td>
                  <td className="r">{cvMoney(c.refunds)}</td>
                  <td className="r" style={{ fontWeight: 600 }}>{cvMoney(Math.round(c.contrib))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {hasDelivery && worst && dine && (
          <Playbook
            tell={`Delivery orders keep about ${cvMoney(Math.round(worst.per100))} of every $100 after the apps take their cut, against ${cvMoney(Math.round(dine.per100))} dine-in. Refunds for missing items add ${cvMoney(Math.round(C.deliveryRefunds))} a week.`}
            fix="Raise delivery prices 10% on the apps. Separately, add a bag check at the pass for orders with changes, where most missing-item refunds start."
            check="A 6-week test with takeout as the comparison. Only the low end of what it measures is ever counted as saved." />
        )}
        <DenseChannels />
        <Notes>
          <li>Unmarked numbers come from the restaurant’s own data. What’s left is before staff pay.</li>
          {CV_D.room.fromToast && <li>Sales, orders and refunds are from your Toast data through {CV_D.room.fromToast.end}. App fees and packaging are standard rates until you add your delivery statements. <button className="cv-link" onClick={() => cv.go('inputs', { kind: 'channels' })}>Add statements</button></li>}
          {!CV_D.room.fromToast && <li>Have this week’s delivery statements? <button className="cv-link" onClick={() => cv.go('inputs', { kind: 'channels' })}>Add them</button> and the fees here become yours.</li>}
          {C.channels.some((c) => c.none) && <li>No sales in your data on: {C.channels.filter((c) => c.none).map((c) => c.name).join(', ')}.</li>}
          {Math.abs(offBy) > CV_D.week.net * 0.03 && <li>Channel sales add up to {cvMoney(Math.round(C.total))}, {cvMoney(Math.round(Math.abs(offBy)))} {offBy > 0 ? 'more' : 'less'} than the register’s sales this week. Hand-entered figures are shown as entered; check them against your statements.</li>}
        </Notes>
      </SeeWhy>
    </LeverPage>
  );
}

export { CvChannels };
