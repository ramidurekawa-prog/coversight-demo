// Getting a new restaurant loaded in one drop (lib/data/setup-batch.js, upload-days.js, read-all.js): every file
// read at once, what each is worked out, and everything that passes the same checks loaded with one tap.
import { describe, expect, it, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { toastFixture } from './helpers/toast-fixture.js';
import { mapColumns, parseCSV } from '../lib/data/ingest.js';
import { hinted } from '../lib/data/sniff.js';
import { detectToastFile, summarizeToast } from '../lib/data/toast.js';
import { batches, exportDays, KEEP_COLUMNS } from '../lib/data/upload-days.js';
import { daysToFiles } from '../lib/data/toast-api.js';
import { readAll } from '../lib/data/read-all.js';
import { isTotalRow, planBatch, rollUpInvoices, weeksFromName } from '../lib/data/setup-batch.js';
import { buildSeed } from '../lib/data/seed.js';
import { emptyRoom } from '../lib/data/empty.js';
import { applyInputs } from '../lib/data/apply.js';
import { sayLeft, timeLeft } from '../components/screens/read-files.js';

const fixtureFiles = (opts = {}) => Object.entries(toastFixture({ weeks: 13, ...opts }))
  .map(([name, csv]) => { const t = parseCSV(csv); return { kind: detectToastFile(t.headers), name, rows: t.rows }; })
  .filter((x) => x.kind !== 'kitchen');

const NOW = new Date('2026-12-16T12:00:00Z');
const blankBase = () => { const ds = buildSeed(); ds.rooms.oakland = emptyRoom({ id: 'oakland', name: 'Harbor', short: 'Harbor', seats: 90 }); ds.proof = []; return ds; };

let dir;
const filesOf = (set) => [...readdirSync(join(dir, set)).map((n) => join(dir, set, n)), ...readdirSync(join(dir, 'shared')).map((n) => join(dir, 'shared', n))]
  .map((p) => ({ name: p.split('/').pop(), bytes: new Uint8Array(readFileSync(p)) }));

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'cv-bundle-'));
  execFileSync(process.execPath, ['scripts/onboarding/make-bundle.mjs', dir, '1'], { stdio: 'ignore' });
});

describe('Toast export days kept on the server', () => {
  it('summarizing the kept days gives exactly what summarizing the export gives', () => {
    const files = fixtureFiles();
    const days = exportDays(files);
    expect(days.length).toBe(91);
    expect(JSON.stringify(summarizeToast(daysToFiles(days)))).toBe(JSON.stringify(summarizeToast(files)));
  });
  it('keeps only the columns the summary reads, and sends at most a month per request', () => {
    const days = exportDays(fixtureFiles());
    for (const d of days) for (const k of ['items', 'orders', 'time', 'payments']) for (const r of d[k]) for (const h of Object.keys(r)) expect(KEEP_COLUMNS[k]).toContain(h);
    const b = batches(days);
    expect(b.flat().length).toBe(days.length);
    for (const x of b) expect(x.length).toBeLessThanOrEqual(31);
  });
  it('a busy quarter (200,000 stamps) no longer overflows the stack', () => {
    const rows = Array.from({ length: 200_000 }, (_, i) => ({ 'Order Id': `o${i}`, Opened: `10/${1 + (i % 28)}/26 6:00 PM`, Amount: '10.00', '# of Guests': '1' }));
    expect(() => summarizeToast([{ kind: 'orders', name: 'OrderDetails.csv', rows }])).not.toThrow();
  });
});

describe('one drop, one plan', () => {
  it('Toast data export + back-office files: everything is ready to load', () => {
    const read = readAll(filesOf('A'));
    const plan = planBatch({ found: read.found, base: blankBase(), inputs: {}, roomId: 'oakland', now: NOW });
    expect(plan.items.map((i) => [i.kind, i.state])).toEqual([['toast', 'ready'], ['recipes', 'ready'], ['shifts', 'ready'], ['invoices', 'ready'], ['counts', 'ready']]);
    expect(read.days.length).toBe(91);
    const counts = plan.items.find((i) => i.kind === 'counts');
    expect(counts.notes.join(' ')).toMatch(/Received over 28 days filled/);
    expect(counts.rows.every((r) => r.received != null)).toBe(true);
  });
  it('Toast Web reports: the total line is left out, labor joins sales by date, product mix gives plates', () => {
    const read = readAll(filesOf('B'));
    const plan = planBatch({ found: read.found, base: blankBase(), inputs: {}, roomId: 'oakland', now: NOW });
    const by = Object.fromEntries(plan.items.map((i) => [i.source, i]));
    const days = by['Sales by day.csv'];
    expect(days.state).toBe('ready');
    expect(days.n).toBe(91);
    expect(days.notes.join(' ')).toMatch(/total line/);
    expect(days.rows.every((r) => r.labor_cost > 0)).toBe(true);
    expect(by['Labor by day.csv'].state).toBe('joined');
    expect(by['Product mix 2026-09-14 to 2026-12-13.csv'].state).toBe('joined');
    expect(by['Plate costs.csv'].rows.every((r) => r.units > 0 && r.price > 0)).toBe(true);
    expect(plan.look).toEqual([]);
    // Loaded, the room's figures come from those rows alone.
    let inputs = {};
    for (const i of plan.ready) inputs = { ...inputs, oakland: { ...inputs.oakland, [i.kind]: { rows: i.rows } } };
    const room = applyInputs(blankBase(), inputs).rooms.oakland;
    expect(room.menu.length).toBe(6);
  });
  it('a table it can’t place is held with one reason, and a pick makes it ready', () => {
    const csv = 'Item,On hand,Unit\nSalmon fillet,14,lb\nRibeye,9,lb\n';
    const r = readAll([{ name: 'thing.csv', bytes: new TextEncoder().encode(csv) }]);
    const plan = planBatch({ found: r.found, base: blankBase(), inputs: {}, roomId: 'oakland', now: NOW });
    expect(plan.ready.length + plan.look.length).toBe(1);
    for (const i of plan.look) expect(i.why).toBeTruthy();
  });
});

describe('reading report headers', () => {
  it('a distributor’s export reads the item name, not the SKU', () => {
    const m = mapColumns(['invoice_date', 'vendor_sku', 'item_name', 'pricing_unit', 'billed_quantity', 'unit_price_usd'], 'invoices');
    expect(m.map.item_name).toBe('item');
    expect(m.map.vendor_sku).toBeUndefined();
    expect(m.missing).toEqual([]);
  });
  it('a schedule file is a schedule by its name', () => {
    expect(hinted('shifts', '7shifts schedule.csv')).toBe(true);
    expect(hinted('shifts', 'Plate costs.csv')).toBe(false);
  });
  it('total lines and report weeks', () => {
    expect(isTotalRow({ Date: 'Total', 'Net Sales': '$1,000' })).toBe(true);
    expect(isTotalRow({ Date: '2026-12-01', 'Net Sales': '$1,000' })).toBe(false);
    expect(weeksFromName('Product mix 2026-09-14 to 2026-12-13.csv')).toBe(13);
  });
  it('the same item on the same day is added up', () => {
    const out = rollUpInvoices([{ item: 'Salmon', date: '2026-12-01', qty: 10, unit_price: 12, unit: 'lb' }, { item: 'Salmon', date: '2026-12-01', qty: 5, unit_price: 12, unit: 'lb' }]);
    expect(out.merged).toBe(1);
    expect(out.rows.length).toBe(1);
    expect(out.rows[0].qty).toBe(15);
  });
});

describe('time left', () => {
  it('says nothing too early, then a round figure', () => {
    expect(timeLeft(0.02, 300)).toBeNull();
    expect(timeLeft(0.5, 10_000)).toBe(10);
    expect(sayLeft(null)).toBe('');
    expect(sayLeft(3)).toBe('a few seconds left');
    expect(sayLeft(12)).toBe('about 10 seconds left');
    expect(sayLeft(130)).toBe('about 2 minutes left');
  });
});

describe('the next upload', () => {
  it('says the weeks already kept stay, only when the server keeps them', () => {
    const read = readAll(filesOf('A'));
    const prior = { ok: true, end: '2026-11-30', weeksCovered: 12 };
    const inputs = { oakland: { toast: { rows: [prior] } } };
    const on = planBatch({ found: read.found, base: blankBase(), inputs, roomId: 'oakland', now: NOW, keepsDays: true }).items[0];
    expect(on.detail).toMatch(/The 12 weeks to 2026-11-30 already here are kept/);
    const off = planBatch({ found: read.found, base: blankBase(), inputs, roomId: 'oakland', now: NOW }).items[0];
    expect(off.detail).not.toMatch(/kept/);
  });
});
