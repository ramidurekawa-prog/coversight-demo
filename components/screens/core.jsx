'use client';

import * as React from 'react';

import { Icon, Button } from '../kit';
import { useDialogFocus } from '../dialog';
import ds from './deriv.module.css';
import { BrandMark } from './brand-mark';
import { LOCS, NOW, SEED } from '../../lib/data/seed';
import * as M from '../../lib/data/model';
import { findingBlocked } from '../../lib/data/findings';
import { payRuleCheck } from '../../lib/ai/playbook';
import { FENCE_DEFAULTS } from '../../lib/data/page/service';
import { VOID_TASK } from '../../lib/data/writebacks';

/* Coversight demo core: the current room's data (loaded from lib/data),
   money helpers, claim chips, derivation drawer, approval modal and shared
   chart bits. Nothing is fetched; the dataset is generated and deterministic. */

const CvCtx = React.createContext(null);
const useCv = () => React.useContext(CvCtx);

/* ---------------------------------------------------------------- formatting */
const cvMoney = M.money;
const cvPct = (n, d = 1) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(d)}%`;
const cvRound = (n) => Math.round(n);

/* ---------------------------------------------------------------- the data
   Everything below the formatting helpers is loaded from the dataset by
   cvLoad(ds, roomId): the room switcher and the data inputs call it again and
   every screen re-renders from the new values. The exports are live bindings,
   so importers always read the current room. */
/* The moment on screen: the sample's pinned one, or a real group's real clock as the server loaded it (server/org.ts loadBase). */
let CV_NOW = NOW;
const CV_ACCRUAL_START = M.ACCRUAL_START;
const CV_DAYS_TO_DATE = M.DAYS_TO_DATE;
const CV_SUB = M.SUBSCRIPTION;
let CV_LOCS = LOCS;
const CV_PERSIST = M.PERSIST;
const cvPriceMove = M.priceMove;
const cvPriceMoveInterval = M.priceMoveInterval;
const cvChoosePlan = M.choosePlan;

let CV_DS, CV_D, CV_GROUP, CV_ROOM;
let CV_MENU, CV_CM_UNWEIGHTED, CV_CM_WEIGHTED, CV_INVOICES, CV_PRICE_LEG, CV_MIX_LEG;
let CV_EXPOSURE, CV_SALMON, CV_SALMON_WK, CV_SALMON_LOST, CV_PROOF, CV_DAILY;
let CV_DERIV = {};
let CV_APPROVALS = {};

/** Candidates for the current room this week, valued from its data. */
function cvPlanCandidates() { return CV_D.candidates; }

function cvLoad(ds, roomId) {
  CV_DS = ds;
  CV_NOW = ds?.own && ds?.now?.iso ? ds.now : NOW;
  CV_D = M.deriveRoom(ds, roomId);
  CV_GROUP = M.deriveGroup(ds);
  CV_ROOM = CV_D.profile;
  CV_MENU = CV_D.menu.menu;
  CV_CM_UNWEIGHTED = CV_D.menu.cmUnweighted;
  CV_CM_WEIGHTED = CV_D.menu.cmWeighted;
  CV_INVOICES = CV_D.inv.invoices;
  CV_PRICE_LEG = CV_D.inv.priceLeg;
  CV_MIX_LEG = CV_D.inv.mixLeg;
  CV_EXPOSURE = CV_D.exposure;
  /* The sample menu's salmon; a replaced menu may not have one. */
  const salmon = CV_MENU.find((m) => m.key === "salmon");
  CV_SALMON = CV_D.salmonMove || (salmon && M.priceMoveFor(CV_D, salmon, salmon.price + 2)) || { delta: 0, lost: 0, lo: 0, hi: 0 };
  CV_SALMON_WK = Math.round(CV_SALMON.delta);
  CV_SALMON_LOST = Math.round(CV_SALMON.lost);
  CV_LOCS = (ds.locs || LOCS).map((l) => ds.rooms[l.id]?.profile || l);
  CV_PROOF = CV_D.allProof;
  CV_DAILY = CV_D.banked.daily;
  CV_DERIV = buildDeriv(CV_D);
  CV_APPROVALS = buildApprovals(CV_D);
}

const CV_OUTCOME = {
  verified: { label: "Verified", tone: "good", icon: "BadgeCheck" },
  limited: { label: "Verified with limitations", tone: "good", icon: "BadgeCheck" },
  testing: { label: "In testing", tone: "info", icon: "Timer" },
  data: { label: "Data failure", tone: "warn", icon: "DatabaseZap" },
  reversed: { label: "Reversed", tone: "bad", icon: "Undo2" },
  inconclusive: { label: "Inconclusive", tone: "neutral", icon: "CircleHelp" },
  directional: { label: "Directionally positive", tone: "neutral", icon: "TrendingUp" },
  ended: { label: "Stopped", tone: "neutral", icon: "CircleMinus" },
  trial: { label: "Trial, not booked", tone: "info", icon: "Timer" },
};

/* Hour-by-hour operating figures (staffing need by hour, ticket times, seat
   use, tonight's pacing) come from 7shifts, the kitchen display and the
   waitlist, which manual inputs don't cover. Once a room carries your own
   data, those screens say plainly that these parts are still the sample. */
function SampleNote({ what, why }) {
  if (!CV_D || !CV_D.ownData) return null;
  return <Callout icon="FlaskConical">{what} on this screen {/s$/.test(what) ? "are" : "is"} still sample. {why || "It needs 7shifts, the kitchen display and the waitlist connected; nothing entered by hand reaches it."}</Callout>;
}

/** Text with {tokens} filled from the current room. */
function cvFill(str) { return M.tmpl(str, CV_D.tokens); }

/* ---------------------------------------------------------------- derivations
   Every dollar on screen can open one of these. */
function buildDeriv(d) {
  const room = d.profile;
  const w = d.week;
  const b = d.banked;
  const lead = b.lead;
  const make = {
    "banked-week": () => ({
      title: "Banked this week", value: cvMoney(b.week), claim: "book",
      formula: `Σ over active verifications of (weekly lower bound ÷ 7) × persistence(t)\n= ${b.live.length ? b.live.map((p) => `(${p.bookable} ÷ 7) × 1.00 × 7 days`).join(" + ") : "nothing accruing"}\n= ${cvMoney(b.week)}`,
      inputs: [[`Active verifications at ${room.short}`, String(b.live.length)], ...b.live.map((p) => [`${p.title}, weekly lower bound`, cvMoney(p.bookable, { cents: true })]), ...(b.paused ? [["Paused this week (guardrail amber)", cvMoney(b.paused)]] : []), ["Days in window", "7"]],
      sources: [...b.live.map((p) => [`Verification packet · ${p.title}`, `frozen ${p.since}`]), ["Toast · sales and covers", "2 min ago"]],
      eq: "H-02 daily accrual", note: b.week ? "This is accrual of a rate already proven. Nothing new was measured this week, so no new number was born." : "Nothing is accruing. A change has to pass every gate before a dollar of it can be banked.",
    }),
    "earned-week": () => ({
      title: "Earned this week", value: cvMoney(Math.round(w.earned)), claim: "obs",
      formula: `contribution = net sales − food cost − hourly labor\n= ${cvMoney(Math.round(w.net))} − ${cvMoney(Math.round(w.food))} − ${cvMoney(Math.round(w.labour))}\n= ${cvMoney(Math.round(w.earned))}`,
      inputs: [["Menu sales (Σ price × plates)", cvMoney(Math.round(w.gross))], ["Comps and discounts", cvMoney(-Math.round(w.gross - w.net))], ["Net sales", cvMoney(Math.round(w.net))], [`Food cost (Σ plate cost × plates, ${d.menu.menu.length} dishes)`, cvMoney(Math.round(w.food))], [`Hourly labor (Σ hours × rate, ${d.room.staff.length} people)`, cvMoney(Math.round(w.labour))], ["Covers", w.covers.toLocaleString("en-US")]],
      sources: [["Toast · net sales", "2 min ago"], ["Recipe costs", d.feeds.find((f) => f.name === "Recipe costs").last], ["7shifts · labor", d.feeds.find((f) => f.name === "7shifts").last]],
      eq: "A-01 contribution margin", note: "This is your restaurant's number, not ours. It exists whether or not Coversight does, and it keeps every other figure honest.",
    }),
    "margin-move": () => ({
      title: "Margin change vs matched weeks", value: cvMoney(Math.round(d.hist.marginMove), { sign: true }), claim: "mod",
      formula: `Δ = contribution this week − mean(contribution, 6 matched weeks)\n= ${cvMoney(Math.round(w.earned))} − ${cvMoney(Math.round(d.hist.matchedMean))}\n= ${cvMoney(Math.round(d.hist.marginMove), { sign: true })}`,
      inputs: [["Matched weeks", "6 (early November last year, late September this year)"], ["Their mean contribution", cvMoney(Math.round(d.hist.matchedMean))], ["Of which we can account for", cvMoney(Math.round(d.claimable))], ["Unexplained", cvMoney(Math.round(d.unexplained))]],
      sources: [["Toast · 52 weeks of history", "2 min ago"]],
      eq: "H-09 margin attribution", note: `We claim the ${cvMoney(Math.round(d.claimable))} we measured. The rest is real, and we don't know its cause, so we don't claim it.`,
    }),
    "exposure": () => ({
      title: "Estimated open exposure", value: `${cvMoney(Math.round(d.exposure))}/wk`, claim: "est",
      formula: "Σ expected weekly effect of open candidates after overlap resolution\n(prevented costs excluded)",
      inputs: d.candidates.filter((c) => !c.prevent).map((c) => [c.title, cvMoney(Math.round(c.value))]),
      sources: [["Toast · item sales and prices", "2 min ago"], ["Invoices · email inbox", "3 days ago"], ["7shifts", d.feeds.find((f) => f.name === "7shifts").last]],
      eq: "E-01 exposure", note: "Estimates, not savings. Nothing here can be invoiced, and it is never added to banked dollars.",
    }),
    "coverage": () => ({
      title: "September coverage", value: `${b.coverage.toFixed(1)}×`, claim: "book",
      formula: `banked in September ÷ (subscription + 15% fee on it)\n= ${cvMoney(Math.round(b.sept))} ÷ ($${M.SUBSCRIPTION} + ${cvMoney(Math.round(b.sept * 0.15))}) = ${b.coverage.toFixed(2)}×`,
      inputs: [["Days in September", "30"], ...b.accruing.filter((p) => p.septDays).map((p) => [`${p.title} (${p.septDays} days)`, cvMoney(Math.round((p.bookable / 7) * p.septDays))]), ["Banked in September", cvMoney(Math.round(b.sept))], ["Subscription", `$${M.SUBSCRIPTION}/mo`]],
      sources: [["Savings ledger", "closed Sep 30"]],
      eq: "H-05 coverage ratio", note: "A month is the sum of its days. Never weekly × 4.33.",
    }),
    "to-date": () => ({
      title: "Banked to date", value: cvMoney(Math.round(b.toDate)), claim: "book",
      formula: `Σ daily accruals since each change verified\n= ${b.accruing.length ? b.accruing.map((p) => `(${p.bookable} ÷ 7) × ${p.accrualDays} days`).join(" + ") : "nothing yet"}`,
      inputs: [...b.accruing.map((p) => [`${p.title}, since ${p.since}`, cvMoney(Math.round((p.bookable / 7) * p.accrualDays))]), [`Reversals at ${room.short}`, String(b.reversed.length)]],
      sources: [["Savings ledger", "live"]], eq: "H-03 cumulative", note: "Reversals remove dollars from the day the metric turned, not the day anyone noticed.",
    }),
    "price-leg": () => ({
      title: "Vendor price movement", value: cvMoney(Math.round(d.inv.priceLeg)), claim: "obs",
      formula: "price leg = Σ (unit price now − unit price before) × quantity now\nmix leg = Σ (quantity now − quantity before) × unit price before\nprice + mix = total change, by construction",
      inputs: d.inv.invoices.filter((r) => Math.abs(r.priceLeg) > 1).sort((a, c) => c.priceLeg - a.priceLeg).map((r) => [r.item, cvMoney(Math.round(r.priceLeg))]),
      sources: [["Invoices · email inbox", d.feeds.find((f) => f.name === "Invoices").last]], eq: "B-14 invoice decomposition",
      note: "This is arithmetic, not inference. The saving, once you renegotiate, is the unit-price change on the next invoices.",
    }),
    "usage-week": () => ({
      title: "Usage past tolerance", value: `${cvMoney(Math.round(d.usage.week))}/wk`, claim: "est",
      formula: "per item: unexplained = (open + received − close) − Σ plates × recipe qty − logged waste\ncounted only when unexplained ÷ theoretical > tolerance\nweekly = Σ unexplained × unit cost ÷ 4",
      inputs: d.usage.flagged.map((r) => [`${r.label} (${(r.pct * 100).toFixed(1)}% over)`, cvMoney(Math.round(r.dollars))]),
      sources: [["Toast · plates sold", "2 min ago"], ["Inventory counts", d.feeds.find((f) => f.name === "Inventory counts").last], ["Waste log", d.feeds.find((f) => f.name === "Waste log").last]],
      eq: "I-03 usage variance", note: "Manual counts carry about ±3% error, so a gap inside tolerance is never counted.",
    }),
  };
  /* Each card is built on its own. On a room on its own data (lib/data/empty.js) a card whose inputs are not
     entered yet says so instead of breaking the page; on the sample a card that cannot be built is a bug, and throws. */
  const out = {};
  for (const [k, build] of Object.entries(make)) {
    try { out[k] = build(); } catch (err) {
      if (!d.room.ownBase) throw err;
      out[k] = { title: "Not enough data yet", value: "No data yet", claim: "none", formula: "This figure needs data this restaurant has not added yet.", inputs: [], sources: [], eq: "", note: "Add your data on the Data page and this fills in from your own numbers." };
    }
  }
  if (lead) {
    out[lead.id] = {
      title: lead.title, value: `${cvMoney(lead.bookable)}/wk`, claim: "book",
      formula: `effect measured against matched controls\npoint = ${cvMoney(lead.point)}/wk   90% interval = [${cvMoney(lead.lo)}, ${cvMoney(lead.hi)}]\nbookable = lower bound = ${cvMoney(lead.bookable)}/wk`,
      inputs: [["Method", lead.method], ["Accruing since", lead.since], ["Held", lead.held], ["Owner", lead.owner]],
      sources: [["Verification packet", `frozen ${lead.since}`]],
      eq: "G-07 bookable = lower bound of the measured interval", note: "The multiplier was frozen when the window closed. A better model later cannot re-price this row.",
    };
  }
  if (d.room.service?.mode === "cut") {
    const s = d.room.service;
    const cut = M.serviceCut(d.room);
    const on = (s.tiles || []).find((t) => t[0] === "Servers on")?.[1];
    const clock = (m) => `${Math.floor(m / 60) % 12 || 12}${m % 60 ? `:${String(m % 60).padStart(2, "0")}` : ""} ${m >= 720 ? "pm" : "am"}`;
    out["service-cut"] = {
      title: `Cut one server at ${d.tokens.cutAt ?? "the send-home time"} tonight`, value: cut?.value != null ? `${cvMoney(cut.value)} potential tonight` : "No wage on file", claim: "est",
      formula: cut?.wage ? `hours removed × servers’ average pay\n= ${cut.hours.toFixed(1)} h (${clock(cut.at)} to ${clock(cut.end)}) × ${cvMoney(cut.wage, { cents: true })}\n= ${cvMoney(cut.value)}` : "No server pay on file, so no dollar figure.",
      inputs: [["Covers pacing vs comparable night", `${M.servicePace(s)?.pace ?? 0}%`], ...(on ? [["Servers on now", on]] : []), ["Servers needed", "From Covercast’s forecast on Service"]],
      sources: [["Toast · live covers", "live"], ["7shifts · tonight's schedule", "write-back ready"]],
      eq: "C-04 square-root staffing", note: "Potential until the hours are removed: the schedule is planned, not yet worked. Once the cut happens it goes into the running test as an execution record.",
    };
  }
  return out;
}
function cvDerivFor(id) { return CV_DERIV[id] || null; }

/* ---------------------------------------------------------------- primitives */
const CV_CLAIM = {
  est: { label: "Estimated", icon: "CircleDashed", tip: "A detector's view of money being lost. Never invoiced." },
  mod: { label: "Modeled", icon: "Sigma", tip: "Computed from your own history, before anything changed." },
  cau: { label: "Causal", icon: "GitCompareArrows", tip: "Measured against matched controls after the change." },
  book: { label: "Bookable", icon: "BadgeCheck", tip: "The lower bound of a measured interval. The only figure a fee can touch." },
  obs: { label: "Observed", icon: "Eye", tip: "Read directly from your systems. No model involved." },
  calc: { label: "Calculated", icon: "Calculator", tip: "Plain arithmetic on your own records, such as a total or an average. No model or guess involved." },
  sim: { label: "Simulated", icon: "History", tip: "Worked out on your past days. Nothing was changed, saved or billed." },
  none: { label: "No claim", icon: "Ban", tip: "Nothing is claimed for this." },
};
/** A claim chip. `label` can say more precisely what was observed or estimated ("Refunds observed"); the icon and meaning stay the claim's. */
function Claim({ k, label, bare = false }) {
  // The forecast code spells its backtest claim 'Simulated' (lib/data/forecast/decisions.js); the chip's key is `sim`.
  if (k === 'Simulated') k = 'sim';
  const c = CV_CLAIM[k] || CV_CLAIM.none;
  // bare: the icon alone (the word stays for screen readers), for tight rows that carry a key nearby.
  if (bare) return <span className={`cv-claim ${k}`} title={`${label || c.label}: ${c.tip}`}><Icon name={c.icon} size={12} keep /><span className="sr-only">{label || c.label}</span></span>;
  return <span className={`cv-claim ${k}`} title={c.tip}><Icon name={c.icon} size={12} keep />{label || c.label}</span>;
}

/** A dollar figure that opens its derivation. */
function Money({ id, children, className = "" }) {
  const cv = useCv();
  if (!cvDerivFor(id)) return <span className={className}>{children}</span>;
  return <button type="button" className={`cv-money ${className}`} onClick={() => cv.openDeriv(id)} title="See how this is calculated">{children}</button>;
}

function Pill({ tone = "neutral", icon, children, title }) {
  return <span className={`cv-pill ${tone}`} title={title}>{icon && <Icon name={icon} size={13} />}{children}</span>;
}
function Outcome({ k }) {
  const o = CV_OUTCOME[k] || CV_OUTCOME.inconclusive;
  return <Pill tone={o.tone} icon={o.icon}>{o.label}</Pill>;
}

function Callout({ tone = "", icon = "Info", children }) {
  return <div className={`cv-callout ${tone}`}><Icon name={icon} size={16} /><div>{children}</div></div>;
}

/** Interval with lower bound (billed) and point estimate. */
function Interval({ lo, pt, hi, min, max, billedLabel = "billed" }) {
  const span = max - min || 1;
  const x = (v) => `${((v - min) / span) * 100}%`;
  return (
    <div className="cv-col" style={{ gap: 4 }}>
      <div className="cv-interval" role="img" aria-label={`Interval ${cvMoney(lo)} to ${cvMoney(hi)}, point ${cvMoney(pt)}`}>
        <span className="track" />
        <span className="band" style={{ left: x(lo), width: `calc(${x(hi)} - ${x(lo)})` }} />
        <span className="lo" style={{ left: x(lo) }} />
        <span className="pt" style={{ left: x(pt) }} />
      </div>
      <div className="cv-interval-legend">
        <span><b>{cvMoney(lo)}</b> lower bound, {billedLabel}</span>
        <span>point <b>{cvMoney(pt)}</b></span>
        <span>upper <b>{cvMoney(hi)}</b></span>
      </div>
    </div>
  );
}

function PageHead({ over, q, sub, right }) {
  return (
    <div className="cv-head">
      {/* Headline first: the context line (which page, which room, which period) sits under it, never as an eyebrow above it. */}
      <div className="cv-col" style={{ gap: 8 }}>
        <h2 className="cv-q">{q}</h2>
        {sub && <p className="cv-sub">{sub}</p>}
        {over && <span className="cv-over cv-head-ctx">{over}</span>}
      </div>
      {right && <div className="cv-row">{right}</div>}
    </div>
  );
}

/* ---------------------------------------------------------------- drawer
   "How we got this number" (Ramidu, 2026-12-18: the old panel was hard to read).
   It reads like a receipt: the number, one plain sentence on what it means, the
   sum written out with the answer last, what went in (a bar for each dollar),
   where it came from and how fresh, and how sure we are. The figures are the
   same ones buildDeriv() computes; only the way they are drawn is here. */
/* How sure, as a four-step meter: a guess, your own past, a test, proven or read straight from your records. */
const DERIV_SURE = {
  est: [1, "A best guess. Never billed."],
  mod: [2, "Worked out from your own past weeks."],
  sim: [2, "Tried on your past days. Nothing was changed."],
  cau: [3, "Measured against weeks that did not change."],
  book: [4, "Proven by a test. The only number a fee uses."],
  obs: [4, "Read straight from your systems."],
  calc: [4, "Simple math on your own records."],
  none: [0, "Nothing is claimed for this yet."],
};
const DERIV_STEPS = ["Guess", "Your past", "Tested", "Proven"];
/** Maths shorthand in everyday words: Σ, Δ and mean() are not on a restaurant's menu. */
function derivWords(t) {
  return String(t)
    .replace(/^Σ over (.+?) of /, "For each of the $1, add up ")
    .replace(/^Σ\s*/, "Add up ")
    .replace(/Σ\s*/g, "the sum of ")
    .replace(/^Δ/, "Change")
    .replace(/Δ/g, "change")
    .replace(/mean\(/g, "average of (");
}
const derivDollars = (v) => {
  const m = /^\s*([−-])?\$([\d,]+(?:\.\d+)?)/.exec(String(v));
  return m ? (m[1] ? -1 : 1) * Number(m[2].replace(/,/g, "")) : null;
};
/** "a − b × (c ÷ d)" → terms and the operators between them, splitting only outside brackets. */
function derivSplit(t) {
  const terms = [], ops = [];
  let depth = 0, cur = "";
  const str = String(t);
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (depth === 0 && "−+×÷-".includes(ch) && str[i - 1] === " " && str[i + 1] === " ") { terms.push(cur.trim()); ops.push(ch === "-" ? "−" : ch); cur = ""; continue; }
    cur += ch;
  }
  terms.push(cur.trim());
  return { terms, ops };
}
/** The sum as a picture: number tiles with the signs between them and the answer last. Null when the sum is too long to draw that way. */
function derivTiles(lines, d) {
  const rule = lines.find((l) => !l.startsWith("=") && / = /.test(l));
  const steps = lines.filter((l) => l.startsWith("="));
  if (lines.filter((l) => !l.startsWith("=")).length > 1 || steps.length < 1) return null;
  const sub = steps.length > 1 ? steps[0] : null;
  if (!sub) return null;
  const { terms, ops } = derivSplit(sub.replace(/^=\s*/, ""));
  if (terms.length < 2 || terms.length > 4 || terms.some((x) => x.length > 20 || !x)) return null;
  let labels = null;
  if (rule) {
    const rhs = derivSplit(rule.split(" = ").slice(1).join(" = "));
    if (rhs.terms.length === terms.length && rhs.ops.join() === ops.join()) labels = rhs.terms.map(derivWords);
  }
  return { terms, ops, labels, answer: steps.at(-1).replace(/^=\s*/, ""), caption: rule ? null : lines.find((l) => !l.startsWith("=")) };
}
/** A source's system, for its logo tile: "Toast · net sales" → toast. */
const derivBrand = (name) => (/^toast\b/i.test(name) ? "toast" : /^7shifts\b/i.test(name) ? "7shifts" : null);
/** How fresh a source is: fresh (minutes, hours, live), old (days or more), or fixed (closed, frozen). */
function derivFresh(when) {
  const w = String(when || "").toLowerCase();
  if (/frozen|closed/.test(w)) return "fixed";
  const m = /(\d+)\s*(day|week|month)/.exec(w);
  if (m && (m[2] !== "day" || +m[1] >= 2)) return "old";
  return "fresh";
}
function DerivDrawer({ id, onClose }) {
  const d = cvDerivFor(id);
  const ref = React.useRef(null);
  useDialogFocus(ref, onClose);
  if (!d) return null;
  const lines = String(d.formula || "").split("\n").map((l) => l.trim()).filter(Boolean);
  /* The sum always ends on the number at the top, so the eye lands on the same figure twice. */
  const ends = lines.length && /^\$|^[−-]\$|^\d/.test(String(d.value)) && !lines.at(-1).includes(String(d.value).split(/[ /]/)[0]);
  if (ends && lines.some((l) => l.startsWith("="))) lines.push(`= ${d.value}`);
  const lastStep = lines.reduce((at, l, i) => (l.startsWith("=") ? i : at), -1);
  const tiles = derivTiles(lines, d);
  const inputs = (d.inputs || []).map(([k, v]) => {
    const m = /^(.*?)\s*\(([^()]+)\)$/.exec(k);
    return { label: m ? m[1] : k, hint: m ? m[2].replace(/Σ\s*/g, "") : null, value: v, dollars: derivDollars(v) };
  });
  const money = inputs.filter((r) => r.dollars != null);
  const top = money.length > 1 ? Math.max(...money.map((r) => Math.abs(r.dollars))) : 0;
  const [level, sureWords] = DERIV_SURE[CV_CLAIM[d.claim] ? d.claim : "none"];
  return (
    <>
      <div className="cv-scrim" onClick={onClose} />
      <aside ref={ref} className="cv-drawer" style={{ width: "min(520px, 100%)" }} role="dialog" aria-modal="true" aria-label={`How ${d.title} is calculated`}>
        <header className={ds.head}>
          <div className={ds.headText}>
            <span className={ds.kicker}>How we got this number</span>
            <h2 className={ds.title}>{d.title}</h2>
            <div className={ds.valueRow}><span className={ds.value}>{d.value}</span><Claim k={d.claim} /></div>
            {d.note && <p className={ds.lead}>{d.note}</p>}
          </div>
          <button className={`iconbtn ${ds.close}`} onClick={onClose} aria-label="Close"><Icon name="X" size={18} keep /></button>
        </header>
        <div className={ds.body}>
          {lines.length > 0 && (
            <section className={ds.section} aria-label="The math">
              <h3 className={ds.sectionTitle}>The math</h3>
              {tiles ? (
                /* A receipt: each part on its own line with its sign, a hairline, then the answer. */
                <div className={ds.card}>
                  {tiles.caption && <p className={ds.caption}>{derivWords(tiles.caption)}</p>}
                  <ul className={ds.tape} aria-label={`${tiles.terms.map((t, i) => `${i ? `${tiles.ops[i - 1]} ` : ""}${t}${tiles.labels ? ` (${tiles.labels[i]})` : ""}`).join(" ")} = ${tiles.answer}`}>
                    {tiles.terms.map((t, i) => (
                      <li key={i} className={ds.tapeRow} aria-hidden="true">
                        <span className={ds.tapeOp}>{i > 0 ? tiles.ops[i - 1] : ""}</span>
                        <span className={ds.tapeLabel}>{tiles.labels ? tiles.labels[i][0].toUpperCase() + tiles.labels[i].slice(1) : ""}</span>
                        <span className={ds.tapeValue}>{t}</span>
                      </li>
                    ))}
                    <li className={`${ds.tapeRow} ${ds.tapeTotal}`} aria-hidden="true">
                      <span className={ds.tapeOp}>=</span>
                      <span className={ds.tapeLabel}>{d.title}</span>
                      <span className={ds.tapeValue}>{tiles.answer}</span>
                    </li>
                  </ul>
                </div>
              ) : (
                <div className={ds.math}>
                  {lines.map((l, i) => l.startsWith("=")
                    ? <div key={i} className={`${ds.step} ${i === lastStep ? ds.answer : ""}`}><span className={ds.eq} aria-hidden="true">=</span><span>{l.replace(/^=\s*/, "")}</span></div>
                    : <p key={i} className={ds.rule}>{derivWords(l)}</p>)}
                </div>
              )}
            </section>
          )}
          {inputs.length > 0 && (
            <section className={ds.section} aria-label="What went in">
              <h3 className={ds.sectionTitle}>What went in</h3>
              <ul className={`${ds.card} ${ds.rows}`}>
                {inputs.map((r, i) => (
                  <li key={`${r.label}-${i}`} className={ds.row}>
                    <span className={ds.rowLabel}>{r.label}{r.hint && <span className={ds.rowHint}>{r.hint}</span>}</span>
                    <span className={ds.rowValue}>{r.value}</span>
                    {top > 0 && r.dollars != null && (
                      <span className={ds.bar} aria-hidden="true"><span className={`${ds.barFill} ${r.dollars < 0 ? ds.minus : ""}`} style={{ width: `${Math.max(2, (Math.abs(r.dollars) / top) * 100)}%` }} /></span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {(d.sources || []).length > 0 && (
            <section className={ds.section} aria-label="Where it comes from">
              <h3 className={ds.sectionTitle}>Where it comes from</h3>
              <ul className={`${ds.card} ${ds.sources}`}>
                {d.sources.map(([k, v]) => {
                  const [sys, what] = String(k).split(/\s·\s/);
                  const fresh = derivFresh(v);
                  return (
                    <li key={k} className={ds.source}>
                      <BrandMark id={derivBrand(k) || ""} name={sys} />
                      <span className={ds.sourceName}><b>{sys}</b>{what && <span className={ds.sourceWhat}>{what}</span>}</span>
                      <span className={`${ds.sourceWhen} ${ds[`fresh_${fresh}`]}`}><span className={ds.dot} aria-hidden="true" />{v}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          <section className={ds.section} aria-label="How sure we are">
            <h3 className={ds.sectionTitle}>How sure we are</h3>
            <div className={ds.card}><div className={ds.meter} role="meter" aria-valuemin={0} aria-valuemax={4} aria-valuenow={level} aria-valuetext={`${CV_CLAIM[d.claim]?.label || "No claim"}: ${sureWords}`}>
              {DERIV_STEPS.map((st0, i) => { const st = i === 3 && (d.claim === "obs" || d.claim === "calc") ? "Exact" : st0; return (
                <span key={st} className={ds.meterStep}>
                  <span className={`${ds.meterBar} ${i < level ? ds.meterOn : ""}`} />
                  <span className={`${ds.meterLabel} ${i === level - 1 ? ds.meterHere : ""}`}>{st}</span>
                </span>
              ); })}
            </div>
            <p className={ds.sureWords}>{sureWords}</p></div>
          </section>
          {d.eq && <p className={ds.ref}>Method reference: {d.eq}</p>}
        </div>
      </aside>
    </>
  );
}

/* ---------------------------------------------------------------- approval modal
   One approval, a preview of exactly what will change, the fence, the
   counter-metrics that would kill it, and the revert. */
/* The reason rule for cancelled cooked orders names no person and no shift, so a room on its own data gets it too, once
   its own figures put someone past their limit (the server checks the same thing again: server/tasks.ts). */
function voidReason(room) {
  return {
    title: VOID_TASK.title, where: `${room.name} · Toast permissions`, level: "A1 · Recommends", system: "Toast",
    diff: [[VOID_TASK.diff[0][0], "Server can cancel", "Manager PIN + reason"], ["Cancelling before it's sent", "Server can cancel", "No change"]],
    fence: "Only orders already sent to the kitchen. It never stops a cancel; it only asks who and why.",
    kill: ["Ticket time at the pass goes past 16 minutes (managers pulled off the floor)", "A manager takes over 2 minutes to OK a cancel"],
    window: "Each person's limit keeps being checked against their own sales, at about 1 false alarm a quarter.",
    revert: "Turn the permission back off in Toast. Nothing else changes.",
    value: "No claim until it verifies", claim: "none",
  };
}

function buildApprovals(d) {
  /* The rest are the sample's written approvals (its people, its shifts). A room on its own data has only the reason rule, when its figures call for it. */
  if (d.room.ownBase) return d.staff?.types?.postVoid?.over ? { "void-reason": voidReason(d.profile) } : {};
  const room = d.profile;
  /* A drafted schedule's rows and figures come from its own changes (lib/data/model.js draftPlan). */
  const dr = d.draft?.changes ? d.draft : null;
  const draftDiff = dr ? [...dr.changes.map((c) => c.label ? [c.label, '—', `+${c.hours * 60} min`] : [c.when, `${c.from} ${c.role.toLowerCase()}s`, `${c.to} ${c.role.toLowerCase()}s`]), ["Net hours", "—", `${dr.net > 0 ? '+' : ''}${dr.net} h`]] : [];
  const draftValue = dr ? (dr.cost == null ? "No pay rate on file for every role" : `${dr.cost >= 0 ? '+' : '−'}${cvMoney(Math.abs(dr.cost), { cents: Math.abs(dr.cost) % 1 !== 0 })} a week at average pay`) : "";
  const cand = (id) => d.candidates.find((c) => c.id === id);
  /* Tonight's cut, from the same send-home time, close and servers on as Service. */
  const cut = M.serviceCut(d.room);
  const hm = (m) => `${Math.floor(m / 60) % 12 || 12}:${String(m % 60).padStart(2, "0")}`;
  const cutWho = (d.room.queue || []).find((q) => q.approval === "tue-cut")?.when?.replace(/^staff:/, "") || "One server";
  const onNow = +((d.room.service?.tiles || []).find((t) => t[0] === "Servers on")?.[1]) || null;
  const testOf = (id) => (CV_DS?.proof || []).find((p) => p.id === id);
  const out = {
    "tue-cut": {
      title: `Cut one server at ${d.tokens.cutAt ?? "the send-home time"} tonight`, where: `${room.name} · Tuesday dinner`, level: "A2 · Drafts", system: "7shifts",
      diff: cut ? [[cutWho, `5:00 – ${hm(cut.end)} pm`, `5:00 – ${hm(cut.at)} pm`], ...(onNow ? [[`Floor count ${hm(cut.at)}–${hm(cut.end)} pm`, `${onNow} servers`, `${onNow - 1} servers`]] : [])] : [],
      fence: `Never below ${FENCE_DEFAULTS.minDinner} servers on dinner. Never cut after ${FENCE_DEFAULTS.cutBy}.`,
      kill: ["Average turn time goes past 52 minutes", "Ticket time at the pass goes past 16 minutes", "Covers per server-hour goes past 7.5"],
      window: `Logged as an execution record in the Tuesday dinner test${testOf("tue-dinner")?.held ? ` (${testOf("tue-dinner").held.replace(/^Window closes/, "closes")})` : ""}.`, revert: `${cutWho.split(" ")[0]} is notified and kept on call until ${FENCE_DEFAULTS.cutBy.replace(" pm", "")}. One tap restores the shift.`,
      value: d.tokens.cutTonight === "no estimate" ? "No wage on file" : `${d.tokens.cutTonight} potential tonight`, claim: "est",
    },
    "draft-schedule": {
      title: "Publish next week's drafted schedule", where: `${room.name} · Nov 2 – 8`, level: "A2 · Drafts", system: "7shifts",
      diff: draftDiff,
      fence: "Never below 3 servers at any open hour. No change inside 24 hours of a shift without the GM.",
      kill: ["Turn time past 52 minutes on any changed service", "Covers per server-hour past 7.5", "Two or more call-outs on a changed shift"],
      window: "Opens a 3-week monitoring window against matched services at the other two locations.", revert: "The previous schedule is kept as a version. Restore it in one step until Nov 1.",
      value: draftValue, claim: "est",
    },
    "bk-draft": {
      title: "Publish next week's drafted schedule", where: `${room.name} · Nov 2 – 8`, level: "A1 · Recommends", system: "7shifts",
      diff: draftDiff,
      fence: "Never below 2 servers at lunch, 4 on weekend dinner. No Friday cuts until the reversal review closes.",
      kill: ["Turn time past 52 minutes on any changed service", "Lunch ticket time past 16 minutes"],
      window: "Opens a 4-week window against matched services at Oakland and Walnut Creek.", revert: "The previous schedule is kept as a version.",
      value: draftValue, claim: "est",
    },
    "wc-draft": {
      title: "Start Sunday brunch staff 30 minutes earlier", where: `${room.name} · Sunday Nov 8`, level: "A3 · Executes within a fence", system: "7shifts",
      diff: draftDiff,
      fence: "Brunch labor under 22% of brunch sales. Never more than one hour net added without the owner.",
      kill: ["Brunch labor past 22% of sales", "First-wave ticket time not improving after 3 Sundays"],
      window: "Opens a 6-week window against Sundays before the change.", revert: "One tap restores the old start times.",
      value: cand("wc-brunch")?.value >= 1 ? `about ${cvMoney(Math.round(cand("wc-brunch").value))}/wk expected, ${draftValue.toLowerCase()}` : draftValue, claim: cand("wc-brunch")?.value >= 1 ? "mod" : "est",
    },
    "void-reason": voidReason(room),
    "delivery-markup": {
      /* The delivery apps this room sells on, from its own channels (a real room may have others than the sample's two). */
      title: "Raise delivery prices 10%", where: `${room.name} · ${(d.chan.delivery.length ? d.chan.delivery.map((c) => c.name) : ["Delivery app"]).join(" and ")} menus`, level: "A1 · Recommends", system: "Toast delivery menus",
      diff: [...(d.chan.delivery.length ? d.chan.delivery : [{ name: "Delivery app" }]).map((c) => [`${c.name} prices`, "Dine-in prices", "+10%, rounded to $0.50"]), ["Dine-in and takeout", "—", "No change"]],
      fence: "Delivery prices at most 12% above dine-in. One delivery price change per 6 weeks.",
      kill: ["Delivery orders fall more than 20% against takeout", "App rating drops below 4.5", "Refund rate rises"],
      window: "A delivery price can’t be tested here yet, so nothing is counted as saved: the figure stays Estimated. Sales channels keeps showing what each delivery order leaves.",
      revert: "Restore dine-in prices on the apps from Toast.",
      /* Same range as the call on Sales channels and Lever Check (winText: the low end never below $0); none until every delivery channel is costed. */
      value: d.chan.markupHi == null ? "Not sized until every delivery app's fees and packaging are in" : `${cvMoney(Math.max(0, Math.round(d.chan.markupLo)))} to ${cvMoney(Math.round(d.chan.markupHi))}/wk estimated`, claim: d.chan.markupHi == null ? "none" : "est",
    },
  };
  return out;
}

/** Look up an approval. "price:<dish>:<price>" builds one from the current menu. */
function cvApproval(id) {
  if (CV_APPROVALS[id]) return CV_APPROVALS[id];
  const m = /^price:([\w-]+):([\d.]+)$/.exec(id || "");
  if (!m) return null;
  const item = CV_MENU.find((x) => x.key === m[1]);
  if (!item) return null;
  const to = +m[2];
  const sim = M.priceMoveFor(CV_D, item, to); // Price Lab: the figure Menu prices and the plan show for this move
  return {
    title: `Change the ${item.name.toLowerCase()} from ${cvMoney(item.price, { cents: true })} to ${cvMoney(to, { cents: true })}`, where: `${CV_ROOM.name} · menu`, level: "A1 · Recommends", system: "Toast menu",
    diff: [[item.name, cvMoney(item.price, { cents: true }), cvMoney(to, { cents: true })], ["Menu reprint", "—", "Table cards only"]],
    fence: "Price moves under 8%. One price change per item per 6 weeks.",
    kill: [`${item.name} units drop more than ${Math.max(5, Math.round(Math.abs(item.e || 0.5) * 15))}% vs matched weeks`, "Check average drops on tables that order it", "Comps on the dish rise"],
    window: "Opens a 6-week difference-in-differences window against items whose price did not move.", revert: `Restore ${cvMoney(item.price)} in Toast. The test closes as no claim.`,
    value: sim ? `about ${cvMoney(Math.round(sim.delta))}/wk expected` : "not priceable from data", claim: "mod",
  };
}

/** A price approval checked against the room's saved fences: size of the move, and weeks since the last one on that dish. */
function fenceBreach(id, eng) {
  const m = /^price:([\w-]+):([\d.]+)$/.exec(id || "");
  if (!m) return null;
  const item = CV_MENU.find((x) => x.key === m[1]);
  if (!item) return null;
  const f = eng?.actions?.[CV_D.id]?.fences?.f ?? { maxPrice: 8, priceGap: 6 };
  const pct = ((+m[2] - item.price) / item.price) * 100;
  if (Math.abs(pct) > f.maxPrice + 1e-9) return `A ${pct.toFixed(1)}% move is past your fence of ${f.maxPrice}% for a single price change. Change the limit on Limits & alerts, or pick a smaller step.`;
  const last = (eng?.tasks || []).filter((t) => t.roomId === CV_D.id && t.approvalId.startsWith(`price:${m[1]}:`) && t.approvalId !== id && t.status !== "cancelled")
    .map((t) => new Date(t.createdAt).getTime()).sort((a, b) => b - a)[0];
  if (last && Date.now() - last < f.priceGap * 7 * 864e5) return `The ${item.name.toLowerCase()} was repriced ${Math.round((Date.now() - last) / 864e5)} days ago. Your fence allows one move every ${f.priceGap} weeks.`;
  return null;
}

/** A price change whose margin rests on a cost we only estimated is refused, whichever screen asked for it. */
function inputBlock(id) {
  const m = /^price:([\w-]+):([\d.]+)$/.exec(id || "");
  if (!m) return null;
  const c = CV_D.candidates.find((x) => x.kind === "price" && x.item === m[1]) || { kind: "price", item: m[1] };
  return findingBlocked(c, CV_D.room);
}

function ApprovalModal({ id, onClose, onConfirm, eng }) {
  const a = cvApproval(id);
  const blockedBy = inputBlock(id);
  const breach = fenceBreach(id, eng);
  const [step, setStep] = React.useState("review");
  const ref = React.useRef(null);
  useDialogFocus(ref, onClose);
  // A schedule change is checked against the pay rules for where the room is (lib/ai/playbook.js tables only).
  const pay = a && a.system === "7shifts" ? payRuleCheck(CV_D.profile, { sameDay: /\b(tonight|today)\b/i.test(a.title) }) : null;
  if (!a) return null;
  return (
    <>
      <div className="cv-scrim" style={{ zIndex: "var(--z-modal)" }} onClick={onClose} />
      <div ref={ref} className="cv-modal" role="dialog" aria-modal="true" aria-labelledby="cv-approval-title">
        <div className="hd">
          <div className="cv-col" style={{ gap: 6 }}>
            <span className="cv-over">{a.where}</span>
            <span className="cv-h3" id="cv-approval-title" tabIndex={-1} data-autofocus>{a.title}</span>
            <div className="cv-row"><Pill icon="UserCheck" title={`Autonomy ${a.level}`}>Needs your approval</Pill><Claim k={a.claim} /><span className="cv-small cv-muted">{a.value}</span></div>
          </div>
          <button className="iconbtn" onClick={onClose} aria-label="Close"><Icon name="X" size={18} keep /></button>
        </div>
        {step === "review" ? (
          <>
            <div className="bd">
              <div className="cv-col" style={{ gap: 8 }}>
                <span className="cv-over">Exactly what to change in {a.system}</span>
                <div className="cv-diff">
                  <div className="r h"><span>What</span><span>Now</span><span>After</span></div>
                  {a.diff.map(([w, was, now]) => <div className="r" key={w}><span>{w}</span><span className="was">{was}</span><span className="now">{now}</span></div>)}
                </div>
              </div>
              <div className="cv-grid g2">
                <div className="cv-col" style={{ gap: 8 }}>
                  <span className="cv-over">Your fence</span>
                  <span className="cv-small">{a.fence}</span>
                </div>
                <div className="cv-col" style={{ gap: 8 }}>
                  <span className="cv-over">While this runs, we watch. We stop and tell you if</span>
                  <ul className="cv-ul">{a.kill.map((k) => <li key={k}><Icon name="ShieldAlert" size={14} />{k}</li>)}</ul>
                </div>
              </div>
              {pay && (
                <div className="cv-col" style={{ gap: 8 }} data-pay-rules>
                  <span className="cv-over">Pay rules to clear first · {pay.where}</span>
                  {pay.rules.length > 0 && <ul className="cv-ul">{pay.rules.map((r) => <li key={r.id}><Icon name="Scale" size={14} /><span><b>{r.name}.</b> {r.text}</span></li>)}</ul>}
                  <span className="cv-xs cv-muted">{pay.caveat}</span>
                </div>
              )}
              <Callout icon="Timer">{a.window}</Callout>
              <Callout icon="Undo2">{a.revert}</Callout>
              {blockedBy && <Callout tone="bad" icon="TriangleAlert">{blockedBy}</Callout>}
              {breach && <Callout tone="bad" icon="Fence">{breach}</Callout>}
            </div>
            <div className="ft">
              <Button variant="ghost" onClick={onClose}>Not now</Button>
              <Button icon="Check" disabled={!!breach || !!blockedBy} onClick={() => { if (onConfirm && onConfirm(id) === false) { onClose(); return; } setStep("done"); }}>Approve</Button>
            </div>
          </>
        ) : (
          <>
            <div className="bd">
              <Callout tone="good" icon="CircleCheck">Approved. Coversight can&apos;t write to {a.system} yet, so this is now a task with the exact steps: make the change there, then tap Done. {/^price:/.test(id) ? "The next Toast upload confirms guests are paying the new price, and the test window opens on its own." : "It's logged with your name and the time."}</Callout>
            </div>
            <div className="ft"><Button onClick={onClose}>Done</Button></div>
          </>
        )}
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- tiny charts */
function cvScale(d0, d1, r0, r1) { const k = (r1 - r0) / ((d1 - d0) || 1); return (v) => r0 + (v - d0) * k; }

function MiniBars({ values, color = "var(--accent)", h = 48, neg = "var(--money-down)" }) {
  const w = 300, max = Math.max(...values.map(Math.abs)) || 1, bw = w / values.length;
  return (
    <svg className="cv-chart" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" style={{ height: h }} aria-hidden="true">
      {values.map((v, i) => { const bh = (Math.abs(v) / max) * (h - 4); return <rect key={i} x={i * bw + 2} y={h - bh} width={bw - 4} height={bh} rx="2" fill={v < 0 ? neg : color} />; })}
    </svg>
  );
}

cvLoad(SEED, "oakland");

export { CvCtx, useCv, cvMoney, cvPct, cvRound, cvLoad, cvFill, cvApproval, CV_DS, CV_D, CV_GROUP, CV_ROOM, CV_NOW, CV_DAILY, CV_ACCRUAL_START, CV_DAYS_TO_DATE, CV_SUB, CV_LOCS, CV_MENU, CV_CM_UNWEIGHTED, CV_CM_WEIGHTED, cvPriceMove, cvPriceMoveInterval, CV_INVOICES, CV_PRICE_LEG, CV_MIX_LEG, CV_PERSIST, cvPlanCandidates, cvChoosePlan, CV_EXPOSURE, CV_SALMON, CV_SALMON_WK, CV_SALMON_LOST, CV_PROOF, CV_OUTCOME, CV_DERIV, CV_CLAIM, Claim, Money, Pill, Outcome, Callout, Interval, PageHead, SampleNote, DerivDrawer, ApprovalModal, CV_APPROVALS, cvScale, MiniBars };
