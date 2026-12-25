'use client';

/* Supplier invoices on screen: what is waiting to be checked, and everything
 * done to it. On the server it is one route (/api/bills); in the browser-only
 * demo the same drafts live in this tab and save through the engine, so
 * typing, spreadsheets and the try-it invoice all work with no account. */

import * as React from 'react';

import { engine, useEngine } from '../engine';
import { billKey, isBillRow, mergeBillRows, NO_NUMBER } from '../../lib/data/bill-rows';
import { billRows, checkBill, nameKey, toDraft } from '../../lib/data/bills';
import { jfetch } from './pages/inputs-data';
import { pagesOf } from './photos';

const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const NONE = { items: [], docs: {}, names: {}, mayWrite: true, reads: false, mail: { ready: false, sample: true, mayChange: false, address: null, code: null, lastAt: null } };

/* The page is drawn afresh whenever the room's data changes (a save), so what each room showed last is kept here. */
const kept = new Map();

/** The room's saved invoice rows, as this screen holds them. */
const savedRows = (room) => engine.get().inputs?.[room]?.invoices?.rows ?? [];

/**
 * @param {string} room @param {any} ctx billContext() of the room in view
 */
export function useBills(room, ctx) {
  const server = useEngine().mode === 'server';
  const key = `${server}:${room}`;
  const [view, setView] = React.useState(() => kept.get(key) ?? (server ? null : NONE));
  const [error, setError] = React.useState(/** @type {string | null} */ (null));
  const alive = React.useRef(true);
  const put = React.useCallback((next) => { kept.set(key, next); if (alive.current) setView(next); }, [key]);
  const load = React.useCallback(async () => {
    if (!server) return;
    try { put(await jfetch(`/api/bills?room=${encodeURIComponent(room)}`)); if (alive.current) setError(null); } catch (e) { if (alive.current) setError(e.message); }
  }, [server, room, put]);

  React.useEffect(() => { alive.current = true; setView(kept.get(key) ?? (server ? null : NONE)); void load(); return () => { alive.current = false; }; }, [key, load]); // eslint-disable-line react-hooks/exhaustive-deps

  // Asked again only while something is being read, and only while someone is looking.
  const reading = !!view?.items.some((i) => i.status === 'reading');
  React.useEffect(() => {
    if (!server || !reading) return undefined;
    const t = setInterval(() => { if (!document.hidden) void load(); }, 4000);
    return () => clearInterval(t);
  }, [server, reading, load]);

  const local = (change) => put(change(kept.get(key) ?? NONE));
  const op = async (body) => {
    const r = await jfetch('/api/bills', { method: 'POST', body: JSON.stringify({ roomId: room, ...body }) });
    put(r.view);
    if (r.changed) await engine.hydrate();
    return r;
  };

  const commitLocal = (draft, id) => {
    const rows = billRows(draft), k = billKey({ vendor: draft.vendor, invoice: draft.invoice || NO_NUMBER, date: draft.date });
    const prior = savedRows(room).filter((r) => !(draft.editing && isBillRow(r) && billKey(r) === draft.editing));
    local((v) => {
      const names = { ...v.names }, docs = { ...v.docs };
      draft.lines.forEach((l) => { if (l.printed && l.item) names[nameKey(draft.vendor, l.printed)] = l.item; });
      const item = v.items.find((i) => i.id === id);
      docs[k] = { docs: item?.docs ?? docs[draft.editing ?? k]?.docs ?? [], via: item?.via ?? 'typed', extras: draft.extras, at: new Date().toISOString() };
      return { ...v, names, docs, items: v.items.filter((i) => i.id !== id) };
    });
    engine.commit('invoices', room, mergeBillRows(prior, rows), `${draft.vendor} invoice ${draft.invoice || ''}`.trim());
  };
  const waiting = (drafts, more) => local((v) => ({ ...v, items: [...drafts.map((d) => ({ id: uid(), status: 'check', via: 'file', docs: [], at: new Date().toISOString(), error: null, draft: d, ...more })), ...v.items] }));
  const read = (raw) => toDraft(raw, { vendors: ctx.vendors, items: ctx.items, names: (kept.get(key) ?? NONE).names });

  return {
    view, error, load, server,
    /** Photos and PDFs. `to`: more pages of one already waiting. */
    async addFiles(files, to) {
      const sets = await pagesOf(files);
      if (server) { for (const pages of sets) await op({ op: 'add', pages, ...(to ? { to } : {}) }); return; }
      const docs = sets.flat().map((p) => ({ id: uid(), name: p.name, type: p.type, url: `data:${p.type};base64,${p.data}` }));
      waiting([toDraft({ lines: [] })], { status: 'typing', via: 'photo', docs });
    },
    /** Invoices read from a supplier's own spreadsheet. */
    async addBills(bills) { if (server) await op({ op: 'sheet', bills }); else waiting(bills.map(read)); },
    /** One made in the page (typed, said, or the try-it invoice): a draft to check, not kept until it is saved. */
    read,
    /** @param {any} draft @param {string} [id] the waiting one it came from @param {string} [attempt] the same key for the same save, so a retry stores once */
    async save(draft, id, attempt = `bill-${uid()}`) { if (server) await op({ op: 'save', draft, attempt, ...(id ? { id } : {}) }); else commitLocal(draft, id); },
    /** Every waiting one with nothing to look at. Resolves how many were saved. */
    async saveAll(ids) {
      if (server) return (await op({ op: 'save-all', ids })).saved.length;
      const pick = (kept.get(key) ?? NONE).items.filter((i) => ids.includes(i.id) && checkBill(i.draft, ctx).clean);
      pick.forEach((i) => commitLocal(i.draft, i.id));
      return pick.length;
    },
    async discard(id) { if (server) await op({ op: 'discard', id }); else local((v) => ({ ...v, items: v.items.filter((i) => i.id !== id) })); },
    async again(id) { await op({ op: 'reread', id }); },
    async remove(k) {
      if (server) { await op({ op: 'remove', key: k }); return; }
      engine.commit('invoices', room, savedRows(room).filter((r) => !(isBillRow(r) && billKey(r) === k)), 'Invoice removed');
    },
    async address(fresh = false) { return (await op({ op: 'address', fresh })).address; },
  };
}

/** Where a kept original opens from. */
export const docUrl = (d) => d.url ?? `/api/bills/doc?id=${encodeURIComponent(d.id)}`;
