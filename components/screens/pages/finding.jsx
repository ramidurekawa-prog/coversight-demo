'use client';

import * as React from 'react';
import { shadowHold } from "../../../lib/data/billing.js";
import { Icon, Button } from '../../kit';
import { useCv, cvMoney, CV_D, CV_GROUP, CV_PERSIST, cvChoosePlan, Claim, Pill, Callout, Interval, PageHead } from '../core';
import { engine, useEngine, useSaved } from '../../engine';
import { Held, RefreshHeld, Waiting, useHold, useList } from '../states';
import { DEFAULT_PRICE_FENCE, withFence } from '../../../lib/data/page/week';
import { LoopStrip } from '../areas';
import { VENDOR_WIN_BACK } from '../../../lib/data/model';
import { findingBlocked, findingStatus, findingTest } from '../../../lib/data/findings';
import { oddsNote } from '../../../lib/data/odds';
import { provable, testGap } from '../../../lib/data/testable.js';

/* ================================================================ Finding detail */
/** Evidence for any finding, built from the rows it was computed from. */
/** The dish's price reaction as Price Lab learned it: the figure behind this finding's dollars. */
function priceResponse(d, m) {
  const L = d.priceLab?.lab?.dishes?.[m.key];
  const e = L?.e ?? m.e, se = L?.se ?? m.se;
  return `${e < 0 ? "−" : ""}${Math.abs(e).toFixed(2)} ± ${se.toFixed(2)}`;
}

function cvEvidence(c, d) {
  if (c.kind === "price") {
    const m = d.menu.menu.find((x) => x.key === c.item);
    return { detector: "Menu margin + price response", evidence: [["Weeks observed", String(d.hist?.rows?.length ?? 0)], ["Price now", cvMoney(m.price, { cents: true })], ["Plate cost", `${cvMoney(m.cost, { cents: true })} (${Math.round((m.cost / m.price) * 100)}% food cost)`], ["Sold per week", String(m.units)], ["Price response", priceResponse(d, m)], ["Plates lost at the new price", `about ${Math.round(c.move.lost)} a week`]],
      overlap: c.item === "salmon" ? "The vendor price rise on salmon is counted first. This price move is valued after it, so one dollar can't be claimed by both findings." : `No other finding touches the ${m.name.toLowerCase()}.` };
  }
  if (c.kind === "vendor") {
    const rows = c.skus.map((k) => d.inv.invoices.find((r) => r.item === k)).filter(Boolean);
    return { detector: "Invoice price/mix decomposition", evidence: [["Invoice lines read", `${d.inv.invoices.length}, last 28 days vs the 28 before`], ...rows.map((r) => [`${r.item}, unit price`, `${cvMoney(r.p0, { cents: true })} → ${cvMoney(r.p1, { cents: true })} per ${r.unit}`]), ["Vendor's share of these increases", `${cvMoney(Math.round(rows.reduce((s, r) => s + r.priceLeg, 0)))} per 28 days`], ["Typical win-back", `${Math.round(VENDOR_WIN_BACK * 100)}%`]],
      overlap: "Counted before any price move on the same dish, which is valued after it." };
  }
  if (c.kind === "usage") {
    const rows = d.usage.rows.filter((r) => c.skus.includes(r.item));
    return { detector: "Theoretical vs actual usage", evidence: rows.map((r) => [r.label, `${(r.pct * 100).toFixed(1)}% over (tolerance ${(r.tol * 100).toFixed(0)}%), ${cvMoney(Math.round(r.dollars))} in 28 days`]),
      overlap: "Shares a lever key with any plate-cost test on the same items. Whichever verifies first claims the dollars." };
  }
  if (c.kind === "voids" || c.kind === "comps") {
    const k = c.kind === "voids" ? "postVoid" : "comps";
    const t = d.staff.types[k];
    return { detector: "Per-person control limits", evidence: [...t.signals.map((p) => [p.name, `${(p[`${k}Rate`] * 100).toFixed(2)}% vs limit ${(p[`${k}Ucl`] * 100).toFixed(2)}%`]), ["Rest of the room", `${(t.base * 100).toFixed(2)}%`], ["Over the limit, 28 days", cvMoney(Math.round(t.excess))]],
      overlap: "Register exceptions have their own lever key. Nothing else claims them." };
  }
  if (c.kind === "markup") {
    return { detector: "Channel contribution", evidence: [["Delivery share of sales", `${(d.chan.deliveryShare * 100).toFixed(1)}%`], ...d.chan.delivery.map((x) => [`${x.name} keeps, per $100`, `$${x.per100.toFixed(0)}`]), ["Range if 0 to 1 in 6 orders leave", `${cvMoney(Math.round(d.chan.markupLo))} to ${cvMoney(Math.round(d.chan.markupHi))}/wk`]],
      overlap: "Channel pricing has its own lever key; dine-in prices are untouched." };
  }
  return null;
}
function CvFinding({ params }) {
  const cv = useCv();
  const want = params && params.id;
  /* A finding belongs to one room. Opening another room's finding switches the room. */
  const owner = CV_GROUP.rooms.find((r) => r.candidates.some((x) => x.id === want));
  React.useEffect(() => { if (owner && owner.id !== CV_D.id) engine.setRoom(owner.id); }, [owner]);
  const d = owner || CV_D;
  const cands = d.candidates || [];
  const mode = useEngine().mode;
  /* The finding asked for, or with no id the first one. An id this group does not have is never answered with a different finding. */
  const c = want ? cands.find((x) => x.id === want) : cands[0];
  if (!c) {
    return (
      <div className="cv-page">
        {mode === "pending"
          ? <Waiting what="the finding" />
          : <Callout icon="CircleX">{want ? "We couldn’t find that finding. It may have been resolved, or the link is for another location." : "No findings yet. They appear here once your numbers are in."}</Callout>}
      </div>
    );
  }
  return <FindingView c={c} d={d} cands={cands} />;
}
function FindingView({ c, d, cands }) {
  const cv = useCv();
  const ev = cvEvidence(c, d);
  const [dismissed, setDismissed] = useSaved("findings", {});
  const until = dismissed[c.id] && dismissed[c.id] > new Date().toISOString() ? dismissed[c.id] : null;
  const eng = useEngine();
  /* Chosen the way This week and The plan choose: the hours saved there, and price moves inside the room's own limit. */
  const [plan] = useSaved("plan", { hours: d.room.managerHours });
  const hours = plan.hours;
  const fence = eng.actions?.[d.id]?.fences?.f?.maxPrice ?? DEFAULT_PRICE_FENCE;
  const fenced = withFence(cands, d.room.menu, fence);
  const { chosen } = cvChoosePlan(fenced, hours);
  const overFence = fenced.find((x) => x.id === c.id)?.overFence || null;
  /* Left off the plan because it clashes with a fix already on it (lib/data/clash.js): same dollars, dish or hours. */
  const clash = !chosen.has(c.id) ? fenced.find((x) => x.id === c.id)?.clash || null : null;
  const test = findingTest(c);
  const st = findingStatus(c, eng.windows, d.id);
  const blocked = overFence || findingBlocked(c, d.room);
  /* What this test still needs from the room's data, said here instead of a button that would be refused. */
  const gap = test && st.state !== "testing" ? testGap(test, d.room, { own: !!eng.org && !eng.org.sample }) : null;
  const [starting, setStarting] = React.useState(false);
  const tests = useList("windows");
  /* Work starts only from a finding that is current: not one held on old data, not while the tests are still
     loading (one may already be running) or failed to load, and not from a screen whose refresh failed. */
  const hold = useHold(blocked || (tests.loading ? "Checking whether a test is already running on this." : tests.failed ? "Couldn’t check whether a test is already running on this. Try again from Proof." : null));
  /* The free shadow month holds only the test: the change itself may still be approved. */
  const noTest = shadowHold(eng.org?.shadow);
  const STATE = {
    testing: { pill: <Pill tone="info" icon="Timer">Being tested</Pill>, verify: st.window ? `Test running since ${String(st.window.startedAt ?? "").slice(0, 10)}` : "Test running" },
    verified: { pill: <Pill tone="good" icon="BadgeCheck">Verified</Pill>, verify: "Verified by its test" },
    reversed: { pill: <Pill tone="warn" icon="Undo2">Reversed</Pill>, verify: "Verified, then it slipped back" },
    ended: { pill: <Pill icon="Hourglass">Last test ended unproven</Pill>, verify: "The last test didn't prove it" },
  }[st.state];
  const verifyNote = c.prevent ? "Potential cost avoided: never counted as savings" : st.state === "untestable" || !provable(c) ? "A test can’t prove this yet, so it stays an estimate" : STATE ? STATE.verify : gap ? "A test can’t prove this yet, so it stays an estimate" : `${Math.round(c.p * 100)}% chance it verifies`;
  const start = async () => {
    if (hold || noTest) return;
    setStarting(true);
    const r = await engine.startWindow(test.lever, { roomId: d.id, dish: test.dish });
    setStarting(false);
    cv.toast(r.ok ? "Test started. The baseline is frozen; each new week of data is a checkpoint." : r.error);
  };
  return (
    <div className="cv-page">
      <button className="cv-link" onClick={() => cv.go("plan")}><Icon name="ArrowLeft" size={14} />The plan</button>
      <PageHead over={`Finding · ${c.lever} · ${d.profile.name}`} q={c.title} right={STATE ? STATE.pill : chosen.has(c.id) ? <Pill tone="good" icon="Check">Chosen this week</Pill> : <Pill icon="Clock">Not chosen this week</Pill>} />
      <RefreshHeld />
      <LoopStrip stage={STATE ? "verify" : chosen.has(c.id) ? "act" : "understand"} notes={{ detect: ev ? ev.detector : "Found in your data", understand: c.claim === "obs" ? "Read straight from your systems" : "Modeled from your own history", act: STATE ? "Done" : chosen.has(c.id) ? "In this week's plan" : clash ? "Waits for a fix on the plan" : "Waiting for manager time", verify: verifyNote }} />
      {clash && !blocked && <Callout tone="info">Not on this week’s plan. {clash.why} It waits for “{clash.title}”.</Callout>}
      {blocked && <Callout tone="warn" icon="TriangleAlert">{blocked} Until then this figure is shown for context only, and Coversight won't put it in front of you as a change to make.</Callout>}
      <div className="cv-grid g-hero">
        <section className="cv-card">
          <div className="cv-card-head"><span className="cv-over">Expected effect</span><Claim k={c.claim} /></div>
          <span className="cv-fig lg">{cvMoney(Math.round(c.value))}/wk</span>
          {c.hi > c.lo && <Interval lo={Math.round(c.lo)} pt={Math.round(c.value)} hi={Math.round(c.hi)} min={0} max={Math.round(c.hi * 1.25)} billedLabel="if it verifies" />}
          <p className="cv-small" style={{ lineHeight: 1.55 }}>{c.why}</p>
        </section>
        <section className="cv-card">
          <span className="cv-h4">Why it ranks where it does</span>
          <dl className="cv-kv">
            <dt>Chance it verifies</dt><dd>{provable(c) && !gap ? `${Math.round(c.p * 100)}%` : 'A test can’t prove this yet'}{c.odds && <span className="cv-small" style={{ display: "block", fontFamily: "var(--font-sans)" }}>{oddsNote(c.odds)}</span>}</dd>
            <dt>How long it lasts</dt><dd style={{ fontFamily: "var(--font-sans)" }}>{CV_PERSIST[c.persist].label}</dd>
            <dt>Manager time</dt><dd>{c.hours * 60} min</dd>
            <dt>Value per manager-hour</dt><dd>{cvMoney(Math.round(c.perHour))}</dd>
          </dl>
          <span className="cv-xs cv-faint">{chosen.has(c.id) ? `It fits inside this week's ${hours} manager-hours.` : overFence ? "It is past your limit for one price change, so it is held." : `Higher-value-per-hour actions filled this week's ${hours} manager-hours first.`}</span>
        </section>
      </div>
      {ev ? (
        <div className="cv-grid g2">
          <section className="cv-card">
            <span className="cv-h4">Evidence · {ev.detector}</span>
            <dl className="cv-kv">{ev.evidence.map(([k, v]) => <React.Fragment key={k}><dt>{k}</dt><dd>{v}</dd></React.Fragment>)}</dl>
          </section>
          <section className="cv-card">
            <span className="cv-h4">Overlap with other findings</span>
            <Callout icon="Layers">{ev.overlap}</Callout>
            <span className="cv-xs cv-faint">One lever key per dollar. Overlapping findings can't both claim it.</span>
          </section>
        </div>
      ) : <Callout icon="Info">{c.claim === "obs" && c.value === 0 ? "Worth $0 on purpose: the data that would make it measurable isn't connected yet." : "Evidence for this finding comes from the schedule and the matched services behind it."}</Callout>}
      {hold && hold !== blocked && !eng.refresh?.failedAt && <Held reason={hold} />}
      {test && !blocked && !hold && noTest && <Held reason={noTest} />}
      {gap && !blocked && !hold && <Held reason={gap} />}
      <div className="cv-row">
        {overFence ? <Button onClick={() => cv.go("menu")}>Open Menu prices</Button> : blocked ? <Button onClick={() => cv.go("inputs", { kind: "recipes" })}>Enter recipe costs</Button> : <>
          {c.kind === "price" && <Button disabled={!!hold} onClick={() => cv.approve(`price:${c.item}:${c.to}`)}>Review the price change</Button>}
          {c.kind === "markup" && <Button disabled={!!hold} onClick={() => cv.approve("delivery-markup")}>Review the markup</Button>}
        </>}
        {test && (st.state === "testing" ? <Button variant="secondary" iconRight="ArrowRight" onClick={() => cv.go("windows")}>See the test</Button>
          : !blocked && !gap && st.state !== "verified" && <Button variant="secondary" icon="FlaskConical" disabled={starting || !!hold || !!noTest} onClick={start}>{st.state === "none" ? "Start a 28-day test" : "Test it again"}</Button>)}
        {until ? (
          <>
            <Pill icon="EyeOff">Dismissed until {new Date(until).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</Pill>
            <Button variant="ghost" icon="Undo2" onClick={() => { setDismissed((m) => { const n = { ...m }; delete n[c.id]; return n; }, `${c.title || c.id}: back on the plan`); cv.toast("Back on the plan."); }}>Bring it back</Button>
          </>
        ) : (
          <Button variant="secondary" onClick={() => { setDismissed((m) => ({ ...m, [c.id]: new Date(Date.now() + 90 * 864e5).toISOString() }), `${c.title || c.id}: not for us`); cv.toast("Dismissed for 90 days. It's off the plan, and the ranker will learn from it."); }}>Not for us</Button>
        )}
      </div>
      {!test && !c.prevent && <span className="cv-xs cv-faint">Nothing in your data measures this lever week by week yet, so it can be done but not verified, and it's never billed.</span>}
    </div>
  );
}

export { CvFinding };
