// The Toast export summary the browser sends (lib/data/toast.js summarizeToast).
// Raw exports never reach the server; this bounds every figure the summary can
// carry so a hand-crafted request can't push nonsense into the model.
import { z } from 'zod';

const n = (max: number) => z.number().finite().min(0).max(max);
const name = z.string().trim().min(1).max(80);
const DAY = z.enum(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
const CHANNEL = z.enum(['Dine-in', 'Takeout', 'DoorDash', 'Uber Eats']);

export const toastSummary = z.object({
  ok: z.literal(true),
  end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  weeksCovered: z.number().int().min(1).max(52),
  files: z.array(z.enum(['items', 'orders', 'time', 'payments', 'kitchen'])).max(5),
  notes: z.array(z.string().max(300)).max(10).optional(),
  counted: z.record(z.string(), z.number()).optional(),
  unknown: z.array(z.string().max(200)).max(50).optional(),
  rows: z.object({
    recipes: z.array(z.object({ dish: name, price: n(500), units: n(20_000), category: z.enum(['Food', 'Drink']).optional() })).max(300).optional(),
    exceptions: z.array(z.object({
      employee: name, role: z.string().max(60), sales: n(5_000_000), post_send_voids: n(500_000), comps: n(500_000), discounts: n(500_000),
      hours: n(168).optional(), rate: n(300).optional(),
    })).max(400).optional(),
    channels: z.array(z.object({ channel: CHANNEL, sales: n(2_000_000), orders: z.number().int().min(1).max(200_000), refunds: n(500_000) })).max(4).optional(),
  }),
  toast: z.object({
    wage: n(300).optional(),
    serverWage: n(300).optional(),
    covers: z.number().int().min(0).max(200_000).optional(),
    ot: z.object({ boh: z.array(n(100_000)).length(4), foh: z.array(n(100_000)).length(4), bar: z.array(n(100_000)).length(4) }).optional(),
    serviceHours: z.array(z.object({ week: z.number().int().min(0).max(3), day: DAY, hour: z.number().int().min(0).max(23), covers: n(5_000), parties: n(2_000), servers: n(200) })).max(2000).optional(),
    /** The Staff page: per person, by week and service slot (lib/data/page/staff-pos.js). */
    staffShifts: z.object({
      weeks: z.number().int().min(1).max(13),
      slots: z.array(z.string().max(12)).max(4),
      cols: z.array(z.string().max(16)).max(30),
      names: z.array(z.tuple([name, z.string().max(80)])).max(400),
      rows: z.array(z.array(z.number().min(-1e7).max(1e7).nullable()).max(30)).max(20000),
    }).optional(),
    voidWeeks: z.array(z.object({ week: z.number().int().min(0).max(11), server: name, checks: n(100_000), sales: n(5_000_000), exceptions: n(1_000_000) })).max(5000).optional(),
    priceHistory: z.record(name, z.array(z.object({ price: n(500), units: n(100_000) })).min(4).max(8)).optional(),
    /** By week and channel, last 12 weeks; what was sold is kept for the delivery apps only (lib/data/channel-test.js). */
    channelWeeks: z.array(z.object({ ago: z.number().int().min(0).max(11), channel: CHANNEL, net: z.number().finite().min(-2_000_000).max(2_000_000), orders: z.number().int().min(0).max(200_000), plates: n(1_000_000).optional(), dishes: z.array(z.tuple([name, n(1_000_000)])).max(150).optional() })).max(48).optional(),
    turns: z.array(z.object({ fri: z.boolean(), min: n(360) })).max(400).optional(),
    reseatGaps: z.array(n(120).nullable()).max(300).optional(),
    /** Tables page: dine-in checks with a table, last 4 weeks: [date, seated minute, minutes, guests, amount, table index]. */
    seatings: z.object({
      tables: z.array(z.string().trim().min(1).max(40)).min(1).max(300),
      rows: z.array(z.tuple([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.number().int().min(0).max(1439), n(360), z.number().int().min(1).max(60), n(50_000), z.number().int().min(0).max(299)])).max(8000),
    }).optional(),
    /** One whole business-day week for the owner's number check (lib/data/tieout.js). */
    tieout: z.object({ start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), net: n(20_000_000), covers: n(1_000_000).nullable(), labour: n(10_000_000).nullable(), days: z.number().int().min(0).max(7) }).optional(),
    history: z.array(z.object({ ago: z.number().int().min(0).max(51), net: n(20_000_000), covers: n(1_000_000).nullable(), coversMissing: z.number().int().min(1).max(1_000_000).optional(), checks: z.number().int().min(1).max(1_000_000).optional(), guestNet: n(20_000_000).optional(), labour: n(10_000_000).nullable(), turn: n(360).nullable().optional(), otMin: n(1_000_000).nullable().optional(), days: z.number().int().min(0).max(7).optional() })).max(52).optional(),
    /** Weekdays (0 Sunday … 6 Saturday) the room traded in its last 4 weeks: a weekday it never opens is not a missing day. */
    openWeekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    tickets: z.object({
      stations: z.array(z.tuple([z.string().max(60), n(100)])).max(8),
      fri: z.array(n(120).nullable()).length(6), sat: z.array(n(120).nullable()).length(6),
      // Kitchen page detail: per night and hour [tickets, average minutes, checks], 2-minute histograms by station and weekday-hour.
      nights: z.array(z.object({ iso: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), recent: z.literal(true).optional(), hours: z.record(z.string().regex(/^([01]?\d|2[0-3])$/), z.tuple([n(100_000), n(120), n(100_000)])) })).max(100).optional(),
      byStation: z.array(z.object({ name: z.string().max(60), sum: n(10_000_000), h: z.array(n(100_000)).length(21) })).max(8).optional(),
      hist: z.record(z.string().regex(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\|([01]?\d|2[0-3])$/), z.array(n(100_000)).length(21)).optional(),
    }).optional(),
  }),
});

export type ToastSummary = z.infer<typeof toastSummary>;
