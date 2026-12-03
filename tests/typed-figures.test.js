// Numbers are computed, never typed. The sample's written content (Today's
// cards, alarms, area notes, labor and kitchen notes, schedule drafts, the
// reasons behind a move or a test) may name an action ("one server", "10%
// markup", "Saturday 6–9 pm") but any figure it states about the data must
// come from a {token} the model fills. These tests fail on a typed figure, so
// a sentence can never disagree with the number beside it.
import { describe, expect, it } from 'vitest';
import { SEED } from '../lib/data/seed.js';
import { deriveRoom, draftPlan, serviceCut, trimWindow } from '../lib/data/model.js';
import { overtimePremium, rulesFor } from '../lib/data/pay-rules.js';
import { accrualDaysIn, samplePackage, sampleInvoices } from '../lib/data/sample-close.js';

const ROOMS = Object.keys(SEED.rooms);
const D = Object.fromEntries(ROOMS.map((id) => [id, deriveRoom(SEED, id)]));

/** A stated figure: money, a percentage, or a count of hours, covers, minutes, days, weeks or excursions. */
const FIGURE = /\$\s?[−-]?\d|\d+(\.\d+)?\s?%|\b\d+(\.\d+)?\s(hours?|covers?|server-hours?|minutes?|days?|weeks?|excursions?|intervals?)\b/i;
/** The change itself, not a figure about the data: an action's own size or timing. */
const ACTION = /\b\d+ minutes earlier\b|\b\d+% (delivery )?markup\b|\b(last )?28 days\b/gi; // the period a control chart reads is a label, not a figure
const bare = (s) => String(s || '').replace(/\{[\w-]+\}/g, '').replace(ACTION, '');

function contentOf(r) {
  const out = [];
  const push = (where, s) => { if (s) out.push([where, s]); };
  r.queue.forEach((q) => ['title', 'value', 'body', 'change', 'means', 'affects'].forEach((k) => push(`queue.${q.id}.${k}`, q[k])));
  r.alarms.forEach((a, i) => push(`alarms[${i}]`, a.body));
  Object.entries(r.areas || {}).forEach(([k, v]) => push(`areas.${k}`, v[1]));
  push('labour.note', r.labour?.note);
  push('labour.draft.why', r.labour?.draft?.why);
  push('tickets.manager', r.tickets?.manager);
  r.candidates.forEach((c) => push(`candidates.${c.id}.why`, c.why));
  return out;
}

describe('room content states no typed figure', () => {
  for (const id of ROOMS) {
    it(`${id}: every figure in its written content is a token`, () => {
      for (const [where, s] of contentOf(SEED.rooms[id])) expect(bare(s), `${id} ${where}: ${s}`).not.toMatch(FIGURE);
    });
  }
  it('test reasons quote their own record', () => {
    for (const p of SEED.proof) if (p.reason) expect(bare(p.reason), `${p.id}: ${p.reason}`).not.toMatch(/\$\s?[−-]?\d/);
  });
  it('every token in the content resolves', () => {
    for (const id of ROOMS) {
      const d = D[id];
      const texts = [...d.queue.flatMap((q) => [q.title, q.value, q.body, q.change]), ...d.areas.map((a) => a.note), ...d.candidates.map((c) => c.why), d.draft?.note];
      for (const t of texts.filter(Boolean)) {
        const filled = t.replace(/\{[\w-]+\}/g, (m) => (d.tokens[m.slice(1, -1)] != null ? 'ok' : m));
        if (d.candidates.some((c) => c.why === t) || d.areas.some((a) => a.note === t) || t === d.draft?.note) expect(t, `${id}: ${t}`).not.toMatch(/\{[\w-]+\}/);
        else expect(filled, `${id}: ${t}`).not.toMatch(/\{[\w-]+\}/);
      }
    }
  });
});

describe('labor money is priced from the team, the rules and the room’s own hours', () => {
  it('overtime moves are hours past the weekly line × the person’s rate × the premium', () => {
    for (const id of ROOMS) {
      const d = D[id];
      for (const c of d.candidates.filter((x) => x.ot)) {
        const person = d.room.staff.find((s) => s.name === c.who);
        const law = rulesFor(d.profile);
        expect(c.value).toBeCloseTo((person.projected - law.weekly) * person.rate * law.premium, 6);
        expect(c.value).toBeCloseTo(overtimePremium(person, d.profile).value, 6);
        expect(d.tokens.otPrevented).toBe(`$${Math.round(c.value)}`);
      }
    }
  });
  it('a server cut is priced at servers’ own average pay, the same on Service, Today and the approval', () => {
    for (const id of ROOMS) {
      const r = SEED.rooms[id];
      const servers = r.staff.filter((s) => /server/i.test(s.role) && s.hours > 0);
      const avg = servers.reduce((t, s) => t + s.rate * s.hours, 0) / servers.reduce((t, s) => t + s.hours, 0);
      expect(r.levers.serverWage).toBeCloseTo(Math.round(avg * 100) / 100, 6);
      const cut = serviceCut(r);
      if (cut) {
        expect(cut.value).toBe(Math.round(cut.hours * r.levers.serverWage));
        expect(D[id].tokens.cutTonight).toBe(`$${cut.value}`);
      }
    }
  });
  it('a trim is the idle server-hours the room’s own service data shows, at servers’ pay', () => {
    for (const id of ROOMS) for (const c of D[id].candidates.filter((x) => x.trim)) {
      const t = trimWindow(SEED.rooms[id], c);
      expect(c.value).toBeCloseTo(t.idle * t.wage, 6);
      expect(c.why).toContain(`${Math.round(t.idle * 10) / 10} idle server-hour`);
    }
  });
  it('a drafted schedule’s net hours and cost are the sum of its own changes', () => {
    for (const id of ROOMS) {
      const dr = draftPlan(SEED.rooms[id]);
      if (!dr?.changes) continue;
      expect(dr.net).toBe(dr.changes.reduce((t, c) => t + (c.to - c.from) * c.hours, 0));
      expect(dr.cost).toBeCloseTo(dr.changes.reduce((t, c) => t + c.delta * c.rate, 0), 6);
      if (dr.net < 0) expect(dr.note).toMatch(/saves/);
      if (dr.net > 0) expect(dr.note).toMatch(/adds/);
    }
  });
});

describe('the sample’s close is computed from its packets', () => {
  it('accrual days per month match each packet’s own day counts', () => {
    for (const p of SEED.proof.filter((x) => x.outcome === 'verified' || x.outcome === 'limited')) {
      expect(accrualDaysIn(p, '2026-09', SEED.now.iso), p.id).toBe(p.septDays);
      expect(accrualDaysIn(p, '2026-10', SEED.now.iso), p.id).toBe(p.octDays);
      const q3 = ['2026-07', '2026-08', '2026-09'].reduce((t, m) => t + accrualDaysIn(p, m, SEED.now.iso), 0);
      expect(q3, p.id).toBe(p.q3Days);
    }
  });
  it('reconciled is the lesser of the claim and the books; the invoice is subscription plus the fee share', () => {
    const pk = samplePackage(SEED, '2026-09');
    for (const r of pk.rows) if (r.eligible && r.books != null) expect(r.rec).toBe(Math.min(r.op, r.books));
    const [, , sep] = sampleInvoices(SEED, ['2026-07', '2026-08', '2026-09']);
    expect(sep.reconciled).toBe(Math.round(pk.reconciled));
    expect(sep.sub).toBe(sep.perRoom * ROOMS.length);
    expect(sep.fee).toBeCloseTo(sep.reconciled * (sep.feePct / 100), 6);
    // The bridge only subtracts: books = claim − timing − variance.
    const lead = pk.rows.find((r) => r.timing);
    expect(Math.round(lead.op) - lead.timing - lead.variance).toBe(lead.books);
  });
});
