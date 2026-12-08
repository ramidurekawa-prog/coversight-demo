// Supplier prices, read from one derived room (deriveRoom). Pure: the page
// draws what this returns, and tests/page-purchasing.test.js checks it on the
// sample and on rooms on their own data.
//
// Every invoice line is split into the part the supplier did (the price) and
// the part you did (how much you bought). The two add up to the total by
// construction (invoiceStats in lib/data/model.js), so this needs no model.

/** A rise smaller than this many dollars over 28 days is noise, not a call. */
export const RISE_MIN = 0.5;
/** The bars on the first screen: the biggest few, the rest behind "Where the money went". */
export const BARS_SHOWN = 3;
/** At most this many supplier emails are written at once. */
export const CALLS_MAX = 2;

const first = (item) => String(item).split(',')[0];

/** The email for one supplier's increase: the numbers from the invoices, ready to send. */
export function vendorEmail(r, room) {
  const name = room?.name || 'our restaurant';
  return {
    vendor: r.vendor,
    subject: `${r.item}: price increase on our last invoices`,
    body: `Hi ${r.vendor} team,\n\nOn our recent invoices for ${name}, ${r.item} went from $${r.p0.toFixed(2)} to $${r.p1.toFixed(2)} per ${r.unit} (up ${r.pct.toFixed(1)}%). We buy about ${Math.round(r.q1)} ${r.unit} a month.\n\nCan you take us back toward the earlier price, or tell us what changed and what volume would get it there? We'd like to keep ordering from you.\n\nThanks,\n${room?.gm || 'Purchasing'}, ${name}`,
  };
}

/**
 * The page, from one derived room.
 * @param {any} d a derived room (deriveRoom)
 */
export function purchasingPage(d) {
  const inv = d.inv;
  /* Only lines with a before and an after: an item typed in once is a price on file. */
  const rows = inv.invoices.filter((r) => r.compared !== false).sort((a, b) => b.priceLeg - a.priceLeg);
  const onFile = inv.invoices.length - rows.length;
  const risers = rows.filter((r) => r.priceLeg > RISE_MIN);
  const calls = risers.slice(0, CALLS_MAX);
  const raised = inv.byVendor.filter((v) => v.leg > RISE_MIN);
  const title = !raised.length ? 'Supplier prices held steady these 4 weeks'
    : raised.length === 1 ? `${raised[0].vendor} raised their prices`
    : `${raised.length} suppliers raised their prices`;
  const max = Math.max(1, ...risers.map((r) => r.priceLeg));
  return {
    title,
    before: inv.before,
    after: inv.after,
    priceLeg: inv.priceLeg,
    mixLeg: inv.mixLeg,
    rows,
    onFile,
    risers,
    calls,
    drafts: calls.map((r) => vendorEmail(r, d.profile)),
    items: calls.map((r) => first(r.item).toLowerCase()),
    bars: risers.slice(0, BARS_SHOWN).map((r) => ({ key: r.item, label: first(r.item), frac: r.priceLeg / max, value: r.priceLeg })),
    vendors: new Set(rows.map((r) => r.vendor)).size,
    /* A sample room whose menu came from a Toast export keeps the sample's invoice lines, scaled: say so. */
    sampleLines: !d.room.ownBase && !!d.room.fromToast && !d.inputs?.invoices,
  };
}
