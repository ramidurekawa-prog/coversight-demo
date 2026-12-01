// Tables: the server's bounds for what the page saves. Figures come from
// lib/data/page/throughput.js, the same code the browser runs.
import { z } from 'zod';

const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** The floor, entered by hand: each table and its seats. Toast doesn't carry seat counts. */
const table = z.object({
  id: z.string().min(1).max(40).regex(/^[\w-]+$/),
  name: z.string().trim().min(1).max(40),
  seats: z.number().int().min(1).max(30),
});

/** Guests who waited or left, counted by hand for one hour of one night (no waitlist feed). */
const wait = z.object({
  date: iso,
  hour: z.number().int().min(0).max(23),
  waiting: z.number().int().min(0).max(500),
  left: z.number().int().min(0).max(500),
  at: z.string().max(40),
});

export const throughputSchemas = {
  floor: z.array(table).max(300).refine((ts) => new Set(ts.map((t) => t.id)).size === ts.length, 'two tables share an id'),
  waits: z.array(wait).max(400).refine((ws) => new Set(ws.map((w) => `${w.date}|${w.hour}`)).size === ws.length, 'one count per night and hour'),
};
