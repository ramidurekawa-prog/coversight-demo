import { describe, expect, it } from 'vitest';

import { actionTabs, bandTotals, dueState, handledBoard, handledIssues, handledLine, NEEDS_YOU_MAX, RESULT_DAYS, STAGES, TABS, TRACK } from '../lib/ai/handled.js';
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

describe('Today’s action list (2026-12-10): one place to take, manage and track every action', () => {
  const tasksFor = (list) => {
    const d = deriveRoom(SEED, 'oakland');
    const cards = todayCards(d, { today, tasks: list });
    const view = queueView(null, { today, own: false, cards });
    return { d, cards, board: handledBoard(d, { cards, view, tasks: list, now: Date.parse('2026-11-30T12:00:00Z') }) };
  };

  it('the life of an action is four plain steps, and every stage sits on one, in one list', () => {
    expect(TRACK).toEqual(['Suggested', 'Approved', 'Done', 'Proven']);
    expect(TABS.map((t) => t.id)).toEqual(['todo', 'doing', 'results']);
    for (const st of Object.values(STAGES)) {
      expect(st.step).toBeLessThan(TRACK.length);
      expect(['todo', 'doing', 'results', 'later', 'skipped']).toContain(st.tab);
    }
    // Only a verified test is on the last step.
    expect(Object.entries(STAGES).filter(([, st]) => st.step === 3).map(([k]) => k).sort()).toEqual(['paused', 'proven']);
  });

  it('work approved on another page is tracked here, once, with its owner and date; a finding with a task is not also lined up', () => {
    const t = { id: 't-1', roomId: 'oakland', approvalId: 'lever:ribeye', title: 'Raise the ribeye', status: 'open', owner: 'Marcus Rivera', ownerId: 'gm', due: '2026-12-01', version: 2 };
    const { board } = tasksFor([t]);
    const i = board.tabs.doing.find((x) => x.id === 'task:t-1');
    expect(i).toMatchObject({ stage: 'with_team', step: 1, owner: 'Marcus Rivera', ownerId: 'gm', due: '2026-12-01', taskId: 't-1', tab: 'doing' });
    expect(i.money?.claim).toBeTruthy();
    expect(board.tabs.later.some((x) => x.id === 'issue:ribeye')).toBe(false);
    const all = [...board.you, ...board.handling, ...board.proven, ...board.closed].map((x) => x.id);
    expect(new Set(all).size).toBe(all.length);
  });

  it('a task moves along the steps by its status, and a confirmed one leaves after RESULT_DAYS', () => {
    const base = { roomId: 'oakland', title: 'X', approvalId: 'kitchen:x' };
    const recent = new Date(Date.parse('2026-11-30T12:00:00Z') - 2 * 864e5).toISOString();
    const old = new Date(Date.parse('2026-11-30T12:00:00Z') - (RESULT_DAYS + 1) * 864e5).toISOString();
    const { board } = tasksFor([
      { ...base, id: 'a', approvalId: 'k:a', status: 'done' },
      { ...base, id: 'b', approvalId: 'k:b', status: 'mismatch' },
      { ...base, id: 'c', approvalId: 'k:c', status: 'verified', checkedAt: recent },
      { ...base, id: 'd', approvalId: 'k:d', status: 'verified', checkedAt: old },
      { ...base, id: 'e', approvalId: 'k:e', status: 'cancelled' },
    ]);
    const by = (id) => [...board.tabs.todo, ...board.handling, ...board.closed].find((x) => x.id === `task:${id}`);
    expect(by('a')).toMatchObject({ stage: 'checking', tab: 'doing', step: 2 });
    expect(by('b')).toMatchObject({ stage: 'check_it', tab: 'todo' });
    expect(by('c')).toMatchObject({ stage: 'confirmed', tab: 'results', step: 2 });
    expect(by('d')).toBeUndefined();
    expect(by('e')).toBeUndefined();
  });

  it('the tracker never calls unproven money saved: Results counts only proven, at its bookable rate', () => {
    const { d, board } = tasksFor([]);
    expect(board.tabs.money.results).toEqual([{ claim: 'book', unit: '/wk', dollars: Math.round(d.banked.live.find((p) => p.id === 'thu-prep').bookable), count: 1 }]);
    for (const tab of ['todo', 'doing', 'results']) {
      for (const m of board.tabs.money[tab]) expect(m.dollars).toBeGreaterThan(0);
      const keys = board.tabs.money[tab].map((m) => `${m.claim}|${m.unit}`);
      expect(new Set(keys).size).toBe(keys.length);
    }
    expect(board.tabs.money.todo.every((m) => m.claim !== 'book')).toBe(true);
    expect(actionTabs([]).counts).toEqual({ todo: 0, doing: 0, results: 0, later: 0 });
  });

  it('a test shows how far it has run, as a share', () => {
    const { board } = tasksFor([]);
    for (const i of board.tabs.doing.filter((x) => x.stage === 'testing')) {
      expect(i.progress).toBeGreaterThan(0);
      expect(i.progress).toBeLessThan(1);
    }
  });

  it('only an approved change not made yet can be late', () => {
    expect(dueState({ stage: 'with_team', due: '2026-11-29' }, '2026-11-30')).toBe('late');
    expect(dueState({ stage: 'with_team', due: '2026-11-30' }, '2026-11-30')).toBe('today');
    expect(dueState({ stage: 'with_team', due: '2026-12-02' }, '2026-11-30')).toBe(null);
    expect(dueState({ stage: 'checking', due: '2026-11-29' }, '2026-11-30')).toBe(null);
  });
});
