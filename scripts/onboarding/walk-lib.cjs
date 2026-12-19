/**
 * Shared helpers for the setup timing walks (walk-before.cjs, walk-after.cjs).
 * Every step a person takes goes through `act`, so the walk counts them; every
 * wait for the app is timed separately, so the report can say how much of the
 * time is the person and how much is Coversight.
 *
 * Human time is an estimate from fixed costs per action (below), not a stopwatch on
 * a person: a click 1.5 s, a short field 4 s, an email or password 8 s, picking from
 * a list 3 s, choosing files in the file picker 6 s, and 5 s to read each new screen.
 */
const COST = { click: 1.5, field: 4, long: 8, pick: 3, files: 6, read: 5 };

function walk(page, name) {
  const t0 = Date.now();
  const steps = [];
  let cur = null;
  const counts = () => ({ click: 0, field: 0, long: 0, pick: 0, files: 0, read: 0, waitMs: 0 });
  const begin = (label) => { cur = { label, ...counts(), start: Date.now() }; steps.push(cur); };
  const add = (k) => { cur[k]++; };
  const wait = async (fn) => { const s = Date.now(); const out = await fn(); cur.waitMs += Date.now() - s; return out; };
  const act = {
    click: async (loc) => { add('click'); await loc.click(); },
    fill: async (loc, v, long = false) => { add(long ? 'long' : 'field'); await loc.fill(String(v)); },
    pick: async (loc, v) => { add('pick'); await loc.selectOption(v); },
    files: async (loc, paths) => { add('files'); await loc.setInputFiles(paths); },
    read: () => add('read'),
  };
  const human = (s) => s.click * COST.click + s.field * COST.field + s.long * COST.long + s.pick * COST.pick + s.files * COST.files + s.read * COST.read;
  const report = () => {
    const rows = steps.map((s) => ({ step: s.label, actions: s.click + s.field + s.long + s.pick + s.files, screens: s.read, machine: +(s.waitMs / 1000).toFixed(1), person: +human(s).toFixed(0), total: +((s.waitMs / 1000) + human(s)).toFixed(0) }));
    const sum = (k) => rows.reduce((t, r) => t + r[k], 0);
    return { name, rows, totals: { actions: sum('actions'), screens: sum('screens'), machine: +sum('machine').toFixed(1), person: sum('person'), total: +(sum('machine') + sum('person')).toFixed(0) }, wallSeconds: +((Date.now() - t0) / 1000).toFixed(1) };
  };
  return { begin, act, wait, report, page };
}

/** Wait until no request has been in flight for `quiet` ms (or `max` passes). */
async function settle(page, { quiet = 600, max = 60000 } = {}) {
  let inflight = 0, last = Date.now();
  const on = () => { inflight++; last = Date.now(); };
  const off = () => { inflight = Math.max(0, inflight - 1); last = Date.now(); };
  page.on('request', on); page.on('requestfinished', off); page.on('requestfailed', off);
  const start = Date.now();
  while (Date.now() - start < max) {
    await page.waitForTimeout(100);
    if (inflight === 0 && Date.now() - last > quiet) break;
  }
  page.off('request', on); page.off('requestfinished', off); page.off('requestfailed', off);
}

module.exports = { walk, settle, COST };
