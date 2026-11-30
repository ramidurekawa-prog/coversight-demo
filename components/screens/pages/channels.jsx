'use client';

import { CV_D, cvMoney, useCv } from '../core';
import { DenseChannels } from '../dense-sections';
import { AllGood, Bars, BigFig, Call, Key, LeverPage, Notes, useLevers } from '../lever';

/* ================================================================ Delivery
 * What each way of selling leaves you. The figure is the Lever Check card's
 * (what delivery keeps of every $100); the call is the delivery markup, shown
 * as a range because no delivery price here has ever moved. */
function CvChannels() {
  const cv = useCv();
  const lever = useLevers()('channels');
  const C = CV_D.chan;
  const dine = C.channels.find((c) => c.k === 'dine');
  const hasDelivery = C.delivery.some((c) => c.sales > 0);
  const delSales = C.delivery.reduce((t, c) => t + c.sales, 0);
  const delPer100 = delSales ? (C.delivery.reduce((t, c) => t + c.contrib, 0) / delSales) * 100 : 0;
  const gap = dine ? Math.round(dine.per100) - Math.round(delPer100) : 0;
  const offBy = C.total - CV_D.week.net;
  const fix = lever?.fix;
  const shown = C.channels.filter((c) => !c.none);
  const title = !hasDelivery ? 'No delivery sales this week'
    : gap > 0 ? `Delivery keeps ${cvMoney(gap)} less of every $100 than the dining room`
    : 'Delivery keeps as much as the dining room';

  return (
    <LeverPage name="Delivery" lever={lever} title={title}
      call={fix
        ? <Call page="channels" fix={fix} title="Charge 10% more on the delivery apps" line="The apps take a big cut, but your delivery menu charges dining-room prices." cta="Review the 10% markup" icon="Tag" onAct={() => cv.approve('delivery-markup')} />
        : <AllGood title={hasDelivery ? 'Delivery is paying its way' : 'Nothing to do here yet'} line={hasDelivery ? 'We’ll tell you if the apps’ cut or refunds start to climb.' : 'When delivery orders show up, this page shows what each app leaves you.'} />}
      picTitle="What you keep from every $100" picSub="This week, after food, app fees, packaging and refunds"
      picture={<>
        {lever?.big && <BigFig value={lever.big.value} label="kept from every $100 of delivery" claim={lever.big.claim} />}
        <Bars label="What each way of selling keeps from every $100" rows={shown.map((c) => ({ key: c.k, label: c.name, frac: Math.max(0, c.per100) / 100, text: cvMoney(Math.round(c.per100)), tone: c.per100 < 50 ? 'bad' : 'good' }))} />
        <Key items={[['ok', 'Keeps $50 or more'], ['bad', 'Keeps less than $50']]} />
      </>}
      detailHint="Every cost by channel, refunds, month by month">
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
      <DenseChannels />
      <Notes>
        {hasDelivery && <li>Delivery is {(C.deliveryShare * 100).toFixed(0)}% of sales. Refunds for missing or wrong items cost {cvMoney(Math.round(C.deliveryRefunds))} this week; a bag check at the pass catches most of them.</li>}
        {fix && <li>The markup is a range because no delivery price here has ever moved. A 6-week test, with takeout as the comparison, narrows it. Only the low end of what it measures is ever counted as saved.</li>}
        <li>Unmarked numbers come from the restaurant’s own data. What’s left is before staff pay.</li>
        {CV_D.room.fromToast && <li>Sales, orders and refunds are from your Toast data through {CV_D.room.fromToast.end}. App fees and packaging are standard rates until you add your delivery statements.</li>}
        <li><button className="cv-link" onClick={() => cv.go('inputs', { kind: 'channels' })}>Add your delivery statements</button> and the fees here become yours.</li>
        {C.channels.some((c) => c.none) && <li>No sales in your data on: {C.channels.filter((c) => c.none).map((c) => c.name).join(', ')}.</li>}
        {Math.abs(offBy) > CV_D.week.net * 0.03 && <li>Channel sales add up to {cvMoney(Math.round(C.total))}, {cvMoney(Math.round(Math.abs(offBy)))} {offBy > 0 ? 'more' : 'less'} than the register’s sales this week. Hand-entered figures are shown as entered.</li>}
      </Notes>
    </LeverPage>
  );
}

export { CvChannels };
