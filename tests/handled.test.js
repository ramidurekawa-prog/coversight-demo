import { describe, expect, it } from 'vitest';

import { bandTotals, handledBoard, handledIssues, handledLine, NEEDS_YOU_MAX, STAGES, TRACK } from '../lib/ai/handled.js';
import { deriveRoom } from '../lib/data/model.js';
import { applyOp, queueView, todayCards } from '../lib/data/page/today.js';
import { SEED } from '../lib/data/seed.js';

const today = '2026-11-30';
const rooms = Object.keys(SEED.rooms);
const boardFor = (id, saved = null) => {
  const d = deriveRoom(SEED, id);
  const cards = todayCards(d, { today });
  const view = queueView(saved, { today, own: false, cards });
  return { d, cards, view, board: handledBoard(d, { cards, view }) };
};

describe('one record per issue', () => {
  it.each(rooms)('%s: every finding, card and test appears exactly once', (id) => {
    const { d, cards, view } = boardFor(id);
    const issues = handledIssues(d, { cards, view });
    const ids = issues.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const f of d.candidates.filter((c) => c.value > 0.5)) expect(ids, f.id).toContain(`issue:${f.id}`);
    for (const p of d.proofs) expect(ids, p.id).toContain(`test:${p.id}`);
    expect(issues.length).toBeGreaterThanOrEqual(cards.length);
  });

  it.each(rooms)('%s: every issue has a known stage, a band, a step on the track and a short line', (id) => {
    const { board } = boardFor(id);
    for (const i of [...board.you, ...board.handling, ...board.proven, ...board.closed]) {
      expect(STAGES[i.stage], i.id).toBeTruthy();
      expect(i.band).toBe(STAGES[i.stage].band);
      expect(i.step).toBeGreaterThanOrEqual(0);
      expect(i.step).toBeLessThan(TRACK.length);
      expect(i.doing.split(' ').length, i.doing).toBeLessThanOrEqual(6);
      if (i.progress != null) expect(i.progress).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('held findings never ask for a yes', () => {
  it('the held salmon price waits on data, with Coversight, not on Today’s ask list', () => {
    const { board } = boardFor('oakland');
    const salmon = [...board.you, ...board.handling].find((i) => i.id === 'issue:salmon');
    expect(salmon.stage).toBe('waiting_data');
    expect(salmon.band).toBe('handling');
    expect(salmon.held).toBeTruthy();
  });
  it.each(rooms)('%s: nothing in "you" is held', (id) => {
    expect(boardFor(id).board.you.every((i) => !i.held)).toBe(true);
  });
});

describe('the ask list stays short', () => {
  it.each(rooms)('%s: at most five asks, the rest counted', (id) => {
    const { board } = boardFor(id);
    expect(board.you.length).toBeLessThanOrEqual(NEEDS_YOU_MAX);
    expect(board.you.length + board.more).toBe(board.counts.you);
  });
});

describe('decisions move an issue along', () => {
  it('a card done today leaves the ask list and closes', () => {
    const { cards } = boardFor('oakland');
    const first = cards.find((c) => !c.blocked && !c.approval);
    const saved = applyOp(null, { op: 'done', cardId: first.id }, { cards, today, own: false });
    const { board } = boardFor('oakland', saved);
    expect(board.you.some((i) => i.title === first.title)).toBe(false);
    expect(board.closed.some((i) => i.title === first.title && i.stage === 'done')).toBe(true);
  });
  it('a card handed to the kitchen manager is with the team, named', () => {
    const { cards } = boardFor('oakland');
    const first = cards.find((c) => !c.blocked && !c.approval);
    const saved = applyOp(null, { op: 'assign', cardId: first.id, to: 'kitchen' }, { cards, today, own: false });
    const i = boardFor('oakland', saved).board.handling.find((x) => x.title === first.title);
    expect(i.stage).toBe('with_team');
    expect(i.owner).toBe('Kitchen manager');
  });
});

describe('money keeps its claim', () => {
  it.each(rooms)('%s: totals are per claim and never include a prevented cost', (id) => {
    const { d, cards, view } = boardFor(id);
    const issues = handledIssues(d, { cards, view });
    const totals = bandTotals(issues);
    for (const rows of Object.values(totals)) {
      const keys = rows.map((r) => `${r.claim}|${r.unit}`);
      expect(new Set(keys).size).toBe(keys.length);
    }
    const prevented = issues.filter((i) => i.money?.prevent).reduce((s, i) => s + i.money.dollars, 0);
    const counted = Object.values(totals).flat().reduce((s, r) => s + r.dollars, 0);
    const all = issues.filter((i) => i.money).reduce((s, i) => s + i.money.dollars, 0);
    expect(counted).toBe(all - prevented);
  });
  it('proven money is bookable and comes from the verified change', () => {
    const { d, board } = boardFor('oakland');
    const win = board.proven.find((i) => i.id === 'test:thu-prep');
    expect(win.money.claim).toBe('book');
    expect(win.money.dollars).toBe(Math.round(d.banked.live.find((p) => p.id === 'thu-prep').bookable));
  });
  it('the top line carries no figures', () => {
    for (const id of rooms) expect(handledLine(boardFor(id).board)).not.toMatch(/\$|\d+%/);
  });
});
