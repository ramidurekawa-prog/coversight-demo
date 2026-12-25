'use client';

import * as React from 'react';

import { useEngine } from '../../engine';
import { DEFAULT_TZ, localDay, isActive, queueSummary, queueView, todayCards } from '../../../lib/data/page/today';
import { staffingCards } from '../../../lib/data/page/staffing';
import { roomNow } from '../../../lib/data/room-clock';
import { handledBoard, leadCard, todoCount } from '../../../lib/ai/handled';
import { CV_D } from '../core';

/* Today's counts for the sidebar badge, by the same rules as the Today page
 * (lib/data/page/today.js). The page reports the server's copy of the queue
 * here when it has one, so the badge and the page never disagree. */

const remote = new Map(); // `${roomId}` → queue view from /api/page/today
const staffingOf = new Map(); // `${roomId}` → the staffing cards Today last built (with Covercast in hand)
const subs = new Set();

/** Called by the Today page whenever it has the server's view of the queue. */
export function reportTodayView(roomId, view) {
  remote.set(roomId, view);
  subs.forEach((f) => f());
}

/** Called by the Today page with the staffing cards it shows. */
export function reportStaffing(roomId, cards) {
  if (staffingOf.get(roomId) === cards) return;
  staffingOf.set(roomId, cards);
  subs.forEach((f) => f());
}

/** Today's counts for the room in view: { total, ready, blocked, handled, todo, ... }. `todo` is the number Today shows on "Your to-do". */
export function useTodayCounts() {
  const eng = useEngine();
  const [, bump] = React.useReducer((n) => n + 1, 0);
  React.useEffect(() => { subs.add(bump); return () => { subs.delete(bump); }; }, []);
  const tz = CV_D.room.tz || DEFAULT_TZ;
  const today = localDay(Date.now(), tz, CV_D.room.dayStartsAt);
  const own = !!CV_D.room.fromToast;
  const saved = eng.actions?.[CV_D.id] || {};
  const testing = (eng.windows || []).filter((w) => w.roomId === CV_D.id && (w.status === 'running' || w.status === 'waiting')).map((w) => w.lever);
  const tasks = (eng.tasks || []).filter((t) => t.roomId === CV_D.id);
  /* Until Today has been opened, the staffing call is read without waiting for Covercast: the badge never starts a forecast on another page. */
  const at = roomNow(CV_D.room, new Date());
  const staffing = staffingOf.get(CV_D.id)
    || staffingCards(CV_D.room, { today: at.date, nowMin: at.minutes, fences: saved.fences ?? null, cc: null, tasks, entries: eng.inputs?.[CV_D.id] || {}, adjust: saved['staffing.adjust'] ?? null });
  const cards = todayCards(CV_D, { today, testing, dismissed: saved.findings || {}, tasks, staffing, noTests: eng.org?.shadow?.status === 'active' });
  const view = remote.get(CV_D.id) || queueView(saved.queue || null, { today, own, tz, cards });
  const lead = leadCard(cards.filter((c) => isActive(c, view) && !c.blocked));
  return { ...queueSummary(cards, view), todo: todoCount(handledBoard(CV_D, { cards, view, profile: CV_D.profile }), lead) };
}
